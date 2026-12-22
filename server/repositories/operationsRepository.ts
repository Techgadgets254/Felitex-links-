import { withPlatformOwnerTransaction, withTenantTransaction } from '../db/postgres.ts';
import { toDeterministicUuid, newUuid } from '../db/ids.ts';
import { clampPagination, toIso, toNum, type PageParams } from './types.ts';

export interface DbHotspotConfig {
  tenantId: string;
  enabled: boolean;
  trialDurationMinutes: number;
  trialDownloadMbps: number;
  trialUploadMbps: number;
  cooldownHours: number;
  requirePhoneVerification: boolean;
  maxConcurrentTrials: number;
  renewalPolicy: 'extend_remaining' | 'replace_reset';
  retainValidityOnDisconnect: boolean;
  macRandomizationPolicy: 'flag_only' | 'require_phone_if_random';
  businessName: string;
  welcomeHeadline: string;
  welcomeSubtext: string;
  updatedAt: string;
}

export interface DbNotification {
  id: string;
  tenantId: string | null;
  channel: 'sms' | 'email' | 'admin_alert';
  recipient: string;
  subject: string;
  message: string;
  status: 'sent' | 'queued_preview' | 'failed';
  createdAt: string;
}

export interface DbAuditLog {
  id: string;
  tenantId: string | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string | null;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface DbSupportTicket {
  id: string;
  tenantId: string;
  tenantName: string;
  ticketNumber: string;
  subject: string;
  message: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  createdAt: string;
}

export interface DbTrialRecord {
  id: string;
  tenantId: string;
  routerId: string | null;
  deviceMac: string;
  deviceIdentifier: string;
  verifiedPhone: string | null;
  macRandomizedFlag: boolean;
  firstConnectionAt: string;
  trialStartedAt: string;
  trialExpiresAt: string;
  trialStatus: 'active' | 'expired' | 'terminated' | 'blocked';
  reidentifyHash: string;
}

export interface DbHotspotSessionRecord {
  id: string;
  tenantId: string;
  routerId: string | null;
  customerId: string | null;
  customerLabel: string;
  packageId: string | null;
  packageName: string;
  sessionType: 'trial' | 'paid';
  mode: 'simulated' | 'physical';
  hotspotUsername: string;
  macAddress: string;
  deviceIdentifier: string;
  ipAddress: string | null;
  phone: string | null;
  downloadMbps: number;
  uploadMbps: number;
  dataUsedMb: number;
  dataCapMb: number;
  startedAt: string;
  expiresAt: string;
  status: 'pending_router' | 'active' | 'disconnected_retained' | 'expired' | 'terminated';
  routerCommand: string | null;
  terminatedReason: string | null;
}

export const operationsRepository = {
  async getHotspotConfig(tenantId: string): Promise<DbHotspotConfig | null> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(`SELECT * FROM hotspot_configs WHERE tenant_id = $1 LIMIT 1`, [tenantUuid]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        tenantId: String(r.tenant_id),
        enabled: Boolean(r.enabled),
        trialDurationMinutes: toNum(r.trial_duration_minutes, 15),
        trialDownloadMbps: toNum(r.trial_download_mbps, 5),
        trialUploadMbps: toNum(r.trial_upload_mbps, 2),
        cooldownHours: toNum(r.cooldown_hours, 24),
        requirePhoneVerification: Boolean(r.require_phone_verification),
        maxConcurrentTrials: toNum(r.max_concurrent_trials, 50),
        renewalPolicy: r.renewal_policy === 'replace_reset' ? 'replace_reset' : 'extend_remaining',
        retainValidityOnDisconnect: Boolean(r.retain_validity_on_disconnect),
        macRandomizationPolicy: r.mac_randomization_policy === 'require_phone_if_random' ? 'require_phone_if_random' : 'flag_only',
        businessName: String(r.business_name),
        welcomeHeadline: String(r.welcome_headline),
        welcomeSubtext: String(r.welcome_subtext),
        updatedAt: toIso(r.updated_at),
      };
    });
  },

  async upsertHotspotConfig(tenantId: string, cfg: Omit<DbHotspotConfig, 'tenantId' | 'updatedAt'>): Promise<DbHotspotConfig> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO hotspot_configs (
           tenant_id, enabled, trial_duration_minutes, trial_download_mbps, trial_upload_mbps,
           cooldown_hours, require_phone_verification, max_concurrent_trials, renewal_policy,
           retain_validity_on_disconnect, mac_randomization_policy, business_name,
           welcome_headline, welcome_subtext, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())
         ON CONFLICT (tenant_id) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           trial_duration_minutes = EXCLUDED.trial_duration_minutes,
           trial_download_mbps = EXCLUDED.trial_download_mbps,
           trial_upload_mbps = EXCLUDED.trial_upload_mbps,
           cooldown_hours = EXCLUDED.cooldown_hours,
           require_phone_verification = EXCLUDED.require_phone_verification,
           max_concurrent_trials = EXCLUDED.max_concurrent_trials,
           renewal_policy = EXCLUDED.renewal_policy,
           retain_validity_on_disconnect = EXCLUDED.retain_validity_on_disconnect,
           mac_randomization_policy = EXCLUDED.mac_randomization_policy,
           business_name = EXCLUDED.business_name,
           welcome_headline = EXCLUDED.welcome_headline,
           welcome_subtext = EXCLUDED.welcome_subtext,
           updated_at = NOW()
         RETURNING *`,
        [
          tenantUuid,
          cfg.enabled,
          cfg.trialDurationMinutes,
          cfg.trialDownloadMbps,
          cfg.trialUploadMbps,
          cfg.cooldownHours,
          cfg.requirePhoneVerification,
          cfg.maxConcurrentTrials,
          cfg.renewalPolicy,
          cfg.retainValidityOnDisconnect,
          cfg.macRandomizationPolicy,
          cfg.businessName,
          cfg.welcomeHeadline,
          cfg.welcomeSubtext,
        ]
      );
      const r = res.rows[0];
      return { ...cfg, tenantId: String(r.tenant_id), updatedAt: toIso(r.updated_at) };
    });
  },

  async listSessions(tenantId: string, page?: PageParams): Promise<DbHotspotSessionRecord[]> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const { limit, offset } = clampPagination(page, 100);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM hotspot_sessions WHERE tenant_id = $1 ORDER BY started_at DESC LIMIT $2 OFFSET $3`,
        [tenantUuid, limit, offset]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        tenantId: String(r.tenant_id),
        routerId: r.router_id ? String(r.router_id) : null,
        customerId: r.customer_id ? String(r.customer_id) : null,
        customerLabel: String(r.customer_label || r.hotspot_username || 'Guest'),
        packageId: r.package_id ? String(r.package_id) : null,
        packageName: String(r.package_name || 'Hotspot Plan'),
        sessionType: r.session_type === 'trial' ? 'trial' : 'paid',
        mode: r.session_mode === 'physical' ? 'physical' : 'simulated',
        hotspotUsername: String(r.hotspot_username),
        macAddress: String(r.mac_address),
        deviceIdentifier: String(r.device_identifier),
        ipAddress: r.ip_address ? String(r.ip_address) : null,
        phone: r.phone ? String(r.phone) : null,
        downloadMbps: toNum(r.download_mbps, 5),
        uploadMbps: toNum(r.upload_mbps, 2),
        dataUsedMb: toNum(r.data_used_mb, 0),
        dataCapMb: toNum(r.data_cap_mb, 0),
        startedAt: toIso(r.started_at),
        expiresAt: toIso(r.expires_at),
        status: r.status as DbHotspotSessionRecord['status'],
        routerCommand: r.router_command ? String(r.router_command) : null,
        terminatedReason: r.terminated_reason ? String(r.terminated_reason) : null,
      }));
    });
  },

  async createSession(input: Omit<DbHotspotSessionRecord, 'terminatedReason'> & { legacyId?: string }): Promise<string> {
    const tenantUuid = toDeterministicUuid(input.tenantId);
    const id = input.legacyId ? toDeterministicUuid(input.legacyId) : newUuid();
    await withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      await client.query(
        `INSERT INTO hotspot_sessions (
           id, legacy_id, tenant_id, router_id, customer_id, customer_label, package_id, package_name,
           session_type, session_mode, hotspot_username, mac_address, device_identifier, ip_address,
           phone, download_mbps, upload_mbps, data_used_mb, data_cap_mb, started_at, expires_at,
           status, router_command
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
        [
          id,
          input.legacyId || null,
          tenantUuid,
          input.routerId ? toDeterministicUuid(input.routerId) : null,
          input.customerId ? toDeterministicUuid(input.customerId) : null,
          input.customerLabel,
          input.packageId ? toDeterministicUuid(input.packageId) : null,
          input.packageName,
          input.sessionType,
          input.mode,
          input.hotspotUsername,
          input.macAddress,
          input.deviceIdentifier,
          input.ipAddress || null,
          input.phone || null,
          input.downloadMbps,
          input.uploadMbps,
          input.dataUsedMb,
          input.dataCapMb,
          input.startedAt,
          input.expiresAt,
          input.status,
          input.routerCommand || null,
        ]
      );
    });
    return id;
  },

  async recordTrial(input: Omit<DbTrialRecord, 'id'> & { legacyId?: string }): Promise<void> {
    const tenantUuid = toDeterministicUuid(input.tenantId);
    await withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      await client.query(
        `INSERT INTO trial_history (
           id, legacy_id, tenant_id, router_id, device_mac, device_identifier, verified_phone,
           mac_randomized_flag, first_connection_at, trial_started_at, trial_expires_at,
           trial_status, reidentify_hash
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          input.legacyId ? toDeterministicUuid(input.legacyId) : newUuid(),
          input.legacyId || null,
          tenantUuid,
          input.routerId ? toDeterministicUuid(input.routerId) : null,
          input.deviceMac,
          input.deviceIdentifier,
          input.verifiedPhone || null,
          input.macRandomizedFlag,
          input.firstConnectionAt,
          input.trialStartedAt,
          input.trialExpiresAt,
          input.trialStatus,
          input.reidentifyHash,
        ]
      );
    });
  },

  async listTrials(tenantId: string, limit = 100): Promise<DbTrialRecord[]> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM trial_history WHERE tenant_id = $1 ORDER BY trial_started_at DESC LIMIT $2`,
        [tenantUuid, Math.min(500, Math.max(1, limit))]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        tenantId: String(r.tenant_id),
        routerId: r.router_id ? String(r.router_id) : null,
        deviceMac: String(r.device_mac),
        deviceIdentifier: String(r.device_identifier),
        verifiedPhone: r.verified_phone ? String(r.verified_phone) : null,
        macRandomizedFlag: Boolean(r.mac_randomized_flag),
        firstConnectionAt: toIso(r.first_connection_at),
        trialStartedAt: toIso(r.trial_started_at),
        trialExpiresAt: toIso(r.trial_expires_at),
        trialStatus: r.trial_status as DbTrialRecord['trialStatus'],
        reidentifyHash: String(r.reidentify_hash),
      }));
    });
  },

  async listNotifications(tenantId: string | null, limit = 50): Promise<DbNotification[]> {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const mapRow = (r: Record<string, unknown>): DbNotification => ({
      id: String(r.legacy_id || r.id),
      tenantId: r.tenant_id ? String(r.tenant_id) : null,
      channel: r.channel as DbNotification['channel'],
      recipient: String(r.recipient),
      subject: String(r.subject),
      message: String(r.message),
      status: r.status as DbNotification['status'],
      createdAt: toIso(r.created_at),
    });
    if (!tenantId) {
      return withPlatformOwnerTransaction(async (client) => {
        const res = await client.query(`SELECT * FROM notifications ORDER BY created_at DESC LIMIT $1`, [safeLimit]);
        return res.rows.map(mapRow);
      });
    }
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM notifications WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantUuid, safeLimit]
      );
      return res.rows.map(mapRow);
    });
  },

  async createNotification(input: {
    legacyId?: string;
    tenantId: string | null;
    channel: 'sms' | 'email' | 'admin_alert';
    recipient: string;
    subject: string;
    message: string;
    status: 'sent' | 'queued_preview' | 'failed';
  }): Promise<DbNotification> {
    const id = input.legacyId ? toDeterministicUuid(input.legacyId) : newUuid();
    const tenantUuid = input.tenantId ? toDeterministicUuid(input.tenantId) : null;
    const run = async (client: { query: Function }) => {
      const res = await client.query(
        `INSERT INTO notifications (id, legacy_id, tenant_id, channel, recipient, subject, message, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          id,
          input.legacyId || null,
          tenantUuid,
          input.channel,
          input.recipient,
          input.subject.slice(0, 120),
          input.message.slice(0, 500),
          input.status,
        ]
      );
      const r = res.rows[0];
      return {
        id: String(r.legacy_id || r.id),
        tenantId: r.tenant_id ? String(r.tenant_id) : null,
        channel: r.channel as DbNotification['channel'],
        recipient: String(r.recipient),
        subject: String(r.subject),
        message: String(r.message),
        status: r.status as DbNotification['status'],
        createdAt: toIso(r.created_at),
      };
    };
    return tenantUuid
      ? withTenantTransaction({ tenantId: tenantUuid }, run)
      : withPlatformOwnerTransaction(run);
  },

  async recordAuditLog(input: {
    tenantId: string | null;
    actorEmail: string;
    actorRole: string;
    action: string;
    targetType: string;
    targetId?: string;
    summary?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    const tenantUuid = input.tenantId ? toDeterministicUuid(input.tenantId) : null;
    const run = async (client: { query: Function }) => {
      await client.query(
        `INSERT INTO audit_logs (tenant_id, actor_email, actor_role, action, target_type, target_id, summary, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
        [
          tenantUuid,
          input.actorEmail,
          input.actorRole,
          input.action,
          input.targetType,
          input.targetId || null,
          input.summary || null,
          JSON.stringify(input.metadata || {}),
        ]
      );
    };
    await (tenantUuid ? withTenantTransaction({ tenantId: tenantUuid }, run) : withPlatformOwnerTransaction(run));
  },

  async listAuditLogs(tenantId: string | null, limit = 60): Promise<DbAuditLog[]> {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const mapRow = (r: Record<string, unknown>): DbAuditLog => ({
      id: String(r.id),
      tenantId: r.tenant_id ? String(r.tenant_id) : null,
      actorEmail: String(r.actor_email || 'system'),
      actorRole: String(r.actor_role || 'system'),
      action: String(r.action),
      targetType: String(r.target_type),
      targetId: r.target_id ? String(r.target_id) : null,
      summary: String(r.summary || r.action),
      metadata: (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>,
      createdAt: toIso(r.created_at),
    });
    if (!tenantId) {
      return withPlatformOwnerTransaction(async (client) => {
        const res = await client.query(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1`, [safeLimit]);
        return res.rows.map(mapRow);
      });
    }
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantUuid, safeLimit]
      );
      return res.rows.map(mapRow);
    });
  },

  async recordNetworkEvent(input: {
    tenantId: string | null;
    routerId?: string;
    severity: 'info' | 'warning' | 'error' | 'critical';
    eventType: string;
    summary: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    const tenantUuid = input.tenantId ? toDeterministicUuid(input.tenantId) : null;
    const routerUuid = input.routerId ? toDeterministicUuid(input.routerId) : null;
    const run = async (client: { query: Function }) => {
      await client.query(
        `INSERT INTO network_events (tenant_id, router_id, severity, event_type, summary, details)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
        [tenantUuid, routerUuid, input.severity, input.eventType, input.summary, JSON.stringify(input.details || {})]
      );
    };
    await (tenantUuid ? withTenantTransaction({ tenantId: tenantUuid }, run) : withPlatformOwnerTransaction(run));
  },

  async listNetworkEvents(tenantId: string | null, limit = 60) {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const run = async (client: { query: Function }) => {
      const res = tenantId
        ? await client.query(
            `SELECT * FROM network_events WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
            [toDeterministicUuid(tenantId), safeLimit]
          )
        : await client.query(`SELECT * FROM network_events ORDER BY created_at DESC LIMIT $1`, [safeLimit]);
      return res.rows.map((r: Record<string, unknown>) => ({
        id: String(r.id),
        tenantId: r.tenant_id ? String(r.tenant_id) : null,
        routerId: r.router_id ? String(r.router_id) : null,
        severity: r.severity as 'info' | 'warning' | 'error' | 'critical',
        eventType: String(r.event_type),
        summary: String(r.summary),
        details: (r.details && typeof r.details === 'object' ? r.details : {}) as Record<string, unknown>,
        createdAt: toIso(r.created_at),
      }));
    };
    return tenantId
      ? withTenantTransaction({ tenantId: toDeterministicUuid(tenantId) }, run)
      : withPlatformOwnerTransaction(run);
  },

  async listTickets(tenantId: string | null, limit = 50): Promise<DbSupportTicket[]> {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const mapRow = (r: Record<string, unknown>): DbSupportTicket => ({
      id: String(r.legacy_id || r.id),
      tenantId: String(r.tenant_id),
      tenantName: String(r.tenant_name || 'ISP Tenant'),
      ticketNumber: String(r.ticket_number),
      subject: String(r.subject),
      message: String(r.description),
      priority: r.priority as DbSupportTicket['priority'],
      status: r.status as DbSupportTicket['status'],
      createdAt: toIso(r.created_at),
    });
    if (!tenantId) {
      return withPlatformOwnerTransaction(async (client) => {
        const res = await client.query(`SELECT * FROM support_tickets ORDER BY created_at DESC LIMIT $1`, [safeLimit]);
        return res.rows.map(mapRow);
      });
    }
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM support_tickets WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantUuid, safeLimit]
      );
      return res.rows.map(mapRow);
    });
  },

  async updateTicketStatus(ticketId: string, status: 'open' | 'in_progress' | 'resolved' | 'closed'): Promise<DbSupportTicket | null> {
    const candidateUuid = toDeterministicUuid(ticketId);
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(
        `UPDATE support_tickets SET status = $2, updated_at = NOW()
         WHERE id = $1 OR legacy_id = $3 RETURNING *`,
        [candidateUuid, status, ticketId]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.legacy_id || r.id),
        tenantId: String(r.tenant_id),
        tenantName: String(r.tenant_name || 'ISP Tenant'),
        ticketNumber: String(r.ticket_number),
        subject: String(r.subject),
        message: String(r.description),
        priority: r.priority as DbSupportTicket['priority'],
        status: r.status as DbSupportTicket['status'],
        createdAt: toIso(r.created_at),
      };
    });
  },
};
