import crypto from 'node:crypto';
import { withPlatformOwnerTransaction, withTenantTransaction } from '../db/postgres.ts';
import { newUuid, toDeterministicUuid } from '../db/ids.ts';
import { toIso, toNullableIso, toNum } from './types.ts';

export const DEFAULT_PLATFORM_TENANT_KEY = (process.env.DEFAULT_TENANT_ID || 'tnt-demo-sandbox').trim();

export function resolveTenantUuid(tenantId?: string | null): string {
  return toDeterministicUuid(tenantId && tenantId.trim() ? tenantId.trim() : DEFAULT_PLATFORM_TENANT_KEY);
}

/**
 * Ensures the target tenant row exists when initializing default platform data
 * inside a platform-owner transaction (never invoked for arbitrary untrusted IDs).
 */
export async function ensureTenantRowExists(tenantId: string): Promise<string> {
  const tenantUuid = resolveTenantUuid(tenantId);
  await withPlatformOwnerTransaction(async (client) => {
    const exists = await client.query(`SELECT id FROM tenants WHERE id = $1 LIMIT 1`, [tenantUuid]);
    if (exists.rowCount && exists.rowCount > 0) return;
    const slug = tenantId
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || `isp-${tenantUuid.slice(0, 8)}`;
    await client.query(
      `INSERT INTO tenants (id, legacy_id, slug, business_name, owner_email, owner_name, country_code, default_currency, timezone, environment_mode, status)
       VALUES ($1,$2,$3,$4,$5,'Workspace Owner','KE','KES','Africa/Nairobi','simulated','active')
       ON CONFLICT (id) DO NOTHING`,
      [
        tenantUuid,
        tenantId,
        slug,
        process.env.DEFAULT_BUSINESS_NAME || 'fleitexLink ISP',
        (process.env.PLATFORM_OWNER_EMAIL || 'admin@fleitexlink.local').trim().toLowerCase(),
      ]
    );
  });
  return tenantUuid;
}

export interface LegacyPackageRow {
  id: string;
  name: string;
  downloadMbps: number;
  uploadMbps: number;
  priceKes: number;
  durationDays: number;
  durationMinutes: number;
  durationLabel: string;
  billingCycle: 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';
  description: string;
  available: boolean;
  dataAllowanceGb: number;
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface LegacyCustomerRow {
  id: string;
  accountNumber: string;
  fullName: string;
  phone: string;
  email: string;
  location: string;
  estate: string;
  installationDate: string;
  packageId: string;
  packageName: string;
  monthlyAmountKes: number;
  routerMac: string;
  ipAddress: string;
  connectionMethod: 'PPPoE' | 'Static IP' | 'DHCP' | 'Hotspot';
  switchPort: string;
  status: 'active' | 'suspended' | 'overdue' | 'pending' | 'disconnected';
  balanceKes: number;
  expiryDate: string;
  dataUsedGb: number;
  downloadMbps: number;
  uploadMbps: number;
  authUid: string;
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface LegacySubscriptionRow {
  id: string;
  customerId: string;
  customerName: string;
  packageId: string;
  packageName: string;
  amountKes: number;
  startDate: string;
  endDate: string;
  status: 'active' | 'expired' | 'pending' | 'cancelled';
  autoRenew: boolean;
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface LegacyPaymentRow {
  id: string;
  customerId: string;
  customerName: string;
  accountNumber: string;
  phone: string;
  amountKes: number;
  mpesaReceipt: string;
  method: 'mpesa' | 'cash' | 'bank';
  status: 'completed' | 'pending' | 'failed';
  reference: string;
  authUid: string;
  ownerId: string;
  createdAt: string;
}

export interface LegacyPendingCheckoutRow {
  id: string;
  checkoutRequestId: string;
  merchantRequestId: string;
  packageId: string;
  packageName: string;
  amountKes: number;
  phoneNormalized: string;
  macAddress: string;
  deviceIdentifier: string;
  ipAddress: string;
  mode: 'live' | 'sandbox_unconfigured';
  status: 'pending' | 'completed' | 'failed';
  sessionId?: string;
  mpesaReceipt?: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LegacyActivationQueueRow {
  id: string;
  routerId: string;
  paymentId?: string;
  sessionId?: string;
  operation: 'activate_paid' | 'renew_paid' | 'start_trial' | 'disconnect_session' | 'apply_queue';
  deviceMac: string;
  hotspotUsername?: string;
  command: string;
  status: 'queued' | 'retrying' | 'succeeded' | 'failed_permanent';
  attempts: number;
  maxAttempts: number;
  nextRetryAt: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LegacyRouterConfigRow {
  id: string;
  name: string;
  host: string;
  apiPort: number;
  protocol: 'api' | 'api-ssl' | 'rest';
  username: string;
  location: string;
  wanInterface: string;
  uplinkProvider: string;
  status: 'online' | 'offline' | 'degraded' | 'unverified';
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface LegacyTicketRow {
  id: string;
  customerId: string;
  customerName: string;
  authUid: string;
  subject: string;
  message: string;
  category: 'connectivity' | 'billing' | 'package_change' | 'hardware' | 'other';
  priority: 'low' | 'normal' | 'high';
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  reply: string;
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface LegacyStaffRow {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: 'super_admin' | 'admin' | 'technician' | 'billing' | 'support';
  permissions: string[];
  status: 'active' | 'invited' | 'suspended';
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface LegacyActivityLogRow {
  id: string;
  type: 'payment' | 'activation' | 'disconnection' | 'alert' | 'router' | 'package' | 'ticket';
  title: string;
  description: string;
  severity: 'info' | 'success' | 'warning' | 'critical';
  customerId: string;
  ownerId: string;
  createdAt: string;
}

export interface LegacyNotificationRow {
  id: string;
  customerId: string;
  authUid: string;
  title: string;
  message: string;
  type: 'billing' | 'service' | 'maintenance' | 'package';
  read: boolean;
  ownerId: string;
  createdAt: string;
}

export interface LegacySimpleQueueRow {
  id: string;
  targetIp: string;
  customerName: string;
  rateLimit: string;
  state: 'active' | 'disabled';
  commandPreview: string;
  appliedAt: string;
}

export interface LegacyRouterBackupRow {
  id: string;
  routerId: string;
  label: string;
  snapshotSummary: string;
  exportRsc: string;
  createdBy: string;
  createdAt: string;
}

export interface LegacyRouterConfigPlanRow {
  id: string;
  routerId: string;
  backupId?: string;
  title: string;
  status: 'proposed' | 'approved' | 'applied' | 'rolled_back' | 'rejected';
  commands: string[];
  diffSummary: string;
  proposedBy: string;
  approvedBy?: string;
  approvedAt?: string;
  appliedAt?: string;
  rolledBackAt?: string;
  createdAt: string;
}

export interface LegacyNetworkDeviceRow {
  id: string;
  routerId: string;
  name: string;
  macAddress: string;
  ipAddress: string;
  interfaceName: string;
  deviceMode: 'nat_router' | 'bridge_ap' | 'switch' | 'direct_client';
  clientsDirectlyVisible: boolean;
  notes: string;
  lastSeenAt: string;
}

function mapPackageRow(r: Record<string, unknown>, ownerId: string): LegacyPackageRow {
  const durationMinutes = Math.max(1, toNum(r.duration_minutes, 43200));
  const durationDays = toNum(r.duration_days, Math.round((durationMinutes / 1440) * 100) / 100);
  return {
    id: String(r.legacy_id || r.id),
    name: String(r.name),
    downloadMbps: toNum(r.download_mbps, 10),
    uploadMbps: toNum(r.upload_mbps, 5),
    priceKes: toNum(r.price_kes, 0),
    durationDays,
    durationMinutes,
    durationLabel: String(r.duration_label || `${durationDays} Days`),
    billingCycle: (['hourly', 'daily', 'weekly', 'monthly', 'custom'].includes(String(r.billing_cycle))
      ? String(r.billing_cycle)
      : 'monthly') as LegacyPackageRow['billingCycle'],
    description: String(r.description || ''),
    available: Boolean(r.available ?? true),
    dataAllowanceGb: toNum(r.data_allowance_gb, toNum(r.data_cap_mb, 0) / 1024),
    ownerId,
    createdAt: toIso(r.created_at),
    updatedAt: toNullableIso(r.updated_at) || undefined,
  };
}

function mapCustomerRow(r: Record<string, unknown>, fallbackOwnerId: string): LegacyCustomerRow {
  const statusMap: Record<string, LegacyCustomerRow['status']> = {
    active: 'active',
    suspended: 'suspended',
    overdue: 'overdue',
    pending: 'pending',
    disconnected: 'disconnected',
  };
  return {
    id: String(r.legacy_id || r.id),
    accountNumber: String(r.account_number || ''),
    fullName: String(r.full_name || ''),
    phone: String(r.phone_normalized || ''),
    email: String(r.email || ''),
    location: String(r.location || ''),
    estate: String(r.estate || ''),
    installationDate: String(r.installation_date || toIso(r.created_at).slice(0, 10)),
    packageId: r.active_package_id ? String(r.active_package_id) : '',
    packageName: String(r.package_name || ''),
    monthlyAmountKes: toNum(r.monthly_amount_kes, toNum(r.total_spent, 0)),
    routerMac: String(r.router_mac || ''),
    ipAddress: String(r.ip_address || ''),
    connectionMethod: (['PPPoE', 'Static IP', 'DHCP', 'Hotspot'].includes(String(r.connection_method))
      ? String(r.connection_method)
      : 'Hotspot') as LegacyCustomerRow['connectionMethod'],
    switchPort: String(r.switch_port || ''),
    status: statusMap[String(r.status)] || 'active',
    balanceKes: toNum(r.balance_kes, 0),
    expiryDate: toNullableIso(r.expires_at) || toIso(r.created_at),
    dataUsedGb: Math.round((toNum(r.data_used_mb, 0) / 1024) * 100) / 100,
    downloadMbps: toNum(r.download_mbps, 10),
    uploadMbps: toNum(r.upload_mbps, 5),
    authUid: String(r.auth_uid || ''),
    ownerId: String(r.owner_id || fallbackOwnerId),
    createdAt: toIso(r.created_at),
    updatedAt: toNullableIso(r.updated_at) || undefined,
  };
}

function mapQueueRow(r: Record<string, unknown>): LegacyActivationQueueRow {
  return {
    id: String(r.legacy_id || r.id),
    routerId: r.router_id ? String(r.router_id) : '',
    paymentId: r.payment_id ? String(r.payment_id) : undefined,
    sessionId: r.session_id ? String(r.session_id) : undefined,
    operation: (['activate_paid', 'renew_paid', 'start_trial', 'disconnect_session', 'apply_queue'].includes(
      String(r.operation)
    )
      ? String(r.operation)
      : 'activate_paid') as LegacyActivationQueueRow['operation'],
    deviceMac: String(r.device_mac || ''),
    hotspotUsername: r.hotspot_username ? String(r.hotspot_username) : undefined,
    command: String(r.command || ''),
    status: (['queued', 'retrying', 'succeeded', 'failed_permanent'].includes(String(r.status))
      ? String(r.status)
      : 'queued') as LegacyActivationQueueRow['status'],
    attempts: toNum(r.attempts, 0),
    maxAttempts: toNum(r.max_attempts, 5),
    nextRetryAt: r.next_retry_at ? new Date(String(r.next_retry_at)).getTime() : Date.now(),
    lastError: r.last_error ? String(r.last_error) : undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function mapPendingCheckoutRow(r: Record<string, unknown>): LegacyPendingCheckoutRow {
  return {
    id: String(r.legacy_id || r.id),
    checkoutRequestId: String(r.checkout_request_id),
    merchantRequestId: String(r.merchant_request_id || ''),
    packageId: r.package_id ? String(r.package_id) : '',
    packageName: String(r.package_name || ''),
    amountKes: toNum(r.amount_kes, 0),
    phoneNormalized: String(r.phone_normalized || ''),
    macAddress: String(r.mac_address || ''),
    deviceIdentifier: String(r.device_identifier || ''),
    ipAddress: String(r.ip_address || ''),
    mode: r.mode === 'live' ? 'live' : 'sandbox_unconfigured',
    status: (['pending', 'completed', 'failed'].includes(String(r.status))
      ? String(r.status)
      : 'pending') as LegacyPendingCheckoutRow['status'],
    sessionId: r.session_id ? String(r.session_id) : undefined,
    mpesaReceipt: r.mpesa_receipt ? String(r.mpesa_receipt) : undefined,
    failureReason: r.failure_reason ? String(r.failure_reason) : undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export const legacyRepository = {
  // --- Packages ---
  async listPackages(tenantId: string, availableOnly = false): Promise<LegacyPackageRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const sql = availableOnly
        ? `SELECT * FROM packages WHERE tenant_id = $1 AND available = TRUE ORDER BY download_mbps ASC LIMIT 100`
        : `SELECT * FROM packages WHERE tenant_id = $1 ORDER BY download_mbps ASC LIMIT 100`;
      const res = await client.query(sql, [tenantUuid]);
      return res.rows.map((r) => mapPackageRow(r, tenantId));
    });
  },

  async upsertPackage(
    tenantId: string,
    ownerId: string,
    pkg: Omit<LegacyPackageRow, 'ownerId' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): Promise<LegacyPackageRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = pkg.id ? toDeterministicUuid(`pkg:${tenantId}:${pkg.id}`) : newUuid();
    const legacyId = pkg.id || `pkg-${crypto.randomBytes(4).toString('hex')}`;
    const code = legacyId.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 48);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO packages (
           id, legacy_id, tenant_id, code, name, package_type, currency, price_kes,
           download_mbps, upload_mbps, billing_cycle, duration_days, duration_minutes,
           duration_label, data_allowance_gb, data_cap_mb, available, description, updated_at
         ) VALUES ($1,$2,$3,$4,$5,'time','KES',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NOW())
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           price_kes = EXCLUDED.price_kes,
           download_mbps = EXCLUDED.download_mbps,
           upload_mbps = EXCLUDED.upload_mbps,
           billing_cycle = EXCLUDED.billing_cycle,
           duration_days = EXCLUDED.duration_days,
           duration_minutes = EXCLUDED.duration_minutes,
           duration_label = EXCLUDED.duration_label,
           data_allowance_gb = EXCLUDED.data_allowance_gb,
           data_cap_mb = EXCLUDED.data_cap_mb,
           available = EXCLUDED.available,
           description = EXCLUDED.description,
           updated_at = NOW()
         RETURNING *`,
        [
          id,
          legacyId,
          tenantUuid,
          code,
          pkg.name,
          pkg.priceKes,
          pkg.downloadMbps,
          pkg.uploadMbps,
          pkg.billingCycle,
          pkg.durationDays,
          Math.max(1, Math.round(pkg.durationMinutes)),
          pkg.durationLabel,
          pkg.dataAllowanceGb,
          Math.round(pkg.dataAllowanceGb * 1024),
          pkg.available,
          pkg.description || '',
        ]
      );
      return mapPackageRow(res.rows[0], ownerId);
    });
  },

  async deletePackage(tenantId: string, packageId: string): Promise<boolean> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const candidateUuid = toDeterministicUuid(`pkg:${tenantId}:${packageId}`);
    const altUuid = toDeterministicUuid(packageId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `DELETE FROM packages WHERE tenant_id = $1 AND (id = $2 OR id = $3 OR legacy_id = $4)`,
        [tenantUuid, candidateUuid, altUuid, packageId]
      );
      return (res.rowCount || 0) > 0;
    });
  },

  async syncPackages(
    tenantId: string,
    ownerId: string,
    items: Array<Omit<LegacyPackageRow, 'ownerId' | 'createdAt' | 'updatedAt' | 'durationDays'> & { durationDays?: number }>
  ): Promise<number> {
    let count = 0;
    for (const item of items) {
      await this.upsertPackage(tenantId, ownerId, {
        ...item,
        durationDays: item.durationDays ?? Math.round((item.durationMinutes / 1440) * 100) / 100,
      });
      count += 1;
    }
    return count;
  },

  // --- Customers ---
  async listCustomers(tenantId: string, limit = 120): Promise<LegacyCustomerRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM customers WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantUuid, Math.min(500, Math.max(1, limit))]
      );
      return res.rows.map((r) => mapCustomerRow(r, tenantId));
    });
  },

  async getCustomerByAuthUid(tenantId: string, authUid: string): Promise<LegacyCustomerRow | null> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM customers WHERE tenant_id = $1 AND auth_uid = $2 LIMIT 1`,
        [tenantUuid, authUid]
      );
      return res.rows[0] ? mapCustomerRow(res.rows[0], tenantId) : null;
    });
  },

  async createCustomer(
    tenantId: string,
    ownerId: string,
    data: Omit<LegacyCustomerRow, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): Promise<LegacyCustomerRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const legacyId = data.id || `cust-${crypto.randomBytes(4).toString('hex')}`;
    const id = data.id ? toDeterministicUuid(`cust:${tenantId}:${data.id}`) : newUuid();
    const pkgUuid = data.packageId ? toDeterministicUuid(`pkg:${tenantId}:${data.packageId}`) : null;
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const pkgExists = pkgUuid
        ? await client.query(`SELECT id FROM packages WHERE tenant_id = $1 AND (id = $2 OR legacy_id = $3) LIMIT 1`, [
            tenantUuid,
            pkgUuid,
            data.packageId,
          ])
        : null;
      const resolvedPkgId = pkgExists?.rows[0]?.id || null;
      const res = await client.query(
        `INSERT INTO customers (
           id, legacy_id, tenant_id, account_number, full_name, phone_normalized, email,
           location, estate, installation_date, active_package_id, package_name,
           monthly_amount_kes, router_mac, ip_address, connection_method, switch_port,
           status, balance_kes, expires_at, data_used_mb, download_mbps, upload_mbps,
           auth_uid, owner_id, currency
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,'KES'
         )
         ON CONFLICT (id) DO UPDATE SET
           full_name = EXCLUDED.full_name,
           phone_normalized = EXCLUDED.phone_normalized,
           status = EXCLUDED.status,
           updated_at = NOW()
         RETURNING *`,
        [
          id,
          legacyId,
          tenantUuid,
          data.accountNumber.toUpperCase(),
          data.fullName,
          data.phone,
          data.email || null,
          data.location || '',
          data.estate || '',
          data.installationDate || new Date().toISOString().slice(0, 10),
          resolvedPkgId,
          data.packageName || '',
          data.monthlyAmountKes || 0,
          data.routerMac || '',
          data.ipAddress || '',
          data.connectionMethod || 'Hotspot',
          data.switchPort || '',
          data.status || 'active',
          data.balanceKes || 0,
          data.expiryDate || new Date(Date.now() + 30 * 86400_000).toISOString(),
          Math.round((data.dataUsedGb || 0) * 1024),
          data.downloadMbps || 10,
          data.uploadMbps || 5,
          data.authUid || '',
          ownerId,
        ]
      );
      return mapCustomerRow(res.rows[0], ownerId);
    });
  },

  async updateCustomer(tenantId: string, customerId: string, patch: Partial<LegacyCustomerRow>): Promise<LegacyCustomerRow | null> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const idA = toDeterministicUuid(`cust:${tenantId}:${customerId}`);
    const idB = toDeterministicUuid(customerId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const existing = await client.query(
        `SELECT * FROM customers WHERE tenant_id = $1 AND (id = $2 OR id = $3 OR legacy_id = $4) LIMIT 1`,
        [tenantUuid, idA, idB, customerId]
      );
      if (!existing.rows[0]) return null;
      const cur = existing.rows[0];
      const res = await client.query(
        `UPDATE customers SET
           full_name = $2,
           phone_normalized = $3,
           email = $4,
           location = $5,
           estate = $6,
           package_name = $7,
           monthly_amount_kes = $8,
           router_mac = $9,
           ip_address = $10,
           connection_method = $11,
           switch_port = $12,
           status = $13,
           balance_kes = $14,
           expires_at = $15,
           data_used_mb = $16,
           download_mbps = $17,
           upload_mbps = $18,
           updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [
          cur.id,
          patch.fullName ?? cur.full_name,
          patch.phone ?? cur.phone_normalized,
          patch.email ?? cur.email,
          patch.location ?? cur.location,
          patch.estate ?? cur.estate,
          patch.packageName ?? cur.package_name,
          patch.monthlyAmountKes ?? cur.monthly_amount_kes,
          patch.routerMac ?? cur.router_mac,
          patch.ipAddress ?? cur.ip_address,
          patch.connectionMethod ?? cur.connection_method,
          patch.switchPort ?? cur.switch_port,
          patch.status ?? cur.status,
          patch.balanceKes ?? cur.balance_kes,
          patch.expiryDate ?? cur.expires_at,
          patch.dataUsedGb !== undefined ? Math.round(patch.dataUsedGb * 1024) : cur.data_used_mb,
          patch.downloadMbps ?? cur.download_mbps,
          patch.uploadMbps ?? cur.upload_mbps,
        ]
      );
      return mapCustomerRow(res.rows[0], tenantId);
    });
  },

  async deleteCustomer(tenantId: string, customerId: string): Promise<boolean> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const idA = toDeterministicUuid(`cust:${tenantId}:${customerId}`);
    const idB = toDeterministicUuid(customerId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `DELETE FROM customers WHERE tenant_id = $1 AND (id = $2 OR id = $3 OR legacy_id = $4)`,
        [tenantUuid, idA, idB, customerId]
      );
      return (res.rowCount || 0) > 0;
    });
  },

  // --- Subscriptions & Invoices ---
  async listSubscriptions(tenantId: string, limit = 100): Promise<LegacySubscriptionRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM subscriptions WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantUuid, Math.min(300, Math.max(1, limit))]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        customerId: r.customer_id ? String(r.customer_id) : '',
        customerName: String(r.customer_name || ''),
        packageId: r.package_id ? String(r.package_id) : '',
        packageName: String(r.package_name || ''),
        amountKes: toNum(r.amount_kes, 0),
        startDate: toIso(r.starts_at),
        endDate: toIso(r.expires_at),
        status: (['active', 'expired', 'pending', 'cancelled'].includes(String(r.status))
          ? String(r.status)
          : 'active') as LegacySubscriptionRow['status'],
        autoRenew: Boolean(r.auto_renew),
        ownerId: tenantId,
        createdAt: toIso(r.created_at),
        updatedAt: toNullableIso(r.updated_at) || undefined,
      }));
    });
  },

  async createSubscription(
    tenantId: string,
    ownerId: string,
    data: Omit<LegacySubscriptionRow, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): Promise<LegacySubscriptionRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = data.id ? toDeterministicUuid(`sub:${tenantId}:${data.id}`) : newUuid();
    const legacyId = data.id || `sub-${crypto.randomBytes(4).toString('hex')}`;
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const dbStatus = data.status === 'pending' ? 'pending_activation' : data.status;
      const res = await client.query(
        `INSERT INTO subscriptions (
           id, legacy_id, tenant_id, customer_id, customer_name, package_id, package_name,
           amount_kes, starts_at, expires_at, status, auto_renew, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
         ON CONFLICT (id) DO NOTHING
         RETURNING *`,
        [
          id,
          legacyId,
          tenantUuid,
          null,
          data.customerName || '',
          null,
          data.packageName || '',
          data.amountKes || 0,
          data.startDate,
          data.endDate,
          ['pending_activation', 'active', 'expired', 'suspended', 'cancelled'].includes(dbStatus) ? dbStatus : 'active',
          Boolean(data.autoRenew),
        ]
      );
      const r = res.rows[0];
      return {
        id: r ? String(r.legacy_id || r.id) : legacyId,
        customerId: data.customerId,
        customerName: data.customerName,
        packageId: data.packageId,
        packageName: data.packageName,
        amountKes: data.amountKes,
        startDate: data.startDate,
        endDate: data.endDate,
        status: data.status,
        autoRenew: data.autoRenew,
        ownerId,
        createdAt: r ? toIso(r.created_at) : new Date().toISOString(),
      };
    });
  },

  async listInvoices(tenantId: string, limit = 60) {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM invoices WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantUuid, Math.min(200, Math.max(1, limit))]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        invoiceNumber: String(r.invoice_number),
        subscriptionId: r.subscription_id ? String(r.subscription_id) : undefined,
        packageId: r.package_id ? String(r.package_id) : '',
        packageName: String(r.package_name || ''),
        amountKes: toNum(r.amount_kes, 0),
        currency: String(r.currency || 'KES'),
        status: String(r.status) as 'unpaid' | 'paid' | 'void' | 'refunded',
        createdAt: toIso(r.created_at),
        paidAt: toNullableIso(r.paid_at) || undefined,
      }));
    });
  },

  // --- Payments & Callbacks ---
  async listPayments(tenantId: string, options?: { authUid?: string; limit?: number }): Promise<LegacyPaymentRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const lim = Math.min(300, Math.max(1, options?.limit ?? 100));
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = options?.authUid
        ? await client.query(
            `SELECT * FROM payments WHERE tenant_id = $1 AND auth_uid = $2 ORDER BY created_at DESC LIMIT $3`,
            [tenantUuid, options.authUid, lim]
          )
        : await client.query(`SELECT * FROM payments WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`, [
            tenantUuid,
            lim,
          ]);
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        customerId: r.customer_id ? String(r.customer_id) : '',
        customerName: String(r.customer_name || ''),
        accountNumber: String(r.account_number || ''),
        phone: String(r.phone_normalized || ''),
        amountKes: toNum(r.amount_kes, 0),
        mpesaReceipt: String(r.mpesa_receipt || r.mpesa_receipt_number || ''),
        method: (r.method === 'cash' || r.provider === 'cash'
          ? 'cash'
          : r.method === 'bank' || r.provider === 'bank'
            ? 'bank'
            : 'mpesa') as LegacyPaymentRow['method'],
        status: (r.status === 'completed' ? 'completed' : r.status === 'failed' ? 'failed' : 'pending') as LegacyPaymentRow['status'],
        reference: String(r.reference || r.provider_ref || ''),
        authUid: String(r.auth_uid || ''),
        ownerId: tenantId,
        createdAt: toIso(r.created_at),
      }));
    });
  },

  async createPayment(
    tenantId: string,
    ownerId: string,
    data: Omit<LegacyPaymentRow, 'id' | 'ownerId' | 'createdAt'> & { id?: string; idempotencyKey?: string }
  ): Promise<LegacyPaymentRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = data.id ? toDeterministicUuid(`pay:${tenantId}:${data.id}`) : newUuid();
    const legacyId = data.id || `pay-${crypto.randomBytes(4).toString('hex')}`;
    const idemp = data.idempotencyKey || `pay:${tenantUuid}:${legacyId}`;
    const provider = data.method === 'cash' ? 'cash' : data.method === 'bank' ? 'bank' : 'mpesa_daraja';
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO payments (
           id, legacy_id, tenant_id, customer_name, account_number, phone_normalized,
           amount_kes, currency, mpesa_receipt, mpesa_receipt_number, method, provider,
           status, reference, idempotency_key, auth_uid, mode, signature_verified
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'KES',$8,$9,$10,$11,$12,$13,$14,$15,'sandbox_unconfigured',FALSE)
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [
          id,
          legacyId,
          tenantUuid,
          data.customerName || '',
          data.accountNumber || '',
          data.phone || '',
          data.amountKes || 0,
          data.mpesaReceipt || '',
          data.mpesaReceipt || null,
          data.method || 'mpesa',
          provider,
          data.status || 'pending',
          data.reference || '',
          idemp,
          data.authUid || '',
        ]
      );
      const r = res.rows[0];
      return {
        id: r ? String(r.legacy_id || r.id) : legacyId,
        customerId: data.customerId,
        customerName: data.customerName,
        accountNumber: data.accountNumber,
        phone: data.phone,
        amountKes: data.amountKes,
        mpesaReceipt: data.mpesaReceipt,
        method: data.method,
        status: data.status,
        reference: data.reference,
        authUid: data.authUid,
        ownerId,
        createdAt: r ? toIso(r.created_at) : new Date().toISOString(),
      };
    });
  },

  async listPaymentCallbacks(tenantId: string, limit = 60) {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM payment_callbacks WHERE tenant_id = $1 ORDER BY received_at DESC LIMIT $2`,
        [tenantUuid, Math.min(200, Math.max(1, limit))]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        paymentId: r.payment_id ? String(r.payment_id) : undefined,
        checkoutRequestId: String(r.checkout_request_id || ''),
        mpesaReceiptNumber: r.mpesa_receipt_number ? String(r.mpesa_receipt_number) : undefined,
        resultCode: toNum(r.result_code, 0),
        resultDesc: String(r.result_desc || ''),
        signatureValid: Boolean(r.signature_valid),
        isDuplicate: Boolean(r.is_duplicate),
        receivedAt: toIso(r.received_at),
      }));
    });
  },

  async listBandwidthProfiles(tenantId: string) {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM bandwidth_profiles WHERE tenant_id = $1 ORDER BY download_mbps ASC LIMIT 50`,
        [tenantUuid]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        name: String(r.name),
        mikrotikProfileName: String(r.mikrotik_profile_name),
        downloadMbps: toNum(r.download_mbps, 5),
        uploadMbps: toNum(r.upload_mbps, 2),
        sharedUsers: toNum(r.shared_users, 1),
        keepaliveTimeoutSec: toNum(r.keepalive_timeout_sec, 120),
      }));
    });
  },

  // --- Pending Checkouts & Atomic Completion ---
  async createPendingCheckout(tenantId: string, input: Omit<LegacyPendingCheckoutRow, 'id' | 'status' | 'createdAt' | 'updatedAt'>): Promise<LegacyPendingCheckoutRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = newUuid();
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const pkgLookup = await client.query(
        `SELECT id FROM packages WHERE tenant_id = $1 AND (id = $2 OR legacy_id = $3) LIMIT 1`,
        [tenantUuid, toDeterministicUuid(`pkg:${tenantId}:${input.packageId}`), input.packageId]
      );
      const res = await client.query(
        `INSERT INTO pending_checkouts (
           id, tenant_id, checkout_request_id, merchant_request_id, package_id, package_name,
           amount_kes, phone_normalized, mac_address, device_identifier, ip_address, mode, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending')
         RETURNING *`,
        [
          id,
          tenantUuid,
          input.checkoutRequestId,
          input.merchantRequestId,
          pkgLookup.rows[0]?.id || null,
          input.packageName,
          input.amountKes,
          input.phoneNormalized,
          input.macAddress,
          input.deviceIdentifier,
          input.ipAddress || null,
          input.mode,
        ]
      );
      return mapPendingCheckoutRow(res.rows[0]);
    });
  },

  async getPendingCheckout(tenantId: string, checkoutRequestId: string): Promise<LegacyPendingCheckoutRow | null> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM pending_checkouts WHERE tenant_id = $1 AND checkout_request_id = $2 LIMIT 1`,
        [tenantUuid, checkoutRequestId]
      );
      return res.rows[0] ? mapPendingCheckoutRow(res.rows[0]) : null;
    });
  },

  /**
   * Atomically completes a pending checkout with FOR UPDATE locking:
   * prevents duplicate payment processing and duplicate session activation.
   */
  async completeCheckoutAtomic(input: {
    tenantId: string;
    checkoutRequestId: string;
    mpesaReceipt: string;
    signatureValid: boolean;
    renewalPolicy: 'extend_remaining' | 'replace_reset';
    retainOnDisconnect: boolean;
    downloadMbps: number;
    uploadMbps: number;
    durationMinutes: number;
  }): Promise<{
    ok: boolean;
    duplicate?: boolean;
    checkout?: LegacyPendingCheckoutRow;
    sessionId?: string;
    paymentId?: string;
    error?: string;
  }> {
    if (!input.signatureValid) {
      return { ok: false, error: 'Payment callback signature invalid. Access denied.' };
    }
    const tenantUuid = resolveTenantUuid(input.tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const chkRes = await client.query(
        `SELECT * FROM pending_checkouts WHERE tenant_id = $1 AND checkout_request_id = $2 LIMIT 1 FOR UPDATE`,
        [tenantUuid, input.checkoutRequestId]
      );
      const chk = chkRes.rows[0];
      if (!chk) return { ok: false, error: 'Checkout not found.' };

      if (chk.status === 'completed') {
        await client.query(
          `INSERT INTO payment_callbacks (tenant_id, checkout_request_id, mpesa_receipt_number, result_code, result_desc, signature_valid, is_duplicate, raw_payload)
           VALUES ($1,$2,$3,0,'Duplicate callback ignored',TRUE,TRUE,'{}'::jsonb)`,
          [tenantUuid, input.checkoutRequestId, input.mpesaReceipt]
        );
        return {
          ok: true,
          duplicate: true,
          checkout: mapPendingCheckoutRow(chk),
          sessionId: chk.session_id ? String(chk.session_id) : undefined,
        };
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + Math.max(1, input.durationMinutes) * 60_000);
      const invoiceNumber = `INV-${Date.now()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const invId = newUuid();
      const subId = newUuid();
      const payId = newUuid();
      const sessionId = newUuid();
      const hsUser = `HS-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      await client.query(
        `INSERT INTO invoices (id, tenant_id, invoice_number, package_id, package_name, amount_kes, currency, status, paid_at)
         VALUES ($1,$2,$3,$4,$5,$6,'KES','paid',NOW())`,
        [invId, tenantUuid, invoiceNumber, chk.package_id || null, String(chk.package_name || ''), chk.amount_kes]
      );

      await client.query(
        `INSERT INTO subscriptions (
           id, tenant_id, package_id, package_name, amount_kes, device_mac, device_identifier,
           hotspot_username, phone, starts_at, expires_at, renewal_policy, retain_on_disconnect, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active')`,
        [
          subId,
          tenantUuid,
          chk.package_id || null,
          String(chk.package_name || ''),
          chk.amount_kes,
          String(chk.mac_address || ''),
          String(chk.device_identifier || ''),
          hsUser,
          String(chk.phone_normalized || ''),
          now.toISOString(),
          expiresAt.toISOString(),
          input.renewalPolicy,
          input.retainOnDisconnect,
        ]
      );

      await client.query(
        `INSERT INTO payments (
           id, tenant_id, invoice_id, package_id, package_name, provider, method,
           idempotency_key, checkout_request_id, mpesa_receipt, mpesa_receipt_number,
           phone_normalized, device_mac, device_identifier, amount_kes, currency,
           status, mode, signature_verified
         ) VALUES ($1,$2,$3,$4,$5,'mpesa_daraja','mpesa',$6,$7,$8,$8,$9,$10,$11,$12,'KES','completed',$13,TRUE)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          payId,
          tenantUuid,
          invId,
          chk.package_id || null,
          String(chk.package_name || ''),
          `chk:${input.checkoutRequestId}`,
          input.checkoutRequestId,
          input.mpesaReceipt,
          String(chk.phone_normalized || ''),
          String(chk.mac_address || '02:00:00:00:00:FE'),
          String(chk.device_identifier || ''),
          chk.amount_kes,
          chk.mode === 'live' ? 'live' : 'sandbox_unconfigured',
        ]
      );

      await client.query(
        `INSERT INTO payment_callbacks (tenant_id, payment_id, checkout_request_id, mpesa_receipt_number, result_code, result_desc, signature_valid, is_duplicate, raw_payload)
         VALUES ($1,$2,$3,$4,0,'Payment completed',TRUE,FALSE,'{}'::jsonb)`,
        [tenantUuid, payId, input.checkoutRequestId, input.mpesaReceipt]
      );

      await client.query(
        `INSERT INTO hotspot_sessions (
           id, tenant_id, subscription_id, package_id, package_name, session_type, session_mode,
           hotspot_username, mac_address, device_identifier, phone, download_mbps, upload_mbps,
           started_at, expires_at, status
         ) VALUES ($1,$2,$3,$4,$5,'paid','simulated',$6,$7,$8,$9,$10,$11,$12,$13,'active')`,
        [
          sessionId,
          tenantUuid,
          subId,
          chk.package_id || null,
          String(chk.package_name || ''),
          hsUser,
          String(chk.mac_address || '02:00:00:00:00:FE'),
          String(chk.device_identifier || ''),
          String(chk.phone_normalized || ''),
          input.downloadMbps,
          input.uploadMbps,
          now.toISOString(),
          expiresAt.toISOString(),
        ]
      );

      const upd = await client.query(
        `UPDATE pending_checkouts
         SET status = 'completed', session_id = $2, mpesa_receipt = $3, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [chk.id, sessionId, input.mpesaReceipt]
      );

      return { ok: true, checkout: mapPendingCheckoutRow(upd.rows[0]), sessionId, paymentId: payId };
    });
  },

  async failPendingCheckout(tenantId: string, checkoutRequestId: string, reason: string, signatureValid = true): Promise<LegacyPendingCheckoutRow | null> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `UPDATE pending_checkouts
         SET status = 'failed', failure_reason = $3, updated_at = NOW()
         WHERE tenant_id = $1 AND checkout_request_id = $2 AND status = 'pending'
         RETURNING *`,
        [tenantUuid, checkoutRequestId, reason]
      );
      await client.query(
        `INSERT INTO payment_callbacks (tenant_id, checkout_request_id, result_code, result_desc, signature_valid, is_duplicate, raw_payload)
         VALUES ($1,$2,1,$3,$4,FALSE,'{}'::jsonb)`,
        [tenantUuid, checkoutRequestId, reason, signatureValid]
      );
      return res.rows[0] ? mapPendingCheckoutRow(res.rows[0]) : null;
    });
  },

  // --- Activation Queue ---
  async enqueueActivation(input: {
    tenantId: string;
    routerId?: string;
    paymentId?: string;
    sessionId?: string;
    operation: LegacyActivationQueueRow['operation'];
    deviceMac: string;
    hotspotUsername?: string;
    command: string;
    lastError?: string;
  }): Promise<LegacyActivationQueueRow> {
    const tenantUuid = resolveTenantUuid(input.tenantId);
    const id = newUuid();
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const nextRetry = new Date(Date.now() + 5000).toISOString();
      const res = await client.query(
        `INSERT INTO activation_queue (
           id, tenant_id, router_id, payment_id, session_id, operation,
           device_mac, hotspot_username, command, status, attempts, max_attempts,
           next_retry_at, last_error
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued',0,5,$10,$11)
         RETURNING *`,
        [
          id,
          tenantUuid,
          null,
          null,
          null,
          input.operation,
          input.deviceMac,
          input.hotspotUsername || null,
          input.command,
          nextRetry,
          input.lastError || null,
        ]
      );
      return mapQueueRow(res.rows[0]);
    });
  },

  async listActivationQueue(tenantId: string, limit = 100): Promise<LegacyActivationQueueRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM activation_queue WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantUuid, Math.min(300, Math.max(1, limit))]
      );
      return res.rows.map(mapQueueRow);
    });
  },

  async getActivationQueueItem(tenantId: string, queueId: string): Promise<LegacyActivationQueueRow | null> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM activation_queue WHERE tenant_id = $1 AND (id::text = $2 OR legacy_id = $2) LIMIT 1`,
        [tenantUuid, queueId]
      );
      return res.rows[0] ? mapQueueRow(res.rows[0]) : null;
    });
  },

  async updateActivationQueueItem(
    tenantId: string,
    queueId: string,
    patch: { status: LegacyActivationQueueRow['status']; attempts: number; nextRetryAt: number; lastError?: string }
  ): Promise<void> {
    const tenantUuid = resolveTenantUuid(tenantId);
    await withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      await client.query(
        `UPDATE activation_queue
         SET status = $3, attempts = $4, next_retry_at = $5, last_error = $6, updated_at = NOW()
         WHERE tenant_id = $1 AND (id::text = $2 OR legacy_id = $2)`,
        [tenantUuid, queueId, patch.status, patch.attempts, new Date(patch.nextRetryAt).toISOString(), patch.lastError || null]
      );
    });
  },

  // --- Routers, Devices, Backups, Config Plans, Simple Queues ---
  async listDashboardRouters(tenantId: string): Promise<LegacyRouterConfigRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(`SELECT * FROM routers WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 20`, [
        tenantUuid,
      ]);
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        name: String(r.name),
        host: String(r.host),
        apiPort: toNum(r.api_port, 8728),
        protocol: (['api', 'api-ssl', 'rest'].includes(String(r.protocol)) ? String(r.protocol) : 'api') as LegacyRouterConfigRow['protocol'],
        username: String(r.username || 'fleitexlink-api'),
        location: String(r.location_label || 'Main Distribution Rack'),
        wanInterface: String(r.wan_interface || 'ether1'),
        uplinkProvider: String(r.uplink_provider || ''),
        status: (['online', 'offline', 'degraded', 'unverified'].includes(String(r.health_status))
          ? String(r.health_status)
          : 'unverified') as LegacyRouterConfigRow['status'],
        ownerId: tenantId,
        createdAt: toIso(r.created_at),
        updatedAt: toNullableIso(r.updated_at) || undefined,
      }));
    });
  },

  async upsertDashboardRouter(
    tenantId: string,
    ownerId: string,
    data: Omit<LegacyRouterConfigRow, 'ownerId' | 'createdAt' | 'updatedAt'> & { encryptedPassword?: string }
  ): Promise<LegacyRouterConfigRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = toDeterministicUuid(`rtr:${tenantId}:${data.id}`);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO routers (
           id, legacy_id, tenant_id, name, model, routeros_version, routeros_major, router_mode,
           host, api_port, protocol, username, encrypted_password, wan_interface, health_status, updated_at
         ) VALUES ($1,$2,$3,$4,'RouterOS Device','Unknown',7,'simulated',$5,$6,$7,$8,$9,$10,$11,NOW())
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           host = EXCLUDED.host,
           api_port = EXCLUDED.api_port,
           protocol = EXCLUDED.protocol,
           username = EXCLUDED.username,
           encrypted_password = COALESCE(NULLIF(EXCLUDED.encrypted_password, ''), routers.encrypted_password),
           wan_interface = EXCLUDED.wan_interface,
           health_status = EXCLUDED.health_status,
           updated_at = NOW()
         RETURNING *`,
        [
          id,
          data.id,
          tenantUuid,
          data.name,
          data.host,
          data.apiPort,
          data.protocol,
          data.username || 'fleitexlink-api',
          data.encryptedPassword || '',
          data.wanInterface || 'ether1',
          data.status || 'unverified',
        ]
      );
      const r = res.rows[0];
      return {
        id: String(r.legacy_id || r.id),
        name: String(r.name),
        host: String(r.host),
        apiPort: toNum(r.api_port, 8728),
        protocol: String(r.protocol) as LegacyRouterConfigRow['protocol'],
        username: String(r.username || 'fleitexlink-api'),
        location: data.location || 'Main Distribution Rack',
        wanInterface: String(r.wan_interface || 'ether1'),
        uplinkProvider: data.uplinkProvider || '',
        status: String(r.health_status) as LegacyRouterConfigRow['status'],
        ownerId,
        createdAt: toIso(r.created_at),
        updatedAt: toNullableIso(r.updated_at) || undefined,
      };
    });
  },

  async listNetworkDevices(tenantId: string): Promise<LegacyNetworkDeviceRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM network_devices WHERE tenant_id = $1 ORDER BY last_seen_at DESC LIMIT 100`,
        [tenantUuid]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        routerId: r.router_id ? String(r.router_id) : '',
        name: String(r.name),
        macAddress: String(r.mac_address || ''),
        ipAddress: String(r.ip_address || ''),
        interfaceName: String(r.interface_name || ''),
        deviceMode: (['nat_router', 'bridge_ap', 'switch', 'direct_client'].includes(String(r.device_mode))
          ? String(r.device_mode)
          : 'direct_client') as LegacyNetworkDeviceRow['deviceMode'],
        clientsDirectlyVisible: Boolean(r.clients_directly_visible),
        notes: String(r.notes || ''),
        lastSeenAt: toIso(r.last_seen_at),
      }));
    });
  },

  async listSimpleQueues(tenantId: string): Promise<LegacySimpleQueueRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM simple_queues WHERE tenant_id = $1 ORDER BY updated_at DESC LIMIT 100`,
        [tenantUuid]
      );
      return res.rows.map((r) => ({
        id: String(r.customer_key),
        targetIp: String(r.target_ip),
        customerName: String(r.customer_name),
        rateLimit: String(r.rate_limit),
        state: r.state === 'disabled' ? 'disabled' : 'active',
        commandPreview: String(r.command_preview || ''),
        appliedAt: toIso(r.applied_at),
      }));
    });
  },

  async upsertSimpleQueue(tenantId: string, q: LegacySimpleQueueRow): Promise<LegacySimpleQueueRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      await client.query(
        `INSERT INTO simple_queues (tenant_id, customer_key, customer_name, target_ip, rate_limit, state, command_preview, applied_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())
         ON CONFLICT (tenant_id, customer_key) DO UPDATE SET
           customer_name = EXCLUDED.customer_name,
           target_ip = EXCLUDED.target_ip,
           rate_limit = EXCLUDED.rate_limit,
           state = EXCLUDED.state,
           command_preview = EXCLUDED.command_preview,
           applied_at = EXCLUDED.applied_at,
           updated_at = NOW()`,
        [tenantUuid, q.id, q.customerName, q.targetIp, q.rateLimit, q.state, q.commandPreview, q.appliedAt]
      );
      return q;
    });
  },

  async listRouterBackups(tenantId: string): Promise<LegacyRouterBackupRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM router_backups WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 40`,
        [tenantUuid]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        routerId: r.router_id ? String(r.router_id) : '',
        label: String(r.label),
        snapshotSummary: String(r.snapshot_summary || ''),
        exportRsc: String(r.export_rsc || ''),
        createdBy: String(r.created_by || 'admin'),
        createdAt: toIso(r.created_at),
      }));
    });
  },

  async createRouterBackup(tenantId: string, input: Omit<LegacyRouterBackupRow, 'id' | 'createdAt'>): Promise<LegacyRouterBackupRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = newUuid();
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO router_backups (id, tenant_id, router_id, label, snapshot_summary, export_rsc, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [id, tenantUuid, null, input.label, input.snapshotSummary, input.exportRsc, input.createdBy]
      );
      const r = res.rows[0];
      return {
        id: String(r.id),
        routerId: input.routerId,
        label: input.label,
        snapshotSummary: input.snapshotSummary,
        exportRsc: input.exportRsc,
        createdBy: input.createdBy,
        createdAt: toIso(r.created_at),
      };
    });
  },

  async listRouterConfigPlans(tenantId: string): Promise<LegacyRouterConfigPlanRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM router_config_plans WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 40`,
        [tenantUuid]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        routerId: r.router_id ? String(r.router_id) : '',
        backupId: r.backup_id ? String(r.backup_id) : undefined,
        title: String(r.title),
        status: String(r.status) as LegacyRouterConfigPlanRow['status'],
        commands: Array.isArray(r.commands) ? (r.commands as string[]) : [],
        diffSummary: String(r.diff_summary || ''),
        proposedBy: String(r.proposed_by || 'admin'),
        approvedBy: r.approved_by ? String(r.approved_by) : undefined,
        approvedAt: toNullableIso(r.approved_at) || undefined,
        appliedAt: toNullableIso(r.applied_at) || undefined,
        rolledBackAt: toNullableIso(r.rolled_back_at) || undefined,
        createdAt: toIso(r.created_at),
      }));
    });
  },

  async createRouterConfigPlan(
    tenantId: string,
    input: Omit<LegacyRouterConfigPlanRow, 'id' | 'createdAt'>
  ): Promise<LegacyRouterConfigPlanRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = newUuid();
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO router_config_plans (id, tenant_id, router_id, title, status, commands, diff_summary, proposed_by)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING *`,
        [id, tenantUuid, null, input.title, input.status, JSON.stringify(input.commands), input.diffSummary, input.proposedBy]
      );
      const r = res.rows[0];
      return {
        ...input,
        id: String(r.id),
        createdAt: toIso(r.created_at),
      };
    });
  },

  async updateRouterConfigPlanStatus(
    tenantId: string,
    planId: string,
    status: LegacyRouterConfigPlanRow['status'],
    actorEmail?: string
  ): Promise<LegacyRouterConfigPlanRow | null> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `UPDATE router_config_plans
         SET status = $3,
             approved_by = CASE WHEN $3 = 'approved' THEN $4 ELSE approved_by END,
             approved_at = CASE WHEN $3 = 'approved' THEN NOW() ELSE approved_at END,
             applied_at = CASE WHEN $3 = 'applied' THEN NOW() ELSE applied_at END,
             rolled_back_at = CASE WHEN $3 = 'rolled_back' THEN NOW() ELSE rolled_back_at END
         WHERE tenant_id = $1 AND (id::text = $2 OR legacy_id = $2)
         RETURNING *`,
        [tenantUuid, planId, status, actorEmail || null]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.legacy_id || r.id),
        routerId: r.router_id ? String(r.router_id) : '',
        backupId: r.backup_id ? String(r.backup_id) : undefined,
        title: String(r.title),
        status: String(r.status) as LegacyRouterConfigPlanRow['status'],
        commands: Array.isArray(r.commands) ? (r.commands as string[]) : [],
        diffSummary: String(r.diff_summary || ''),
        proposedBy: String(r.proposed_by || 'admin'),
        approvedBy: r.approved_by ? String(r.approved_by) : undefined,
        approvedAt: toNullableIso(r.approved_at) || undefined,
        appliedAt: toNullableIso(r.applied_at) || undefined,
        rolledBackAt: toNullableIso(r.rolled_back_at) || undefined,
        createdAt: toIso(r.created_at),
      };
    });
  },

  // --- Support Tickets ---
  async listTickets(tenantId: string, options?: { authUid?: string; limit?: number }): Promise<LegacyTicketRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const lim = Math.min(200, Math.max(1, options?.limit ?? 100));
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = options?.authUid
        ? await client.query(
            `SELECT * FROM support_tickets WHERE tenant_id = $1 AND auth_uid = $2 ORDER BY created_at DESC LIMIT $3`,
            [tenantUuid, options.authUid, lim]
          )
        : await client.query(`SELECT * FROM support_tickets WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`, [
            tenantUuid,
            lim,
          ]);
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        customerId: r.customer_id ? String(r.customer_id) : '',
        customerName: String(r.customer_name || ''),
        authUid: String(r.auth_uid || ''),
        subject: String(r.subject),
        message: String(r.description || ''),
        category: (['connectivity', 'billing', 'package_change', 'hardware', 'other'].includes(String(r.category))
          ? String(r.category)
          : 'other') as LegacyTicketRow['category'],
        priority: (['low', 'normal', 'high'].includes(String(r.priority)) ? String(r.priority) : 'normal') as LegacyTicketRow['priority'],
        status: (['open', 'in_progress', 'resolved', 'closed'].includes(String(r.status))
          ? String(r.status)
          : 'open') as LegacyTicketRow['status'],
        reply: String(r.reply || ''),
        ownerId: tenantId,
        createdAt: toIso(r.created_at),
        updatedAt: toNullableIso(r.updated_at) || undefined,
      }));
    });
  },

  async createTicket(
    tenantId: string,
    ownerId: string,
    data: Omit<LegacyTicketRow, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): Promise<LegacyTicketRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = data.id ? toDeterministicUuid(`tkt:${tenantId}:${data.id}`) : newUuid();
    const legacyId = data.id || `tkt-${crypto.randomBytes(4).toString('hex')}`;
    const ticketNum = `TKT-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO support_tickets (
           id, legacy_id, tenant_id, tenant_name, ticket_number, customer_name, auth_uid,
           subject, description, category, priority, status, reply
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO NOTHING
         RETURNING *`,
        [
          id,
          legacyId,
          tenantUuid,
          tenantId,
          ticketNum,
          data.customerName || '',
          data.authUid || '',
          data.subject,
          data.message,
          data.category || 'other',
          data.priority || 'normal',
          data.status || 'open',
          data.reply || '',
        ]
      );
      const r = res.rows[0];
      return {
        ...data,
        id: r ? String(r.legacy_id || r.id) : legacyId,
        ownerId,
        createdAt: r ? toIso(r.created_at) : new Date().toISOString(),
      };
    });
  },

  async updateTicket(
    tenantId: string,
    ticketId: string,
    patch: Partial<Pick<LegacyTicketRow, 'status' | 'priority' | 'reply' | 'category'>>
  ): Promise<LegacyTicketRow | null> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const curRes = await client.query(
        `SELECT * FROM support_tickets WHERE tenant_id = $1 AND (id::text = $2 OR legacy_id = $2) LIMIT 1`,
        [tenantUuid, ticketId]
      );
      if (!curRes.rows[0]) return null;
      const cur = curRes.rows[0];
      const res = await client.query(
        `UPDATE support_tickets SET status = $2, priority = $3, reply = $4, category = $5, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [cur.id, patch.status ?? cur.status, patch.priority ?? cur.priority, patch.reply ?? cur.reply, patch.category ?? cur.category]
      );
      const r = res.rows[0];
      return {
        id: String(r.legacy_id || r.id),
        customerId: r.customer_id ? String(r.customer_id) : '',
        customerName: String(r.customer_name || ''),
        authUid: String(r.auth_uid || ''),
        subject: String(r.subject),
        message: String(r.description || ''),
        category: String(r.category) as LegacyTicketRow['category'],
        priority: String(r.priority) as LegacyTicketRow['priority'],
        status: String(r.status) as LegacyTicketRow['status'],
        reply: String(r.reply || ''),
        ownerId: tenantId,
        createdAt: toIso(r.created_at),
        updatedAt: toNullableIso(r.updated_at) || undefined,
      };
    });
  },

  // --- Staff Members ---
  async listStaffMembers(tenantId: string): Promise<LegacyStaffRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM staff_members WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 60`,
        [tenantUuid]
      );
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        fullName: String(r.full_name),
        email: String(r.email),
        phone: String(r.phone || ''),
        role: (['super_admin', 'admin', 'technician', 'billing', 'support'].includes(String(r.role))
          ? String(r.role)
          : 'technician') as LegacyStaffRow['role'],
        permissions: Array.isArray(r.permissions) ? (r.permissions as string[]) : [],
        status: (['active', 'invited', 'suspended'].includes(String(r.status))
          ? String(r.status)
          : 'active') as LegacyStaffRow['status'],
        ownerId: tenantId,
        createdAt: toIso(r.created_at),
        updatedAt: toNullableIso(r.updated_at) || undefined,
      }));
    });
  },

  async createStaffMember(
    tenantId: string,
    ownerId: string,
    data: Omit<LegacyStaffRow, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'> & { id?: string }
  ): Promise<LegacyStaffRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = data.id ? toDeterministicUuid(`stf:${tenantId}:${data.id}`) : newUuid();
    const legacyId = data.id || `stf-${crypto.randomBytes(4).toString('hex')}`;
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `INSERT INTO staff_members (id, legacy_id, tenant_id, full_name, email, phone, role, permissions, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
         ON CONFLICT (id) DO NOTHING
         RETURNING *`,
        [id, legacyId, tenantUuid, data.fullName, data.email, data.phone || '', data.role, JSON.stringify(data.permissions || []), data.status]
      );
      const r = res.rows[0];
      return {
        ...data,
        id: r ? String(r.legacy_id || r.id) : legacyId,
        ownerId,
        createdAt: r ? toIso(r.created_at) : new Date().toISOString(),
      };
    });
  },

  async deleteStaffMember(tenantId: string, staffId: string): Promise<boolean> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `DELETE FROM staff_members WHERE tenant_id = $1 AND (id::text = $2 OR legacy_id = $2)`,
        [tenantUuid, staffId]
      );
      return (res.rowCount || 0) > 0;
    });
  },

  // --- Notifications (dashboard) ---
  async listDashboardNotifications(tenantId: string, options?: { authUid?: string; limit?: number }): Promise<LegacyNotificationRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const lim = Math.min(100, Math.max(1, options?.limit ?? 40));
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = options?.authUid
        ? await client.query(
            `SELECT * FROM notifications WHERE tenant_id = $1 AND auth_uid = $2 ORDER BY created_at DESC LIMIT $3`,
            [tenantUuid, options.authUid, lim]
          )
        : await client.query(`SELECT * FROM notifications WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`, [
            tenantUuid,
            lim,
          ]);
      return res.rows.map((r) => ({
        id: String(r.legacy_id || r.id),
        customerId: '',
        authUid: String(r.auth_uid || ''),
        title: String(r.subject || ''),
        message: String(r.message || ''),
        type: 'service' as const,
        read: Boolean(r.read_flag),
        ownerId: tenantId,
        createdAt: toIso(r.created_at),
      }));
    });
  },

  async markNotificationRead(tenantId: string, id: string): Promise<void> {
    const tenantUuid = resolveTenantUuid(tenantId);
    await withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      await client.query(
        `UPDATE notifications SET read_flag = TRUE WHERE tenant_id = $1 AND (id::text = $2 OR legacy_id = $2)`,
        [tenantUuid, id]
      );
    });
  },

  // --- Activity Logs (mapped onto audit_logs) ---
  async listActivityLogs(tenantId: string, limit = 60): Promise<LegacyActivityLogRow[]> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `SELECT * FROM audit_logs WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [tenantUuid, Math.min(200, Math.max(1, limit))]
      );
      return res.rows.map((r) => {
        const meta = (r.metadata && typeof r.metadata === 'object' ? r.metadata : {}) as Record<string, unknown>;
        return {
          id: String(r.id),
          type: (['payment', 'activation', 'disconnection', 'alert', 'router', 'package', 'ticket'].includes(
            String(meta.type || r.target_type)
          )
            ? String(meta.type || r.target_type)
            : 'router') as LegacyActivityLogRow['type'],
          title: String(meta.title || r.summary || r.action),
          description: String(meta.description || r.summary || r.action),
          severity: (['info', 'success', 'warning', 'critical'].includes(String(meta.severity))
            ? String(meta.severity)
            : 'info') as LegacyActivityLogRow['severity'],
          customerId: String(meta.customerId || ''),
          ownerId: tenantId,
          createdAt: toIso(r.created_at),
        };
      });
    });
  },

  async createActivityLog(
    tenantId: string,
    actorEmail: string,
    actorRole: string,
    data: Omit<LegacyActivityLogRow, 'id' | 'ownerId' | 'createdAt'>
  ): Promise<LegacyActivityLogRow> {
    const tenantUuid = resolveTenantUuid(tenantId);
    const id = newUuid();
    await withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      await client.query(
        `INSERT INTO audit_logs (id, tenant_id, actor_email, actor_role, action, target_type, target_id, summary, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
        [
          id,
          tenantUuid,
          actorEmail,
          actorRole,
          `activity.${data.type}`,
          data.type,
          data.customerId || null,
          data.title,
          JSON.stringify(data),
        ]
      );
    });
    return { ...data, id, ownerId: tenantId, createdAt: new Date().toISOString() };
  },

  // --- Terminate Hotspot Session ---
  async terminateHotspotSession(tenantId: string, sessionId: string, reason: string): Promise<Record<string, unknown> | null> {
    const tenantUuid = resolveTenantUuid(tenantId);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const res = await client.query(
        `UPDATE hotspot_sessions
         SET status = 'terminated', terminated_reason = $3, last_synced_at = NOW()
         WHERE tenant_id = $1 AND (id::text = $2 OR legacy_id = $2)
         RETURNING *`,
        [tenantUuid, sessionId, reason]
      );
      return res.rows[0] || null;
    });
  },
};
