import { withPlatformOwnerTransaction, withTenantTransaction } from '../db/postgres.ts';
import { toDeterministicUuid, newUuid } from '../db/ids.ts';
import type {
  EnvironmentMode,
  NetworkLocation,
  SaasPlan,
  TenantInvoice,
  TenantRecord,
  TenantStatus,
} from '../saasStore.ts';
import { clampPagination, toIso, toNullableIso, toNum, type PageParams, type PaginatedResult } from './types.ts';

function mapPlan(r: Record<string, unknown>): SaasPlan {
  return {
    id: String(r.legacy_id || r.id),
    code: String(r.code),
    name: String(r.name),
    currency: String(r.currency || 'USD').trim(),
    priceMonthly: toNum(r.price_monthly),
    trialDays: toNum(r.trial_days, 14),
    maxRouters: toNum(r.max_routers, 3),
    maxLocations: toNum(r.max_locations, 2),
    maxCustomers: toNum(r.max_customers, 250),
    features: Array.isArray(r.features) ? (r.features as string[]) : [],
    isActive: Boolean(r.is_active),
  };
}

function mapTenant(
  r: Record<string, unknown>,
  portal?: Record<string, unknown>,
  radius?: Record<string, unknown>
): TenantRecord {
  return {
    id: String(r.legacy_id || r.id),
    slug: String(r.slug),
    businessName: String(r.business_name),
    ownerEmail: String(r.owner_email),
    ownerName: String(r.owner_name),
    countryCode: String(r.country_code || 'KE').trim(),
    defaultCurrency: String(r.default_currency || 'KES').trim(),
    timezone: String(r.timezone || 'UTC'),
    logoUrl: String(r.logo_url || ''),
    primaryColor: String(r.primary_color || '#2563eb'),
    environmentMode: (r.environment_mode === 'production' ? 'production' : 'simulated') as EnvironmentMode,
    status: (['pending', 'trial', 'active', 'suspended', 'cancelled'].includes(String(r.status))
      ? String(r.status)
      : 'trial') as TenantStatus,
    saasPlanId: r.saas_plan_id ? String(r.plan_legacy_id || r.saas_plan_id) : '',
    trialEndsAt: toNullableIso(r.trial_ends_at),
    subscriptionExpiresAt: toNullableIso(r.subscription_expires_at),
    portalConfig: {
      welcomeHeadline: String(portal?.welcome_headline || `Welcome to ${r.business_name}`),
      welcomeSubtext: String(portal?.welcome_subtext || 'Select a package to get online.'),
      termsAndConditions: String(portal?.terms_and_conditions || ''),
      paymentInstructions: String(portal?.payment_instructions || ''),
      trialEnabled: Boolean(portal?.trial_enabled ?? false),
      trialDurationMinutes: toNum(portal?.trial_duration_minutes, 15),
      trialMaxPerDevice: toNum(portal?.trial_max_per_device, 1),
      trialCooldownHours: toNum(portal?.trial_cooldown_hours, 24),
      requirePhoneVerification: Boolean(portal?.require_phone_verification ?? false),
      macRandomizationPolicy:
        portal?.mac_randomization_policy === 'flag_only' ? 'flag_only' : 'require_phone_or_token',
    },
    radiusConfig: {
      enabled: Boolean(radius?.enabled ?? false),
      authMode: (['native_hotspot', 'radius', 'hybrid'].includes(String(radius?.auth_mode))
        ? String(radius?.auth_mode)
        : 'native_hotspot') as 'native_hotspot' | 'radius' | 'hybrid',
      serverHost: String(radius?.server_host || ''),
      authPort: toNum(radius?.auth_port, 1812),
      acctPort: toNum(radius?.acct_port, 1813),
      coaPort: toNum(radius?.coa_port, 3799),
      encryptedSharedSecret: String(radius?.encrypted_shared_secret || ''),
      defaultConcurrentSessions: toNum(radius?.default_concurrent_sessions, 1),
    },
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapLocation(r: Record<string, unknown>): NetworkLocation {
  return {
    id: String(r.legacy_id || r.id),
    tenantId: String(r.tenant_id),
    name: String(r.name),
    address: String(r.address || ''),
    city: String(r.city || ''),
    countryCode: String(r.country_code || 'KE').trim(),
    timezone: String(r.timezone || 'UTC'),
    topologyNote: String(r.topology_note || ''),
    createdAt: toIso(r.created_at),
  };
}

function mapTenantInvoice(r: Record<string, unknown>): TenantInvoice {
  return {
    id: String(r.legacy_id || r.id),
    tenantId: String(r.tenant_id),
    saasPlanId: r.saas_plan_id ? String(r.saas_plan_id) : '',
    invoiceNumber: String(r.invoice_number),
    amount: toNum(r.amount),
    currency: String(r.currency || 'USD').trim(),
    status: (['unpaid', 'paid', 'overdue', 'void'].includes(String(r.status))
      ? String(r.status)
      : 'unpaid') as TenantInvoice['status'],
    periodStart: toIso(r.period_start),
    periodEnd: toIso(r.period_end),
    paidAt: toNullableIso(r.paid_at) || undefined,
    createdAt: toIso(r.created_at),
  };
}

export const tenantRepository = {
  async listPlans(activeOnly = true): Promise<SaasPlan[]> {
    return withPlatformOwnerTransaction(async (client) => {
      const sql = activeOnly
        ? `SELECT * FROM saas_plans WHERE is_active = TRUE ORDER BY price_monthly ASC`
        : `SELECT * FROM saas_plans ORDER BY price_monthly ASC`;
      const res = await client.query(sql);
      return res.rows.map(mapPlan);
    });
  },

  async findPlanByIdOrCode(idOrCode: string): Promise<{ uuid: string; plan: SaasPlan } | null> {
    const candidateUuid = toDeterministicUuid(idOrCode);
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(
        `SELECT * FROM saas_plans WHERE id = $1 OR legacy_id = $2 OR LOWER(code) = LOWER($2) LIMIT 1`,
        [candidateUuid, idOrCode]
      );
      if (!res.rows[0]) return null;
      return { uuid: String(res.rows[0].id), plan: mapPlan(res.rows[0]) };
    });
  },

  async listTenants(page?: PageParams): Promise<PaginatedResult<TenantRecord>> {
    const { limit, offset } = clampPagination(page);
    return withPlatformOwnerTransaction(async (client) => {
      const countRes = await client.query(`SELECT COUNT(*)::int AS total FROM tenants`);
      const res = await client.query(
        `SELECT t.*, p.legacy_id AS plan_legacy_id,
                pc.welcome_headline, pc.welcome_subtext, pc.terms_and_conditions, pc.payment_instructions,
                pc.trial_enabled, pc.trial_duration_minutes, pc.trial_max_per_device, pc.trial_cooldown_hours,
                pc.require_phone_verification, pc.mac_randomization_policy,
                rc.enabled AS radius_enabled, rc.auth_mode, rc.server_host, rc.auth_port, rc.acct_port,
                rc.coa_port, rc.encrypted_shared_secret, rc.default_concurrent_sessions
         FROM tenants t
         LEFT JOIN saas_plans p ON p.id = t.saas_plan_id
         LEFT JOIN tenant_portal_configs pc ON pc.tenant_id = t.id
         LEFT JOIN radius_configs rc ON rc.tenant_id = t.id
         ORDER BY t.created_at DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      );
      const total = Number(countRes.rows[0]?.total || 0);
      return {
        items: res.rows.map((row) =>
          mapTenant(row, row, {
            enabled: row.radius_enabled,
            auth_mode: row.auth_mode,
            server_host: row.server_host,
            auth_port: row.auth_port,
            acct_port: row.acct_port,
            coa_port: row.coa_port,
            encrypted_shared_secret: row.encrypted_shared_secret,
            default_concurrent_sessions: row.default_concurrent_sessions,
          })
        ),
        total,
        limit,
        offset,
        hasMore: offset + res.rows.length < total,
      };
    });
  },

  async findTenantById(tenantId: string): Promise<{ uuid: string; tenant: TenantRecord } | null> {
    const uuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: uuid }, async (client) => {
      const res = await client.query(
        `SELECT t.*, p.legacy_id AS plan_legacy_id FROM tenants t
         LEFT JOIN saas_plans p ON p.id = t.saas_plan_id
         WHERE t.id = $1 OR t.legacy_id = $2 LIMIT 1`,
        [uuid, tenantId]
      );
      if (!res.rows[0]) return null;
      const portalRes = await client.query(`SELECT * FROM tenant_portal_configs WHERE tenant_id = $1`, [res.rows[0].id]);
      const radiusRes = await client.query(`SELECT * FROM radius_configs WHERE tenant_id = $1`, [res.rows[0].id]);
      return {
        uuid: String(res.rows[0].id),
        tenant: mapTenant(res.rows[0], portalRes.rows[0], radiusRes.rows[0]),
      };
    });
  },

  async findPublicTenantBySlug(slugOrId: string): Promise<{ uuid: string; tenant: TenantRecord } | null> {
    const candidateUuid = toDeterministicUuid(slugOrId);
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(
        `SELECT t.*, p.legacy_id AS plan_legacy_id FROM tenants t
         LEFT JOIN saas_plans p ON p.id = t.saas_plan_id
         WHERE t.slug = $1 OR t.id = $2 OR t.legacy_id = $1 LIMIT 1`,
        [slugOrId, candidateUuid]
      );
      if (!res.rows[0]) return null;
      const portalRes = await client.query(`SELECT * FROM tenant_portal_configs WHERE tenant_id = $1`, [res.rows[0].id]);
      return {
        uuid: String(res.rows[0].id),
        tenant: mapTenant(res.rows[0], portalRes.rows[0]),
      };
    });
  },

  async createTenantWithDefaults(input: {
    legacyId?: string;
    slug: string;
    businessName: string;
    ownerEmail: string;
    ownerName: string;
    countryCode: string;
    defaultCurrency: string;
    timezone: string;
    saasPlanUuid: string | null;
    trialEndsAt: string | null;
  }): Promise<{ uuid: string; tenant: TenantRecord }> {
    const tenantUuid = input.legacyId ? toDeterministicUuid(input.legacyId) : newUuid();
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(
        `INSERT INTO tenants (
           id, legacy_id, slug, business_name, owner_email, owner_name,
           country_code, default_currency, timezone, environment_mode, status,
           saas_plan_id, trial_ends_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'simulated','trial',$10,$11)
         RETURNING *`,
        [
          tenantUuid,
          input.legacyId || null,
          input.slug,
          input.businessName.trim(),
          input.ownerEmail.trim().toLowerCase(),
          input.ownerName.trim(),
          input.countryCode.toUpperCase(),
          input.defaultCurrency.toUpperCase(),
          input.timezone,
          input.saasPlanUuid,
          input.trialEndsAt,
        ]
      );
      const portalRes = await client.query(
        `INSERT INTO tenant_portal_configs (
           tenant_id, business_display_name, welcome_headline, welcome_subtext,
           terms_and_conditions, payment_instructions, trial_enabled, trial_duration_minutes,
           trial_max_per_device, trial_cooldown_hours, require_phone_verification, mac_randomization_policy
         ) VALUES ($1,$2,$3,$4,$5,$6,FALSE,15,1,24,TRUE,'require_phone_or_token')
         RETURNING *`,
        [
          tenantUuid,
          input.businessName.trim(),
          `Welcome to ${input.businessName.trim()}`,
          'Select a package below to get online.',
          'Standard network acceptable use terms apply.',
          'Choose your preferred payment method.',
        ]
      );
      const radiusRes = await client.query(
        `INSERT INTO radius_configs (tenant_id, enabled, auth_mode) VALUES ($1, FALSE, 'native_hotspot') RETURNING *`,
        [tenantUuid]
      );
      for (const provider of ['mpesa_daraja', 'paystack', 'flutterwave', 'manual'] as const) {
        await client.query(
          `INSERT INTO tenant_payment_configs (tenant_id, provider, enabled, environment, currency, encrypted_credentials)
           VALUES ($1,$2,$3,'sandbox',$4,'')
           ON CONFLICT (tenant_id, provider) DO NOTHING`,
          [tenantUuid, provider, provider === 'manual', input.defaultCurrency.toUpperCase()]
        );
      }
      return {
        uuid: tenantUuid,
        tenant: mapTenant(res.rows[0], portalRes.rows[0], radiusRes.rows[0]),
      };
    });
  },

  async updateTenantStatus(tenantId: string, status: TenantStatus): Promise<TenantRecord | null> {
    const uuid = toDeterministicUuid(tenantId);
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(
        `UPDATE tenants
         SET status = $2,
             subscription_expires_at = CASE WHEN $2 = 'active' AND subscription_expires_at IS NULL THEN NOW() + INTERVAL '30 days' ELSE subscription_expires_at END,
             updated_at = NOW()
         WHERE id = $1 OR legacy_id = $3
         RETURNING *`,
        [uuid, status, tenantId]
      );
      return res.rows[0] ? mapTenant(res.rows[0]) : null;
    });
  },

  async assignTenantPlanWithInvoice(tenantId: string, planIdOrCode: string): Promise<TenantRecord | null> {
    return withPlatformOwnerTransaction(async (client) => {
      const tenantUuid = toDeterministicUuid(tenantId);
      const planRes = await client.query(
        `SELECT * FROM saas_plans WHERE id = $1 OR legacy_id = $2 OR LOWER(code) = LOWER($2) LIMIT 1`,
        [toDeterministicUuid(planIdOrCode), planIdOrCode]
      );
      if (!planRes.rows[0]) return null;
      const plan = mapPlan(planRes.rows[0]);
      const tRes = await client.query(
        `UPDATE tenants SET saas_plan_id = $2, updated_at = NOW() WHERE id = $1 OR legacy_id = $3 RETURNING *`,
        [tenantUuid, planRes.rows[0].id, tenantId]
      );
      if (!tRes.rows[0]) return null;
      await client.query(
        `INSERT INTO tenant_invoices (tenant_id, saas_plan_id, invoice_number, amount, currency, status, period_start, period_end)
         VALUES ($1,$2,$3,$4,$5,'unpaid',NOW(),NOW() + INTERVAL '30 days')`,
        [tRes.rows[0].id, planRes.rows[0].id, `SAAS-${Date.now().toString().slice(-6)}`, plan.priceMonthly, plan.currency]
      );
      return mapTenant(tRes.rows[0]);
    });
  },

  async updateTenantPortalBranding(
    tenantId: string,
    patch: {
      businessName?: string;
      logoUrl?: string;
      primaryColor?: string;
      welcomeHeadline?: string;
      welcomeSubtext?: string;
      termsAndConditions?: string;
      paymentInstructions?: string;
      trialEnabled?: boolean;
      trialDurationMinutes?: number;
      trialCooldownHours?: number;
    }
  ): Promise<TenantRecord | null> {
    const uuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: uuid }, async (client) => {
      const tRes = await client.query(
        `UPDATE tenants
         SET business_name = COALESCE($2, business_name),
             logo_url = COALESCE($3, logo_url),
             primary_color = COALESCE($4, primary_color),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [uuid, patch.businessName ?? null, patch.logoUrl ?? null, patch.primaryColor ?? null]
      );
      if (!tRes.rows[0]) return null;
      const pcRes = await client.query(
        `INSERT INTO tenant_portal_configs (
           tenant_id, business_display_name, welcome_headline, welcome_subtext,
           terms_and_conditions, payment_instructions, trial_enabled, trial_duration_minutes, trial_cooldown_hours
         ) VALUES ($1,$2,COALESCE($3,'Welcome'),COALESCE($4,'Select a package'),$5,$6,COALESCE($7,TRUE),COALESCE($8,15),COALESCE($9,24))
         ON CONFLICT (tenant_id) DO UPDATE SET
           business_display_name = COALESCE($2, tenant_portal_configs.business_display_name),
           welcome_headline = COALESCE($3, tenant_portal_configs.welcome_headline),
           welcome_subtext = COALESCE($4, tenant_portal_configs.welcome_subtext),
           terms_and_conditions = COALESCE($5, tenant_portal_configs.terms_and_conditions),
           payment_instructions = COALESCE($6, tenant_portal_configs.payment_instructions),
           trial_enabled = COALESCE($7, tenant_portal_configs.trial_enabled),
           trial_duration_minutes = COALESCE($8, tenant_portal_configs.trial_duration_minutes),
           trial_cooldown_hours = COALESCE($9, tenant_portal_configs.trial_cooldown_hours),
           updated_at = NOW()
         RETURNING *`,
        [
          uuid,
          patch.businessName ?? String(tRes.rows[0].business_name),
          patch.welcomeHeadline ?? null,
          patch.welcomeSubtext ?? null,
          patch.termsAndConditions ?? null,
          patch.paymentInstructions ?? null,
          patch.trialEnabled ?? null,
          patch.trialDurationMinutes ?? null,
          patch.trialCooldownHours ?? null,
        ]
      );
      return mapTenant(tRes.rows[0], pcRes.rows[0]);
    });
  },

  async listTenantInvoices(tenantId: string | null, page?: PageParams): Promise<PaginatedResult<TenantInvoice>> {
    const { limit, offset } = clampPagination(page);
    if (!tenantId) {
      return withPlatformOwnerTransaction(async (client) => {
        const countRes = await client.query(`SELECT COUNT(*)::int AS total FROM tenant_invoices`);
        const res = await client.query(
          `SELECT * FROM tenant_invoices ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
          [limit, offset]
        );
        const total = Number(countRes.rows[0]?.total || 0);
        return { items: res.rows.map(mapTenantInvoice), total, limit, offset, hasMore: offset + res.rows.length < total };
      });
    }
    const uuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: uuid }, async (client) => {
      const countRes = await client.query(`SELECT COUNT(*)::int AS total FROM tenant_invoices WHERE tenant_id = $1`, [uuid]);
      const res = await client.query(
        `SELECT * FROM tenant_invoices WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [uuid, limit, offset]
      );
      const total = Number(countRes.rows[0]?.total || 0);
      return { items: res.rows.map(mapTenantInvoice), total, limit, offset, hasMore: offset + res.rows.length < total };
    });
  },

  async listLocations(tenantId: string, page?: PageParams): Promise<NetworkLocation[]> {
    const uuid = toDeterministicUuid(tenantId);
    const { limit, offset } = clampPagination(page, 100);
    return withTenantTransaction({ tenantId: uuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM locations WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [uuid, limit, offset]
      );
      return res.rows.map(mapLocation);
    });
  },

  async createLocation(
    tenantId: string,
    input: {
      legacyId?: string;
      name: string;
      address?: string;
      city?: string;
      countryCode?: string;
      timezone?: string;
      topologyNote?: string;
    }
  ): Promise<NetworkLocation> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const id = input.legacyId ? toDeterministicUuid(input.legacyId) : newUuid();
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO locations (id, legacy_id, tenant_id, name, address, city, country_code, timezone, topology_note)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING *`,
        [
          id,
          input.legacyId || null,
          tenantUuid,
          input.name.trim(),
          input.address?.trim() || '',
          input.city?.trim() || '',
          (input.countryCode || 'KE').toUpperCase(),
          input.timezone || 'UTC',
          input.topologyNote?.trim() || '',
        ]
      );
      return mapLocation(res.rows[0]);
    });
  },

  async getGlobalSetting<T>(key: string): Promise<T | null> {
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(`SELECT value FROM global_settings WHERE key = $1 LIMIT 1`, [key]);
      return res.rows[0] ? (res.rows[0].value as T) : null;
    });
  },

  async setGlobalSetting(key: string, value: Record<string, unknown>): Promise<void> {
    await withPlatformOwnerTransaction(async (client) => {
      await client.query(
        `INSERT INTO global_settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [key, JSON.stringify(value)]
      );
    });
  },
};
