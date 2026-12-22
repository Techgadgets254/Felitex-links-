import crypto from 'node:crypto';
import {
  getSaasStateReadonly,
  logSaasAudit,
  makeSaasId,
  runSaasTransaction,
  type PaymentProviderKey,
  type TenantTransaction,
} from './saasStore.ts';
import { decryptSecret, safeCompareStrings, signPayloadHmac } from './cryptoService.ts';

export interface InitiatePaymentInput {
  tenantId: string;
  packageId: string;
  provider: PaymentProviderKey;
  customerId?: string;
  customerName: string;
  phoneOrEmail: string;
  macAddress: string;
  deviceToken: string;
  routerId?: string;
  simulateMode?: boolean;
}

export interface PaymentReconciliationSummary {
  tenantId: string;
  currency: string;
  totalCompleted: number;
  totalPending: number;
  totalFailed: number;
  totalRefunded: number;
  grossVolume: number;
  netVolume: number;
  byProvider: Record<string, { count: number; volume: number }>;
}

function safeDecryptJson(envelope: string): Record<string, string> {
  if (!envelope) return {};
  try {
    return JSON.parse(decryptSecret(envelope)) as Record<string, string>;
  } catch {
    return {};
  }
}

export function verifyTenantWebhookSignature(
  tenantId: string,
  provider: PaymentProviderKey,
  rawBody: string,
  providedSignature: string
): { valid: boolean; reason: string } {
  const cfg = getSaasStateReadonly().paymentConfigs.find(
    (c) => c.tenantId === tenantId && c.provider === provider
  );
  if (!cfg || !cfg.encryptedCallbackSecret) {
    return { valid: false, reason: 'Webhook secret not configured for this tenant provider.' };
  }
  const secret = decryptSecret(cfg.encryptedCallbackSecret);
  if (!providedSignature) {
    return { valid: false, reason: 'Missing webhook signature header.' };
  }

  // Flutterwave sends its configured verif-hash secret header directly (constant-time equality)
  if (provider === 'flutterwave') {
    const ok = safeCompareStrings(providedSignature.trim(), secret.trim());
    return { valid: ok, reason: ok ? 'Flutterwave verif-hash verified.' : 'Invalid Flutterwave verif-hash.' };
  }

  // Paystack signs raw body with HMAC-SHA512; M-Pesa proxy/custom callbacks use HMAC-SHA256
  const algo = provider === 'paystack' ? 'sha512' : 'sha256';
  const expected = signPayloadHmac(rawBody, secret, algo);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(providedSignature.replace(/^sha(256|512)=/i, '').trim(), 'hex');
  if (a.length === 0 || a.length !== b.length) {
    return { valid: false, reason: 'Malformed webhook signature.' };
  }
  const ok = crypto.timingSafeEqual(a, b);
  return { valid: ok, reason: ok ? 'Signature verified.' : 'Invalid HMAC signature.' };
}

export async function initiateTenantPayment(input: InitiatePaymentInput): Promise<TenantTransaction> {
  const db = getSaasStateReadonly();
  const tenant = db.tenants.find((t) => t.id === input.tenantId);
  if (!tenant) throw new Error('Tenant not found.');

  const pkg = db.packages.find((p) => p.id === input.packageId && p.tenantId === input.tenantId && p.enabled);
  if (!pkg) throw new Error('Package not found or disabled for this ISP.');

  const pcfg = db.paymentConfigs.find((c) => c.tenantId === input.tenantId && c.provider === input.provider);
  const creds = pcfg ? safeDecryptJson(pcfg.encryptedCredentials) : {};
  const isLiveConfigured = Boolean(pcfg?.enabled && Object.keys(creds).length > 0 && input.provider !== 'manual');
  const mode: 'live' | 'simulated' = isLiveConfigured && !input.simulateMode ? 'live' : 'simulated';

  const nowIso = new Date().toISOString();
  const reference = `${mode === 'simulated' ? 'SIM' : input.provider.slice(0, 3).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const idempotencyKey = `IDEM-${crypto.createHash('sha256').update(`${input.tenantId}|${input.packageId}|${input.deviceToken}|${reference}`).digest('hex').slice(0, 18).toUpperCase()}`;

  return runSaasTransaction((state) => {
    const txn: TenantTransaction = {
      id: makeSaasId('TXN'),
      tenantId: input.tenantId,
      customerId: input.customerId,
      customerName: input.customerName.trim().slice(0, 100) || 'Hotspot Guest',
      packageId: pkg.id,
      packageName: pkg.name,
      provider: input.provider,
      currency: pkg.currency || tenant.defaultCurrency,
      amount: pkg.price,
      idempotencyKey,
      reference,
      status: 'pending',
      mode,
      signatureVerified: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    state.transactions.unshift(txn);
    return txn;
  });
}

// Atomic, idempotent callback finalization — grants Hotspot/subscriber access ONLY after verified payment
export async function finalizeVerifiedTenantPayment(params: {
  tenantId: string;
  transactionId?: string;
  reference?: string;
  signatureVerified: boolean;
  providerStatus: 'success' | 'failed';
  macAddress?: string;
  deviceToken?: string;
  routerId?: string;
  failureReason?: string;
  actorEmail?: string;
}): Promise<{
  ok: boolean;
  duplicate?: boolean;
  transaction?: TenantTransaction;
  sessionId?: string;
  error?: string;
}> {
  if (!params.signatureVerified) {
    return { ok: false, error: 'Payment callback signature verification failed. Access denied.' };
  }

  return runSaasTransaction((db) => {
    const txn = db.transactions.find(
      (t) =>
        t.tenantId === params.tenantId &&
        ((params.transactionId && t.id === params.transactionId) ||
          (params.reference && t.reference === params.reference))
    );
    if (!txn) {
      return { ok: false, error: 'Transaction not found for this tenant.' };
    }
    if (txn.status === 'completed') {
      return { ok: true, duplicate: true, transaction: txn };
    }

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    txn.updatedAt = nowIso;
    txn.signatureVerified = true;

    if (params.providerStatus === 'failed') {
      txn.status = 'failed';
      txn.failureReason = params.failureReason || 'Payment declined or cancelled.';
      return { ok: true, transaction: txn };
    }

    const pkg = db.packages.find((p) => p.id === txn.packageId && p.tenantId === params.tenantId);
    if (!pkg) {
      txn.status = 'failed';
      txn.failureReason = 'Purchased package no longer exists.';
      return { ok: false, error: txn.failureReason };
    }

    txn.status = 'completed';

    const tenantRouters = db.routers.filter((r) => r.tenantId === params.tenantId && !r.revokedAt);
    const chosenRouter =
      tenantRouters.find((r) => r.id === params.routerId) || tenantRouters[0];
    const expiresAt = new Date(now + pkg.durationMinutes * 60_000).toISOString();
    const sessionId = makeSaasId('SES');

    if (chosenRouter) {
      db.sessions.unshift({
        id: sessionId,
        tenantId: params.tenantId,
        routerId: chosenRouter.id,
        customerId: txn.customerId,
        customerLabel: txn.customerName,
        packageId: pkg.id,
        packageName: pkg.name,
        type: 'paid',
        mode: chosenRouter.routerMode,
        macAddress: params.macAddress || '02:00:00:00:00:FF',
        deviceToken: params.deviceToken || makeSaasId('DEV'),
        startedAt: nowIso,
        expiresAt,
        dataUsedMb: 0,
        dataCapMb: pkg.dataCapMb,
        status: 'active',
      });
      chosenRouter.activeSessionsCount += 1;
    }

    if (txn.customerId) {
      const cust = db.customers.find((c) => c.id === txn.customerId && c.tenantId === params.tenantId);
      if (cust) {
        cust.status = 'active';
        cust.activePackageId = pkg.id;
        cust.activePackageName = pkg.name;
        cust.expiresAt = expiresAt;
        cust.totalSpent += txn.amount;
      }
    }

    logSaasAudit({
      tenantId: params.tenantId,
      actorEmail: params.actorEmail || 'payment-webhook@system',
      actorRole: 'system',
      action: 'payment.verified_and_activated',
      targetType: 'transaction',
      targetId: txn.id,
      summary: `Verified ${txn.provider} payment (${txn.currency} ${txn.amount}) for ${txn.packageName}.`,
    });

    return { ok: true, transaction: txn, sessionId };
  });
}

export async function refundTenantTransaction(params: {
  tenantId: string;
  transactionId: string;
  reason: string;
  actorEmail: string;
}) {
  return runSaasTransaction((db) => {
    const txn = db.transactions.find((t) => t.id === params.transactionId && t.tenantId === params.tenantId);
    if (!txn) throw new Error('Transaction not found for this tenant.');
    if (txn.status !== 'completed') throw new Error('Only completed transactions can be refunded.');
    txn.status = 'refunded';
    txn.refundReason = params.reason.slice(0, 200);
    txn.updatedAt = new Date().toISOString();
    logSaasAudit({
      tenantId: params.tenantId,
      actorEmail: params.actorEmail,
      actorRole: 'admin',
      action: 'payment.refunded',
      targetType: 'transaction',
      targetId: txn.id,
      summary: `Refunded ${txn.currency} ${txn.amount}: ${txn.refundReason}`,
    });
    return txn;
  });
}

export function getTenantReconciliation(tenantId: string): PaymentReconciliationSummary {
  const db = getSaasStateReadonly();
  const tenant = db.tenants.find((t) => t.id === tenantId);
  const txns = db.transactions.filter((t) => t.tenantId === tenantId);

  const byProvider: Record<string, { count: number; volume: number }> = {};
  let totalCompleted = 0;
  let totalPending = 0;
  let totalFailed = 0;
  let totalRefunded = 0;
  let grossVolume = 0;
  let refundedVolume = 0;

  for (const t of txns) {
    if (!byProvider[t.provider]) byProvider[t.provider] = { count: 0, volume: 0 };
    byProvider[t.provider].count += 1;
    if (t.status === 'completed') {
      totalCompleted += 1;
      grossVolume += t.amount;
      byProvider[t.provider].volume += t.amount;
    } else if (t.status === 'pending') {
      totalPending += 1;
    } else if (t.status === 'failed') {
      totalFailed += 1;
    } else if (t.status === 'refunded') {
      totalRefunded += 1;
      refundedVolume += t.amount;
    }
  }

  return {
    tenantId,
    currency: tenant?.defaultCurrency || 'USD',
    totalCompleted,
    totalPending,
    totalFailed,
    totalRefunded,
    grossVolume,
    netVolume: Math.max(0, grossVolume - refundedVolume),
    byProvider,
  };
}
