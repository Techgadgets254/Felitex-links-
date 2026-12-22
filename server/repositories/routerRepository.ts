import { withTenantTransaction } from '../db/postgres.ts';
import { toDeterministicUuid, newUuid } from '../db/ids.ts';
import type { ManagedRouter, RouterCapabilities, RouterConfigBackup, RouterDeploymentLog, WanType } from '../saasStore.ts';
import { clampPagination, toIso, toNullableIso, toNum, type PageParams } from './types.ts';

function mapRouter(r: Record<string, unknown>): ManagedRouter {
  const caps = (r.capabilities && typeof r.capabilities === 'object' ? r.capabilities : {}) as Partial<RouterCapabilities>;
  return {
    id: String(r.legacy_id || r.id),
    tenantId: String(r.tenant_id),
    locationId: r.location_id ? String(r.location_id) : '',
    name: String(r.name),
    routerMode: r.router_mode === 'physical' ? 'physical' : 'simulated',
    host: String(r.host),
    apiPort: toNum(r.api_port, 8728),
    protocol: (['api', 'api-ssl', 'rest'].includes(String(r.protocol)) ? String(r.protocol) : 'api') as ManagedRouter['protocol'],
    username: String(r.username || 'fleitexlink-api'),
    encryptedPassword: String(r.encrypted_password || ''),
    wireguardEnabled: Boolean(r.wireguard_enabled),
    wireguardPeerIp: r.wireguard_peer_ip ? String(r.wireguard_peer_ip) : '',
    wanType: (['pppoe', 'dhcp', 'static'].includes(String(r.wan_type)) ? String(r.wan_type) : 'dhcp') as WanType,
    wanInterface: String(r.wan_interface || 'ether1'),
    lanInterface: String(r.lan_interface || 'bridge-lan'),
    lanSubnet: r.lan_subnet ? String(r.lan_subnet) : '',
    dhcpPool: String(r.dhcp_pool || ''),
    hotspotInterface: String(r.hotspot_interface || r.lan_interface || 'bridge-lan'),
    authMode: (['native_hotspot', 'radius', 'hybrid'].includes(String(r.auth_mode))
      ? String(r.auth_mode)
      : 'native_hotspot') as ManagedRouter['authMode'],
    natEnabled: Boolean(r.nat_enabled ?? true),
    capabilities: {
      routerOsMajor: Number(r.routeros_major || caps.routerOsMajor || 7) === 6 ? 6 : 7,
      routerOsVersion: String(r.routeros_version || caps.routerOsVersion || 'Unknown'),
      architecture: String(caps.architecture || 'unknown'),
      boardName: String(caps.boardName || r.model || 'RouterOS Device'),
      totalMemoryMb: toNum(caps.totalMemoryMb, 128),
      supportsRestApi: Boolean(caps.supportsRestApi ?? Number(r.routeros_major || 7) === 7),
      supportsWireguard: Boolean(caps.supportsWireguard ?? Number(r.routeros_major || 7) === 7),
      supportsHotspot: Boolean(caps.supportsHotspot ?? true),
      supportsPppoe: Boolean(caps.supportsPppoe ?? true),
      supportsRadius: Boolean(caps.supportsRadius ?? true),
      availableInterfaces: Array.isArray(caps.availableInterfaces) ? caps.availableInterfaces : [],
    },
    status: (r.revoked_at
      ? 'revoked'
      : r.health_status === 'online'
        ? r.router_mode === 'simulated'
          ? 'simulated_online'
          : 'online'
        : r.health_status === 'offline'
          ? 'offline'
          : 'unverified') as ManagedRouter['status'],
    cpuPercent: toNum(r.cpu_percent, 0),
    memoryPercent: toNum(r.memory_percent, 0),
    uptime: String(r.uptime || '—'),
    activeSessionsCount: toNum(r.active_sessions_count, 0),
    lastLatencyMs: r.last_latency_ms === null || r.last_latency_ms === undefined ? null : toNum(r.last_latency_ms),
    lastSeenAt: toNullableIso(r.last_seen_at),
    onboardingStep: toNum(r.onboarding_step, 1),
    revokedAt: toNullableIso(r.revoked_at) || undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export const routerRepository = {
  async listRouters(tenantId: string): Promise<ManagedRouter[]> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(`SELECT * FROM routers WHERE tenant_id = $1 ORDER BY created_at DESC`, [tenantUuid]);
      return res.rows.map(mapRouter);
    });
  },

  async findRouter(tenantId: string, routerId: string): Promise<ManagedRouter | null> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const routerUuid = toDeterministicUuid(routerId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM routers WHERE tenant_id = $1 AND (id = $2 OR legacy_id = $3) LIMIT 1`,
        [tenantUuid, routerUuid, routerId]
      );
      return res.rows[0] ? mapRouter(res.rows[0]) : null;
    });
  },

  async registerRouterWithBackupAndLog(input: {
    legacyId?: string;
    tenantId: string;
    locationId: string;
    name: string;
    routerMode: 'simulated' | 'physical';
    host: string;
    apiPort: number;
    protocol: 'api' | 'api-ssl' | 'rest';
    username: string;
    encryptedPassword: string;
    wireguardEnabled: boolean;
    wireguardPeerIp?: string;
    wanType: WanType;
    wanInterface: string;
    lanInterface: string;
    lanSubnet: string;
    dhcpPool: string;
    hotspotInterface: string;
    authMode: 'native_hotspot' | 'radius' | 'hybrid';
    natEnabled: boolean;
    capabilities: RouterCapabilities;
    commands: string[];
    backupLabel: string;
    logMessage: string;
    actorEmail: string;
  }): Promise<{ router: ManagedRouter; backupId: string }> {
    const tenantUuid = toDeterministicUuid(input.tenantId);
    const locUuid = toDeterministicUuid(input.locationId);
    const routerUuid = input.legacyId ? toDeterministicUuid(input.legacyId) : newUuid();
    const backupUuid = newUuid();

    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const rRes = await client.query(
        `INSERT INTO routers (
           id, legacy_id, tenant_id, location_id, name, model, routeros_version, routeros_major,
           router_mode, host, api_port, protocol, username, encrypted_password, wireguard_enabled,
           wireguard_peer_ip, wan_type, wan_interface, lan_interface, lan_subnet, dhcp_pool,
           hotspot_interface, auth_mode, nat_enabled, capabilities, health_status,
           cpu_percent, memory_percent, uptime, last_latency_ms, last_seen_at, onboarding_step
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26,$27,$28,$29,$30,$31,11
         ) RETURNING *`,
        [
          routerUuid,
          input.legacyId || null,
          tenantUuid,
          locUuid,
          input.name.trim(),
          input.capabilities.boardName,
          input.capabilities.routerOsVersion,
          input.capabilities.routerOsMajor,
          input.routerMode,
          input.host.trim(),
          input.apiPort,
          input.protocol,
          input.username.trim(),
          input.encryptedPassword,
          input.wireguardEnabled,
          input.wireguardPeerIp || null,
          input.wanType,
          input.wanInterface,
          input.lanInterface,
          input.lanSubnet || null,
          input.dhcpPool,
          input.hotspotInterface,
          input.authMode,
          input.natEnabled,
          JSON.stringify(input.capabilities),
          input.routerMode === 'simulated' ? 'online' : 'unverified',
          input.routerMode === 'simulated' ? 16 : 0,
          input.routerMode === 'simulated' ? 29 : 0,
          input.routerMode === 'simulated' ? '0d 00h 05m (sim)' : '—',
          input.routerMode === 'simulated' ? 9 : null,
          input.routerMode === 'simulated' ? new Date().toISOString() : null,
        ]
      );

      await client.query(
        `INSERT INTO router_backups (id, tenant_id, router_id, label, snapshot_json, export_rsc, created_by)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)`,
        [
          backupUuid,
          tenantUuid,
          routerUuid,
          input.backupLabel,
          JSON.stringify({ wanType: input.wanType, lanSubnet: input.lanSubnet, caps: input.capabilities }),
          input.commands.join('\n'),
          input.actorEmail,
        ]
      );

      await client.query(
        `INSERT INTO router_deployment_logs (tenant_id, router_id, step_name, status, message, commands_preview, actor_email)
         VALUES ($1,$2,'wizard_complete','applied',$3,$4::jsonb,$5)`,
        [tenantUuid, routerUuid, input.logMessage, JSON.stringify(input.commands), input.actorEmail]
      );

      return { router: mapRouter(rRes.rows[0]), backupId: backupUuid };
    });
  },

  async revokeRouter(tenantId: string, routerId: string, actorEmail: string): Promise<ManagedRouter | null> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const routerUuid = toDeterministicUuid(routerId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `UPDATE routers SET revoked_at = NOW(), encrypted_password = '', health_status = 'offline', updated_at = NOW()
         WHERE tenant_id = $1 AND (id = $2 OR legacy_id = $3)
         RETURNING *`,
        [tenantUuid, routerUuid, routerId]
      );
      if (!res.rows[0]) return null;
      await client.query(
        `INSERT INTO router_deployment_logs (tenant_id, router_id, step_name, status, message, actor_email)
         VALUES ($1,$2,'revoke','applied','Router credentials wiped and tunnel access revoked.',$3)`,
        [tenantUuid, res.rows[0].id, actorEmail]
      );
      return mapRouter(res.rows[0]);
    });
  },

  async setRouterLinkStatus(tenantId: string, routerId: string, online: boolean): Promise<ManagedRouter | null> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const routerUuid = toDeterministicUuid(routerId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const nextHealth = online ? 'simulated_online' : 'offline';
      const res = await client.query(
        `UPDATE routers
         SET health_status = $3,
             last_heartbeat_at = CASE WHEN $4::boolean THEN NOW() ELSE last_heartbeat_at END,
             updated_at = NOW()
         WHERE tenant_id = $1 AND (id = $2 OR legacy_id = $5) AND revoked_at IS NULL
         RETURNING *`,
        [tenantUuid, routerUuid, nextHealth, online, routerId]
      );
      return res.rows[0] ? mapRouter(res.rows[0]) : null;
    });
  },

  async recordTelemetrySample(input: {
    tenantId: string;
    routerId: string;
    cpuPercent: number;
    memoryPercent: number;
    activeSessions: number;
    latencyMs: number | null;
    rxBps?: number;
    txBps?: number;
    healthStatus: 'online' | 'degraded' | 'offline' | 'simulated_online' | 'unverified';
  }): Promise<void> {
    const tenantUuid = toDeterministicUuid(input.tenantId);
    const routerUuid = toDeterministicUuid(input.routerId);
    await withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      await client.query(
        `INSERT INTO router_telemetry (
           tenant_id, router_id, cpu_percent, memory_percent, active_sessions, latency_ms, rx_bps, tx_bps, health_status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          tenantUuid,
          routerUuid,
          input.cpuPercent,
          input.memoryPercent,
          input.activeSessions,
          input.latencyMs,
          input.rxBps ?? 0,
          input.txBps ?? 0,
          input.healthStatus,
        ]
      );
    });
  },

  async listDeploymentLogs(tenantId: string, page?: PageParams): Promise<RouterDeploymentLog[]> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const { limit, offset } = clampPagination(page, 40);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM router_deployment_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [tenantUuid, limit, offset]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        tenantId: String(r.tenant_id),
        routerId: String(r.router_id),
        stepName: String(r.step_name),
        status: r.status as RouterDeploymentLog['status'],
        message: String(r.message),
        commandsPreview: Array.isArray(r.commands_preview) ? (r.commands_preview as string[]) : undefined,
        actorEmail: String(r.actor_email || 'system'),
        createdAt: toIso(r.created_at),
      }));
    });
  },

  async listBackups(tenantId: string, page?: PageParams): Promise<RouterConfigBackup[]> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const { limit, offset } = clampPagination(page, 30);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM router_backups WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [tenantUuid, limit, offset]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        tenantId: String(r.tenant_id),
        routerId: String(r.router_id),
        label: String(r.label),
        snapshotJson: typeof r.snapshot_json === 'string' ? r.snapshot_json : JSON.stringify(r.snapshot_json || {}),
        exportScript: String(r.export_rsc || ''),
        createdBy: String(r.created_by || 'admin'),
        createdAt: toIso(r.created_at),
      }));
    });
  },

  async updateRadiusConfig(input: {
    tenantId: string;
    enabled: boolean;
    authMode: 'native_hotspot' | 'radius' | 'hybrid';
    serverHost: string;
    authPort: number;
    acctPort: number;
    coaPort: number;
    encryptedSharedSecret?: string;
    defaultConcurrentSessions: number;
  }) {
    const tenantUuid = toDeterministicUuid(input.tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO radius_configs (
           tenant_id, enabled, auth_mode, server_host, auth_port, acct_port, coa_port,
           encrypted_shared_secret, default_concurrent_sessions, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
         ON CONFLICT (tenant_id) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           auth_mode = EXCLUDED.auth_mode,
           server_host = EXCLUDED.server_host,
           auth_port = EXCLUDED.auth_port,
           acct_port = EXCLUDED.acct_port,
           coa_port = EXCLUDED.coa_port,
           encrypted_shared_secret = COALESCE(NULLIF($8, ''), radius_configs.encrypted_shared_secret),
           default_concurrent_sessions = EXCLUDED.default_concurrent_sessions,
           updated_at = NOW()
         RETURNING *`,
        [
          tenantUuid,
          input.enabled,
          input.authMode,
          input.serverHost.trim(),
          input.authPort,
          input.acctPort,
          input.coaPort,
          input.encryptedSharedSecret ?? '',
          Math.max(1, Math.min(20, input.defaultConcurrentSessions)),
        ]
      );
      const r = res.rows[0];
      return {
        enabled: Boolean(r.enabled),
        authMode: r.auth_mode as 'native_hotspot' | 'radius' | 'hybrid',
        serverHost: String(r.server_host || ''),
        authPort: toNum(r.auth_port, 1812),
        acctPort: toNum(r.acct_port, 1813),
        coaPort: toNum(r.coa_port, 3799),
        secretConfigured: Boolean(r.encrypted_shared_secret),
        defaultConcurrentSessions: toNum(r.default_concurrent_sessions, 1),
      };
    });
  },

  async getRadiusStatus(tenantId: string) {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(`SELECT * FROM radius_configs WHERE tenant_id = $1 LIMIT 1`, [tenantUuid]);
      const r = res.rows[0];
      return {
        enabled: Boolean(r?.enabled ?? false),
        authMode: (r?.auth_mode || 'native_hotspot') as 'native_hotspot' | 'radius' | 'hybrid',
        serverHost: String(r?.server_host || ''),
        authPort: toNum(r?.auth_port, 1812),
        acctPort: toNum(r?.acct_port, 1813),
        coaPort: toNum(r?.coa_port, 3799),
        secretConfigured: Boolean(r?.encrypted_shared_secret),
        defaultConcurrentSessions: toNum(r?.default_concurrent_sessions, 1),
      };
    });
  },
};
