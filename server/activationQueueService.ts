import {
  getBillingStateReadonly,
  getPrimaryRouterId,
  makeId,
  recordNetworkEvent,
  runBillingTransaction,
} from './billingStore.ts';
import { isPostgresAuthoritative } from './config.ts';
import { executeRouterHotspotCommand } from './mikrotikService.ts';
import { queueNotification } from './notificationService.ts';
import { DEFAULT_PLATFORM_TENANT_KEY, legacyRepository } from './repositories/legacyRepository.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';

export async function enqueueRouterOperation(input: {
  tenantId?: string;
  routerId?: string;
  paymentId?: string;
  sessionId?: string;
  operation: 'activate_paid' | 'renew_paid' | 'start_trial' | 'disconnect_session' | 'apply_queue';
  deviceMac: string;
  hotspotUsername?: string;
  command: string;
  lastError?: string;
}) {
  const tenantId = input.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
  if (isPostgresAuthoritative()) {
    const item = await legacyRepository.enqueueActivation({
      tenantId,
      routerId: input.routerId,
      paymentId: input.paymentId,
      sessionId: input.sessionId,
      operation: input.operation,
      deviceMac: input.deviceMac,
      hotspotUsername: input.hotspotUsername,
      command: input.command,
      lastError: input.lastError,
    });
    await operationsRepository.recordNetworkEvent({
      tenantId,
      routerId: input.routerId,
      severity: 'warning',
      eventType: 'activation.queued',
      summary: `Queued ${input.operation} for ${input.deviceMac} (${input.lastError || 'router unreachable'}).`,
      details: { queueId: item.id, paymentId: input.paymentId },
    });
    return item;
  }

  const routerId = input.routerId || getPrimaryRouterId();
  const nowIso = new Date().toISOString();

  return runBillingTransaction((db) => {
    const item = {
      id: makeId('ACTQ'),
      routerId,
      paymentId: input.paymentId,
      sessionId: input.sessionId,
      operation: input.operation,
      deviceMac: input.deviceMac,
      hotspotUsername: input.hotspotUsername,
      command: input.command,
      status: 'queued' as const,
      attempts: 0,
      maxAttempts: 5,
      nextRetryAt: Date.now() + 5000,
      lastError: input.lastError,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    db.activationQueue.unshift(item);
    if (db.activationQueue.length > 300) db.activationQueue.length = 300;
    recordNetworkEvent({
      routerId,
      severity: 'warning',
      eventType: 'activation.queued',
      summary: `Queued ${input.operation} for ${input.deviceMac} (${input.lastError || 'router unreachable'}).`,
      details: { queueId: item.id, paymentId: input.paymentId },
    });
    return item;
  });
}

// Bounded retry worker (max 3 items per pass, exponential backoff >= 1s)
export async function processActivationQueueItem(
  queueId: string,
  tenantId?: string
): Promise<{
  ok: boolean;
  status: string;
  message: string;
}> {
  if (isPostgresAuthoritative()) {
    const scopedTenant = tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    const target = await legacyRepository.getActivationQueueItem(scopedTenant, queueId);
    if (!target) {
      return { ok: false, status: 'not_found', message: 'Queue item not found.' };
    }
    if (target.status === 'succeeded') {
      return { ok: true, status: 'succeeded', message: 'Already applied to router.' };
    }
    const dispatch = await executeRouterHotspotCommand(target.command);
    const nextAttempts = target.attempts + 1;
    if (dispatch.applied) {
      await legacyRepository.updateActivationQueueItem(scopedTenant, queueId, {
        status: 'succeeded',
        attempts: nextAttempts,
        nextRetryAt: Date.now(),
      });
      await operationsRepository.recordNetworkEvent({
        tenantId: scopedTenant,
        severity: 'info',
        eventType: 'activation.succeeded',
        summary: `Applied queued ${target.operation} for ${target.deviceMac} on attempt ${nextAttempts}.`,
      });
      return { ok: true, status: 'succeeded', message: dispatch.message };
    }
    const backoffMs = Math.min(300_000, 1000 * 2 ** nextAttempts + Math.floor(Math.random() * 400));
    const exhausted = nextAttempts >= target.maxAttempts;
    await legacyRepository.updateActivationQueueItem(scopedTenant, queueId, {
      status: exhausted ? 'failed_permanent' : 'retrying',
      attempts: nextAttempts,
      nextRetryAt: Date.now() + backoffMs,
      lastError: dispatch.message,
    });
    if (exhausted) {
      queueNotification({
        tenantId: scopedTenant,
        channel: 'admin_alert',
        recipient: 'network-ops',
        subject: `Activation retry exhausted for ${target.deviceMac}`,
        message: `Paid activation (${target.paymentId || target.id}) failed after ${nextAttempts} attempts: ${dispatch.message}`,
      });
      await operationsRepository.recordNetworkEvent({
        tenantId: scopedTenant,
        severity: 'critical',
        eventType: 'activation.failed_permanent',
        summary: `Manual review required for ${target.deviceMac} after ${nextAttempts} failed router attempts.`,
      });
    }
    return {
      ok: false,
      status: exhausted ? 'failed_permanent' : 'retrying',
      message: dispatch.message,
    };
  }

  const state = getBillingStateReadonly();
  const target = state.activationQueue.find((q) => q.id === queueId);
  if (!target) {
    return { ok: false, status: 'not_found', message: 'Queue item not found.' };
  }
  if (target.status === 'succeeded') {
    return { ok: true, status: 'succeeded', message: 'Already applied to router.' };
  }

  const dispatch = await executeRouterHotspotCommand(target.command);

  return runBillingTransaction((db) => {
    const row = db.activationQueue.find((q) => q.id === queueId);
    if (!row) return { ok: false, status: 'not_found', message: 'Queue item vanished.' };

    row.attempts += 1;
    row.updatedAt = new Date().toISOString();

    if (dispatch.applied) {
      row.status = 'succeeded';
      row.lastError = undefined;
      recordNetworkEvent({
        routerId: row.routerId,
        severity: 'info',
        eventType: 'activation.succeeded',
        summary: `Applied queued ${row.operation} for ${row.deviceMac} on attempt ${row.attempts}.`,
      });
      return { ok: true, status: 'succeeded', message: dispatch.message };
    }

    const backoffMs = Math.min(300_000, 1000 * 2 ** row.attempts + Math.floor(Math.random() * 400));
    row.lastError = dispatch.message;
    if (row.attempts >= row.maxAttempts) {
      row.status = 'failed_permanent';
      queueNotification({
        channel: 'admin_alert',
        recipient: 'network-ops',
        subject: `Activation retry exhausted for ${row.deviceMac}`,
        message: `Paid activation (${row.paymentId || row.id}) failed after ${row.attempts} attempts: ${dispatch.message}`,
      });
      recordNetworkEvent({
        routerId: row.routerId,
        severity: 'critical',
        eventType: 'activation.failed_permanent',
        summary: `Manual review required for ${row.deviceMac} after ${row.attempts} failed router attempts.`,
      });
    } else {
      row.status = 'retrying';
      row.nextRetryAt = Date.now() + backoffMs;
    }

    return {
      ok: false,
      status: row.status,
      message: dispatch.message,
    };
  });
}

export async function retryPendingActivationQueue(tenantId?: string): Promise<{
  processed: number;
  succeeded: number;
  stillPending: number;
}> {
  const now = Date.now();
  if (isPostgresAuthoritative()) {
    const scopedTenant = tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    const all = await legacyRepository.listActivationQueue(scopedTenant, 200);
    const candidates = all
      .filter((q) => (q.status === 'queued' || q.status === 'retrying') && q.nextRetryAt <= now)
      .slice(0, 3);
    let succeeded = 0;
    for (const item of candidates) {
      const res = await processActivationQueueItem(item.id, scopedTenant);
      if (res.ok) succeeded += 1;
    }
    const refreshed = await legacyRepository.listActivationQueue(scopedTenant, 200);
    return {
      processed: candidates.length,
      succeeded,
      stillPending: refreshed.filter((q) => q.status === 'queued' || q.status === 'retrying').length,
    };
  }

  const candidates = getBillingStateReadonly()
    .activationQueue.filter((q) => (q.status === 'queued' || q.status === 'retrying') && q.nextRetryAt <= now)
    .slice(0, 3);

  let succeeded = 0;
  for (const item of candidates) {
    const res = await processActivationQueueItem(item.id);
    if (res.ok) succeeded += 1;
  }

  return {
    processed: candidates.length,
    succeeded,
    stillPending: getBillingStateReadonly().activationQueue.filter(
      (q) => q.status === 'queued' || q.status === 'retrying'
    ).length,
  };
}

export function listActivationQueue() {
  return getBillingStateReadonly().activationQueue.slice(0, 100);
}

export async function listActivationQueueAsync(tenantId?: string) {
  if (isPostgresAuthoritative()) {
    return legacyRepository.listActivationQueue(tenantId || DEFAULT_PLATFORM_TENANT_KEY, 100);
  }
  return listActivationQueue();
}
