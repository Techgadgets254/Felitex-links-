import { encryptSecret } from './cryptoService.ts';
import { getSaasStateReadonly, logSaasAudit, runSaasTransaction } from './saasStore.ts';
import { isPostgresAuthoritative } from './config.ts';
import { routerRepository } from './repositories/routerRepository.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';

export async function updateTenantRadiusConfig(input: {
  tenantId: string;
  enabled: boolean;
  authMode: 'native_hotspot' | 'radius' | 'hybrid';
  serverHost: string;
  authPort: number;
  acctPort: number;
  coaPort: number;
  sharedSecret?: string;
  defaultConcurrentSessions: number;
  actorEmail: string;
}) {
  if (isPostgresAuthoritative()) {
    const encryptedSharedSecret = input.sharedSecret ? encryptSecret(input.sharedSecret) : undefined;
    const saved = await routerRepository.updateRadiusConfig({
      tenantId: input.tenantId,
      enabled: input.enabled,
      authMode: input.authMode,
      serverHost: input.serverHost,
      authPort: input.authPort || 1812,
      acctPort: input.acctPort || 1813,
      coaPort: input.coaPort || 3799,
      encryptedSharedSecret,
      defaultConcurrentSessions: input.defaultConcurrentSessions || 1,
    });
    await operationsRepository.recordAuditLog({
      tenantId: input.tenantId,
      actorEmail: input.actorEmail,
      actorRole: 'admin',
      action: 'radius.config.updated',
      targetType: 'tenant',
      targetId: input.tenantId,
      summary: `Auth mode set to ${input.authMode} (RADIUS ${input.enabled ? 'enabled' : 'disabled'}).`,
    });
    return saved;
  }

  return runSaasTransaction((db) => {
    const tenant = db.tenants.find((t) => t.id === input.tenantId);
    if (!tenant) throw new Error('Tenant not found.');

    tenant.radiusConfig = {
      enabled: input.enabled,
      authMode: input.authMode,
      serverHost: input.serverHost.trim(),
      authPort: input.authPort || 1812,
      acctPort: input.acctPort || 1813,
      coaPort: input.coaPort || 3799,
      encryptedSharedSecret: input.sharedSecret
        ? encryptSecret(input.sharedSecret)
        : tenant.radiusConfig.encryptedSharedSecret,
      defaultConcurrentSessions: Math.max(1, Math.min(20, input.defaultConcurrentSessions || 1)),
    };
    tenant.updatedAt = new Date().toISOString();

    logSaasAudit({
      tenantId: input.tenantId,
      actorEmail: input.actorEmail,
      actorRole: 'admin',
      action: 'radius.config.updated',
      targetType: 'tenant',
      targetId: input.tenantId,
      summary: `Auth mode set to ${input.authMode} (RADIUS ${input.enabled ? 'enabled' : 'disabled'}).`,
    });

    return {
      ...tenant.radiusConfig,
      encryptedSharedSecret: undefined,
      secretConfigured: Boolean(tenant.radiusConfig.encryptedSharedSecret),
    };
  });
}

export function getTenantRadiusStatus(tenantId: string) {
  const tenant = getSaasStateReadonly().tenants.find((t) => t.id === tenantId);
  if (!tenant) throw new Error('Tenant not found.');
  return {
    enabled: tenant.radiusConfig.enabled,
    authMode: tenant.radiusConfig.authMode,
    serverHost: tenant.radiusConfig.serverHost,
    authPort: tenant.radiusConfig.authPort,
    acctPort: tenant.radiusConfig.acctPort,
    coaPort: tenant.radiusConfig.coaPort,
    secretConfigured: Boolean(tenant.radiusConfig.encryptedSharedSecret),
    defaultConcurrentSessions: tenant.radiusConfig.defaultConcurrentSessions,
  };
}

export async function getTenantRadiusStatusAsync(tenantId: string) {
  if (isPostgresAuthoritative()) {
    return routerRepository.getRadiusStatus(tenantId);
  }
  return getTenantRadiusStatus(tenantId);
}
