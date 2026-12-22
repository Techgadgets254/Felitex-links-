import { getBillingStateReadonly, recordNetworkEvent, runBillingTransaction } from './billingStore.ts';
import { isPostgresAuthoritative } from './config.ts';
import { DEFAULT_PLATFORM_TENANT_KEY, legacyRepository } from './repositories/legacyRepository.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';
import { routerRepository } from './repositories/routerRepository.ts';

export interface DownstreamTopologySummary {
  natRouters: number;
  bridgeAps: number;
  switches: number;
  directClients: number;
  note: string;
  devices: ReturnType<typeof getBillingStateReadonly>['networkDevices'];
}

const TOPOLOGY_NOTE =
  'Devices behind customer routers in NAT/router mode share a single WAN IP/MAC on the MikroTik. Individual client MAC enforcement applies only to Bridge AP and direct LAN segments.';

export function getDownstreamTopologySummary(): DownstreamTopologySummary {
  const devices = getBillingStateReadonly().networkDevices;
  return {
    natRouters: devices.filter((d) => d.deviceMode === 'nat_router').length,
    bridgeAps: devices.filter((d) => d.deviceMode === 'bridge_ap').length,
    switches: devices.filter((d) => d.deviceMode === 'switch').length,
    directClients: devices.filter((d) => d.deviceMode === 'direct_client').length,
    note: TOPOLOGY_NOTE,
    devices,
  };
}

export async function getDownstreamTopologySummaryAsync(tenantId?: string): Promise<DownstreamTopologySummary> {
  if (!isPostgresAuthoritative()) return getDownstreamTopologySummary();
  const devices = await legacyRepository.listNetworkDevices(tenantId || DEFAULT_PLATFORM_TENANT_KEY);
  return {
    natRouters: devices.filter((d) => d.deviceMode === 'nat_router').length,
    bridgeAps: devices.filter((d) => d.deviceMode === 'bridge_ap').length,
    switches: devices.filter((d) => d.deviceMode === 'switch').length,
    directClients: devices.filter((d) => d.deviceMode === 'direct_client').length,
    note: TOPOLOGY_NOTE,
    devices,
  };
}

export async function recordRouterHealthCheck(input: {
  tenantId?: string;
  routerId: string;
  connected: boolean;
  latencyMs: number | null;
  routerOsVersion?: string;
  message: string;
}) {
  const status: 'online' | 'degraded' | 'offline' = input.connected
    ? input.latencyMs !== null && input.latencyMs > 800
      ? 'degraded'
      : 'online'
    : 'offline';

  if (isPostgresAuthoritative()) {
    const scopedTenant = input.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    await routerRepository
      .recordTelemetrySample({
        tenantId: scopedTenant,
        routerId: input.routerId,
        cpuPercent: 0,
        memoryPercent: 0,
        activeSessions: 0,
        latencyMs: input.latencyMs,
        healthStatus: status,
      })
      .catch(() => undefined);
    await operationsRepository.recordNetworkEvent({
      tenantId: scopedTenant,
      severity: status === 'online' ? 'info' : status === 'degraded' ? 'warning' : 'error',
      eventType: `router.health.${status}`,
      summary: input.message,
      details: { latencyMs: input.latencyMs, routerId: input.routerId },
    });
    return status;
  }

  await runBillingTransaction((db) => {
    const r = db.routers.find((item) => item.id === input.routerId);
    if (r) {
      r.healthStatus = status;
      r.lastLatencyMs = input.latencyMs;
      if (input.routerOsVersion) r.routerOsVersion = input.routerOsVersion;
      if (input.connected) r.lastSeenAt = new Date().toISOString();
      r.updatedAt = new Date().toISOString();
    }
  });

  recordNetworkEvent({
    routerId: input.routerId,
    severity: status === 'online' ? 'info' : status === 'degraded' ? 'warning' : 'error',
    eventType: `router.health.${status}`,
    summary: input.message,
    details: { latencyMs: input.latencyMs },
  });

  return status;
}

export function listNetworkEvents(limit = 60) {
  return getBillingStateReadonly().networkEvents.slice(0, Math.min(200, Math.max(1, limit)));
}

export async function listNetworkEventsAsync(limit = 60, tenantId?: string | null) {
  if (isPostgresAuthoritative()) {
    return operationsRepository.listNetworkEvents(tenantId ?? DEFAULT_PLATFORM_TENANT_KEY, limit);
  }
  return listNetworkEvents(limit);
}

export function listAuditLogs(limit = 60) {
  return getBillingStateReadonly().auditLogs.slice(0, Math.min(200, Math.max(1, limit)));
}

export async function listAuditLogsAsync(limit = 60, tenantId?: string | null) {
  if (isPostgresAuthoritative()) {
    return operationsRepository.listAuditLogs(tenantId ?? DEFAULT_PLATFORM_TENANT_KEY, limit);
  }
  return listAuditLogs(limit);
}
