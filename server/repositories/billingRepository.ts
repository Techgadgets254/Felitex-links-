import crypto from 'node:crypto';
import { withPlatformOwnerTransaction, withTenantTransaction } from '../db/postgres.ts';
import { toDeterministicUuid, newUuid } from '../db/ids.ts';
import type {
  PackageType,
  PaymentProviderKey,
  TenantCustomer,
  TenantPackage,
  TenantPaymentConfig,
  TenantTransaction,
} from '../saasStore.ts';
import { clampPagination, toIso, toNullableIso, toNum, type PageParams, type PaginatedResult } from './types.ts';

function mapPackage(r: Record<string, unknown>): TenantPackage {
  return {
    id: String(r.legacy_id || r.id),
    tenantId: String(r.tenant_id),
    name: String(r.name),
    packageType: (['time', 'data', 'bandwidth', 'hybrid'].includes(String(r.package_type))
      ? String(r.package_type)
      : 'time') as PackageType,
    currency: String(r.currency || 'KES').trim(),
    price: toNum(r.price_kes),
    downloadMbps: toNum(r.download_mbps, 5),
    uploadMbps: toNum(r.upload_mbps, 2),
    durationMinutes: toNum(r.duration_minutes, 60),
    durationLabel: String(r.duration_label || `${r.duration_minutes} mins`),
    dataCapMb: toNum(r.data_cap_mb, 0),
    enabled: Boolean(r.available),
    description: String(r.description || ''),
    createdAt: toIso(r.created_at),
  };
}

function mapCustomer(r: Record<string, unknown>): TenantCustomer {
  return {
    id: String(r.legacy_id || r.id),
    tenantId: String(r.tenant_id),
    fullName: String(r.full_name),
    phone: String(r.phone_normalized || ''),
    email: r.email ? String(r.email) : undefined,
    status: (['active', 'expired', 'suspended', 'pending'].includes(String(r.status))
      ? String(r.status)
      : 'pending') as TenantCustomer['status'],
    devices: Array.isArray(r.devices) ? (r.devices as TenantCustomer['devices']) : [],
    activePackageId: r.active_package_id ? String(r.active_package_id) : undefined,
    expiresAt: toNullableIso(r.expires_at) || undefined,
    dataUsedMb: toNum(r.data_used_mb, 0),
    totalSpent: toNum(r.total_spent, 0),
    currency: String(r.currency || 'KES').trim(),
    createdAt: toIso(r.created_at),
  };
}

function mapPaymentConfig(r: Record<string, unknown>): TenantPaymentConfig {
  return {
    id: String(r.id),
    tenantId: String(r.tenant_id),
    provider: r.provider as PaymentProviderKey,
    enabled: Boolean(r.enabled),
    environment: r.environment === 'production' ? 'production' : 'sandbox',
    currency: String(r.currency || 'KES').trim(),
    encryptedCredentials: String(r.encrypted_credentials || ''),
    encryptedCallbackSecret: String(r.callback_secret_encrypted || ''),
    updatedAt: toIso(r.updated_at),
  };
}

function mapTransaction(r: Record<string, unknown>): TenantTransaction {
  return {
    id: String(r.legacy_id || r.id),
    tenantId: String(r.tenant_id),
    customerId: r.customer_id ? String(r.customer_id) : undefined,
    customerName: String(r.customer_name || 'Hotspot Guest'),
    packageId: r.package_id ? String(r.package_id) : '',
    packageName: String(r.package_name || ''),
    provider: (['mpesa_daraja', 'paystack', 'flutterwave', 'manual'].includes(String(r.provider))
      ? String(r.provider)
      : 'manual') as PaymentProviderKey,
    currency: String(r.currency || 'KES').trim(),
    amount: toNum(r.amount_kes),
    idempotencyKey: String(r.idempotency_key),
    reference: String(r.provider_ref || r.checkout_request_id || r.id),
    status: (['pending', 'completed', 'failed', 'refunded'].includes(String(r.status))
      ? String(r.status)
      : 'pending') as TenantTransaction['status'],
    mode: r.mode === 'live' ? 'live' : 'simulated',
    signatureVerified: Boolean(r.signature_verified),
    failureReason: r.failure_reason ? String(r.failure_reason) : undefined,
    refundReason: r.refund_reason ? String(r.refund_reason) : undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export const billingRepository = {
  // --- Packages ---
  async listPackages(tenantId: string, enabledOnly = false): Promise<TenantPackage[]> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const sql = enabledOnly
        ? `SELECT * FROM packages WHERE tenant_id = $1 AND available = TRUE ORDER BY price_kes ASC`
        : `SELECT * FROM packages WHERE tenant_id = $1 ORDER BY created_at DESC`;
      const res = await client.query(sql, [tenantUuid]);
      return res.rows.map(mapPackage);
    });
  },

  async createPackage(
    tenantId: string,
    input: {
      legacyId?: string;
      name: string;
      packageType: PackageType;
      currency: string;
      price: number;
      downloadMbps: number;
      uploadMbps: number;
      durationMinutes: number;
      durationLabel: string;
      dataCapMb: number;
      description: string;
      enabled?: boolean;
    }
  ): Promise<TenantPackage> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const id = input.legacyId ? toDeterministicUuid(input.legacyId) : newUuid();
    const code = `${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}-${crypto.randomBytes(2).toString('hex')}`;
    const cycle =
      input.durationMinutes <= 180
        ? 'hourly'
        : input.durationMinutes <= 1440
          ? 'daily'
          : input.durationMinutes <= 10080
            ? 'weekly'
            : input.durationMinutes <= 44640
              ? 'monthly'
              : 'custom';
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO packages (
           id, legacy_id, tenant_id, code, name, package_type, currency, price_kes,
           download_mbps, upload_mbps, billing_cycle, duration_minutes, duration_label,
           data_allowance_gb, data_cap_mb, available, description
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         RETURNING *`,
        [
          id,
          input.legacyId || null,
          tenantUuid,
          code,
          input.name.trim(),
          input.packageType,
          input.currency.toUpperCase(),
          input.price,
          input.downloadMbps,
          input.uploadMbps,
          cycle,
          input.durationMinutes,
          input.durationLabel,
          input.dataCapMb > 0 ? Number((input.dataCapMb / 1024).toFixed(2)) : 0,
          input.dataCapMb,
          input.enabled ?? true,
          input.description,
        ]
      );
      return mapPackage(res.rows[0]);
    });
  },

  async deletePackage(tenantId: string, packageId: string): Promise<boolean> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const pkgUuid = toDeterministicUuid(packageId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `DELETE FROM packages WHERE tenant_id = $1 AND (id = $2 OR legacy_id = $3)`,
        [tenantUuid, pkgUuid, packageId]
      );
      return (res.rowCount || 0) > 0;
    });
  },

  // --- Customers ---
  async listCustomers(tenantId: string, page?: PageParams): Promise<PaginatedResult<TenantCustomer>> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const { limit, offset } = clampPagination(page);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const countRes = await client.query(`SELECT COUNT(*)::int AS total FROM customers WHERE tenant_id = $1`, [tenantUuid]);
      const res = await client.query(
        `SELECT * FROM customers WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [tenantUuid, limit, offset]
      );
      const total = Number(countRes.rows[0]?.total || 0);
      return { items: res.rows.map(mapCustomer), total, limit, offset, hasMore: offset + res.rows.length < total };
    });
  },

  async createCustomer(
    tenantId: string,
    input: {
      legacyId?: string;
      accountNumber?: string;
      fullName: string;
      phone: string;
      email?: string;
      currency?: string;
      status?: TenantCustomer['status'];
    }
  ): Promise<TenantCustomer> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const id = input.legacyId ? toDeterministicUuid(input.legacyId) : newUuid();
    const acct = (input.accountNumber || `ACC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`).toUpperCase();
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO customers (id, legacy_id, tenant_id, account_number, full_name, phone_normalized, email, currency, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING *`,
        [
          id,
          input.legacyId || null,
          tenantUuid,
          acct,
          input.fullName.trim(),
          input.phone.trim(),
          input.email?.trim().toLowerCase() || null,
          (input.currency || 'KES').toUpperCase(),
          input.status || 'pending',
        ]
      );
      return mapCustomer(res.rows[0]);
    });
  },

  // --- Payment Configs ---
  async listPaymentConfigs(tenantId: string): Promise<TenantPaymentConfig[]> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(`SELECT * FROM tenant_payment_configs WHERE tenant_id = $1 ORDER BY provider ASC`, [
        tenantUuid,
      ]);
      return res.rows.map(mapPaymentConfig);
    });
  },

  async findPaymentConfigForWebhook(tenantId: string, provider: PaymentProviderKey): Promise<TenantPaymentConfig | null> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(
        `SELECT * FROM tenant_payment_configs WHERE tenant_id = $1 AND provider = $2 LIMIT 1`,
        [tenantUuid, provider]
      );
      return res.rows[0] ? mapPaymentConfig(res.rows[0]) : null;
    });
  },

  async upsertPaymentConfig(
    tenantId: string,
    input: {
      provider: PaymentProviderKey;
      enabled: boolean;
      environment: 'sandbox' | 'production';
      currency: string;
      encryptedCredentials?: string;
      encryptedCallbackSecret?: string;
    }
  ): Promise<TenantPaymentConfig> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO tenant_payment_configs (
           tenant_id, provider, enabled, environment, currency, encrypted_credentials, callback_secret_encrypted, updated_at
         ) VALUES ($1,$2,$3,$4,$5,COALESCE($6,''),$7,NOW())
         ON CONFLICT (tenant_id, provider) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           environment = EXCLUDED.environment,
           currency = EXCLUDED.currency,
           encrypted_credentials = CASE WHEN $6 IS NOT NULL AND $6 <> '' THEN $6 ELSE tenant_payment_configs.encrypted_credentials END,
           callback_secret_encrypted = CASE WHEN $7 IS NOT NULL AND $7 <> '' THEN $7 ELSE tenant_payment_configs.callback_secret_encrypted END,
           updated_at = NOW()
         RETURNING *`,
        [
          tenantUuid,
          input.provider,
          input.enabled,
          input.environment,
          input.currency.toUpperCase(),
          input.encryptedCredentials ?? null,
          input.encryptedCallbackSecret ?? null,
        ]
      );
      return mapPaymentConfig(res.rows[0]);
    });
  },

  // --- Payments / Transactions / Callbacks / Refunds ---
  async listTransactions(tenantId: string, page?: PageParams): Promise<PaginatedResult<TenantTransaction>> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const { limit, offset } = clampPagination(page);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const countRes = await client.query(`SELECT COUNT(*)::int AS total FROM payments WHERE tenant_id = $1`, [tenantUuid]);
      const res = await client.query(
        `SELECT * FROM payments WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [tenantUuid, limit, offset]
      );
      const total = Number(countRes.rows[0]?.total || 0);
      return { items: res.rows.map(mapTransaction), total, limit, offset, hasMore: offset + res.rows.length < total };
    });
  },

  async createPendingTransaction(input: {
    legacyId?: string;
    tenantId: string;
    customerId?: string;
    customerName: string;
    packageId: string;
    packageName: string;
    provider: PaymentProviderKey;
    currency: string;
    amount: number;
    idempotencyKey: string;
    reference: string;
    phoneNormalized: string;
    macAddress?: string;
    deviceIdentifier?: string;
    mode: 'live' | 'simulated';
  }): Promise<TenantTransaction> {
    const tenantUuid = toDeterministicUuid(input.tenantId);
    const id = input.legacyId ? toDeterministicUuid(input.legacyId) : newUuid();
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO payments (
           id, legacy_id, tenant_id, customer_id, customer_name, package_id, package_name,
           provider, idempotency_key, provider_ref, phone_normalized, device_mac, device_identifier,
           amount_kes, currency, status, mode, signature_verified
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'pending',$16,FALSE)
         RETURNING *`,
        [
          id,
          input.legacyId || null,
          tenantUuid,
          input.customerId ? toDeterministicUuid(input.customerId) : null,
          input.customerName,
          toDeterministicUuid(input.packageId),
          input.packageName,
          input.provider === 'manual' ? 'cash' : input.provider === 'mpesa_daraja' ? 'mpesa_daraja' : 'bank',
          input.idempotencyKey,
          input.reference,
          input.phoneNormalized,
          input.macAddress || null,
          input.deviceIdentifier || null,
          input.amount,
          input.currency.toUpperCase(),
          input.mode === 'live' ? 'live' : 'sandbox_unconfigured',
        ]
      );
      return mapTransaction(res.rows[0]);
    });
  },

  async finalizeTransactionAtomic(params: {
    tenantId: string;
    transactionId?: string;
    reference?: string;
    signatureVerified: boolean;
    providerStatus: 'success' | 'failed';
    failureReason?: string;
    macAddress?: string;
    deviceToken?: string;
  }): Promise<{ ok: boolean; duplicate?: boolean; transaction?: TenantTransaction; sessionId?: string; error?: string }> {
    if (!params.signatureVerified) {
      return { ok: false, error: 'Payment callback signature verification failed. Access denied.' };
    }
    const tenantUuid = toDeterministicUuid(params.tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const lookup = await client.query(
        `SELECT * FROM payments
         WHERE tenant_id = $1 AND ($2::text IS NOT NULL AND (id::text = $2 OR legacy_id = $2) OR ($3::text IS NOT NULL AND provider_ref = $3))
         LIMIT 1 FOR UPDATE`,
        [tenantUuid, params.transactionId || null, params.reference || null]
      );
      const row = lookup.rows[0];
      if (!row) return { ok: false, error: 'Transaction not found for this tenant.' };
      if (row.status === 'completed') {
        return { ok: true, duplicate: true, transaction: mapTransaction(row) };
      }

      if (params.providerStatus === 'failed') {
        const upd = await client.query(
          `UPDATE payments SET status = 'failed', signature_verified = TRUE, failure_reason = $2, updated_at = NOW()
           WHERE id = $1 RETURNING *`,
          [row.id, params.failureReason || 'Payment declined or cancelled.']
        );
        return { ok: true, transaction: mapTransaction(upd.rows[0]) };
      }

      const upd = await client.query(
        `UPDATE payments SET status = 'completed', signature_verified = TRUE, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [row.id]
      );

      let sessionId: string | undefined;
      if (row.package_id) {
        const pkgRes = await client.query(`SELECT * FROM packages WHERE id = $1 LIMIT 1`, [row.package_id]);
        const rtrRes = await client.query(`SELECT * FROM routers WHERE tenant_id = $1 AND revoked_at IS NULL LIMIT 1`, [
          tenantUuid,
        ]);
        const pkg = pkgRes.rows[0];
        const router = rtrRes.rows[0];
        if (pkg && router) {
          sessionId = newUuid();
          const durationMin = toNum(pkg.duration_minutes, 60);
          await client.query(
            `INSERT INTO hotspot_sessions (
               id, tenant_id, router_id, customer_id, customer_label, package_id, package_name,
               session_type, session_mode, hotspot_username, mac_address, device_identifier,
               download_mbps, upload_mbps, data_cap_mb, expires_at, status
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,'paid',$8,$9,$10,$11,$12,$13,$14,NOW() + ($15 || ' minutes')::interval,'active')`,
            [
              sessionId,
              tenantUuid,
              router.id,
              row.customer_id || null,
              String(row.customer_name || 'Guest'),
              pkg.id,
              String(pkg.name),
              router.router_mode === 'physical' ? 'physical' : 'simulated',
              `HSU-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
              params.macAddress || '02:00:00:00:00:FF',
              params.deviceToken || `DEV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
              toNum(pkg.download_mbps, 5),
              toNum(pkg.upload_mbps, 2),
              toNum(pkg.data_cap_mb, 0),
              String(durationMin),
            ]
          );
          await client.query(`UPDATE routers SET active_sessions_count = active_sessions_count + 1 WHERE id = $1`, [
            router.id,
          ]);
        }
      }

      return { ok: true, transaction: mapTransaction(upd.rows[0]), sessionId };
    });
  },

  async refundTransaction(tenantId: string, transactionId: string, reason: string): Promise<TenantTransaction> {
    const tenantUuid = toDeterministicUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `UPDATE payments
         SET refund_status = 'refunded', refund_reason = $3, updated_at = NOW()
         WHERE tenant_id = $1 AND (id::text = $2 OR legacy_id = $2) AND status = 'completed'
         RETURNING *`,
        [tenantUuid, transactionId, reason.slice(0, 200)]
      );
      if (!res.rows[0]) throw new Error('Completed transaction not found for this tenant.');
      return mapTransaction({ ...res.rows[0], status: 'refunded' });
    });
  },

  async recordPaymentCallback(input: {
    tenantId: string | null;
    paymentId?: string;
    checkoutRequestId: string;
    mpesaReceiptNumber?: string;
    resultCode: number;
    resultDesc: string;
    signatureValid: boolean;
    isDuplicate: boolean;
    rawPayload: Record<string, unknown>;
  }): Promise<void> {
    const tenantUuid = input.tenantId ? toDeterministicUuid(input.tenantId) : null;
    const run = async (client: { query: Function }) => {
      await client.query(
        `INSERT INTO payment_callbacks (
           tenant_id, payment_id, checkout_request_id, mpesa_receipt_number,
           result_code, result_desc, signature_valid, is_duplicate, raw_payload
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
        [
          tenantUuid,
          input.paymentId ? toDeterministicUuid(input.paymentId) : null,
          input.checkoutRequestId,
          input.mpesaReceiptNumber || null,
          input.resultCode,
          input.resultDesc,
          input.signatureValid,
          input.isDuplicate,
          JSON.stringify(input.rawPayload),
        ]
      );
    };
    await (tenantUuid ? withTenantTransaction({ tenantId: tenantUuid }, run) : withPlatformOwnerTransaction(run));
  },

  // --- Subscriptions ---
  async listSubscriptions(tenantId: string, page?: PageParams) {
    const tenantUuid = toDeterministicUuid(tenantId);
    const { limit, offset } = clampPagination(page);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM subscriptions WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT $2 OFFSET $3`,
        [tenantUuid, limit, offset]
      );
      return res.rows;
    });
  },

  // --- Invoices ---
  async listInvoices(tenantId: string, page?: PageParams) {
    const tenantUuid = toDeterministicUuid(tenantId);
    const { limit, offset } = clampPagination(page);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM invoices WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [tenantUuid, limit, offset]
      );
      return res.rows;
    });
  },
};
