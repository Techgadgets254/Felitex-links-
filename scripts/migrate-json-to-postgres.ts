/**
 * Non-destructive, idempotent JSON -> PostgreSQL migration & reconciliation tool.
 *
 * Usage:
 *   DATABASE_URL="postgres://..." npx tsx scripts/migrate-json-to-postgres.ts
 *   DATABASE_URL="postgres://..." npx tsx scripts/migrate-json-to-postgres.ts --dry-run
 *
 * Guarantees:
 *   - Original .fleitexlink-*.json files are opened read-only and preserved untouched.
 *   - Safe repeated execution via deterministic UUIDs + ON CONFLICT DO NOTHING.
 *   - Never silently overwrites existing PostgreSQL rows.
 *   - Maintains tenant relationships and foreign keys.
 *   - Per-entity savepoints capture individual failures without corrupting prior tables.
 *   - Prints imported, skipped, and failed counts plus post-import verification totals.
 *
 * Rollback Procedure:
 *   1. If migration fails before COMMIT, PostgreSQL automatically rolls back the entire transaction.
 *   2. For a dry-run verification without committing, pass --dry-run.
 *   3. If a post-import rollback is required, restore from the pre-migration pg_dump snapshot taken before cutover
 *      (original JSON files remain intact on disk as a fallback reference).
 */
import fs from 'node:fs';
import path from 'node:path';
import { config as loadEnv } from 'dotenv';
import {
  checkDatabaseHealth,
  closePostgresPool,
  isPostgresConfigured,
  runMigrations,
  withDbTransaction,
} from '../server/db/postgres.ts';
import { toDeterministicUuid } from '../server/db/ids.ts';

loadEnv();

const DRY_RUN = process.argv.includes('--dry-run');

interface EntityCounter {
  source: number;
  imported: number;
  skipped: number;
  failed: number;
  pgCountAfter?: number;
}

function makeCounter(source: number): EntityCounter {
  return { source, imported: 0, skipped: 0, failed: 0 };
}

function readJsonIfExists<T>(filename: string): T | null {
  const fullPath = path.resolve(process.cwd(), filename);
  if (!fs.existsSync(fullPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(fullPath, 'utf8')) as T;
  } catch (err) {
    console.warn(`Skipping unreadable ${filename}:`, err instanceof Error ? err.message : err);
    return null;
  }
}

async function main() {
  if (!isPostgresConfigured()) {
    console.error('DATABASE_URL is not set. Aborting without modifying any files or database state.');
    process.exit(1);
  }

  const health = await checkDatabaseHealth();
  if (!health.connected) {
    console.error('Cannot connect to PostgreSQL:', health.error);
    process.exit(1);
  }

  if (!DRY_RUN) {
    const mig = await runMigrations();
    console.log('Migrations applied:', mig.applied, 'Already applied:', mig.alreadyApplied);
  } else {
    console.log('[DRY RUN] Transaction will be ROLLED BACK at the end; no changes will persist.');
  }

  const saasData = readJsonIfExists<{
    plans?: Array<Record<string, unknown>>;
    tenants?: Array<Record<string, unknown>>;
    tenantInvoices?: Array<Record<string, unknown>>;
    locations?: Array<Record<string, unknown>>;
    routers?: Array<Record<string, unknown>>;
    packages?: Array<Record<string, unknown>>;
    customers?: Array<Record<string, unknown>>;
    paymentConfigs?: Array<Record<string, unknown>>;
    transactions?: Array<Record<string, unknown>>;
    sessions?: Array<Record<string, unknown>>;
    tickets?: Array<Record<string, unknown>>;
  }>('.fleitexlink-saas-store.json');

  const authData = readJsonIfExists<{
    accounts?: Array<Record<string, unknown>>;
  }>('.fleitexlink-auth-store.json');

  const runtimeData = readJsonIfExists<{
    networkDevices?: Array<Record<string, unknown>>;
    bandwidthProfiles?: Array<Record<string, unknown>>;
    trialHistory?: Array<Record<string, unknown>>;
    subscriptions?: Array<Record<string, unknown>>;
    invoices?: Array<Record<string, unknown>>;
    payments?: Array<Record<string, unknown>>;
    paymentCallbacks?: Array<Record<string, unknown>>;
    activationQueue?: Array<Record<string, unknown>>;
    routerBackups?: Array<Record<string, unknown>>;
    routerConfigPlans?: Array<Record<string, unknown>>;
    auditLogs?: Array<Record<string, unknown>>;
    networkEvents?: Array<Record<string, unknown>>;
    notifications?: Array<Record<string, unknown>>;
    hotspotConfigSnapshot?: Record<string, unknown> | null;
    pendingCheckoutsSnapshot?: Array<Record<string, unknown>>;
  }>('.fleitexlink-runtime-store.json');

  const counters: Record<string, EntityCounter> = {
    saas_plans: makeCounter(saasData?.plans?.length || 0),
    tenants: makeCounter(saasData?.tenants?.length || 0),
    locations: makeCounter(saasData?.locations?.length || 0),
    routers: makeCounter(saasData?.routers?.length || 0),
    network_devices: makeCounter(runtimeData?.networkDevices?.length || 0),
    bandwidth_profiles: makeCounter(runtimeData?.bandwidthProfiles?.length || 0),
    packages: makeCounter(saasData?.packages?.length || 0),
    customers: makeCounter(saasData?.customers?.length || 0),
    subscriptions: makeCounter(runtimeData?.subscriptions?.length || 0),
    invoices: makeCounter(runtimeData?.invoices?.length || 0),
    tenant_payment_configs: makeCounter(saasData?.paymentConfigs?.length || 0),
    payments: makeCounter((saasData?.transactions?.length || 0) + (runtimeData?.payments?.length || 0)),
    payment_callbacks: makeCounter(runtimeData?.paymentCallbacks?.length || 0),
    hotspot_configs: makeCounter(runtimeData?.hotspotConfigSnapshot ? 1 : 0),
    hotspot_sessions: makeCounter(saasData?.sessions?.length || 0),
    pending_checkouts: makeCounter(runtimeData?.pendingCheckoutsSnapshot?.length || 0),
    activation_queue: makeCounter(runtimeData?.activationQueue?.length || 0),
    router_backups: makeCounter(runtimeData?.routerBackups?.length || 0),
    router_config_plans: makeCounter(runtimeData?.routerConfigPlans?.length || 0),
    audit_logs: makeCounter(runtimeData?.auditLogs?.length || 0),
    network_events: makeCounter(runtimeData?.networkEvents?.length || 0),
    tenant_invoices: makeCounter(saasData?.tenantInvoices?.length || 0),
    support_tickets: makeCounter(saasData?.tickets?.length || 0),
    auth_accounts: makeCounter(authData?.accounts?.length || 0),
    trial_history: makeCounter(runtimeData?.trialHistory?.length || 0),
    notifications: makeCounter(runtimeData?.notifications?.length || 0),
  };

  const errors: string[] = [];

  async function tryInsert(
    entity: string,
    client: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> },
    sql: string,
    params: unknown[],
    label: string
  ) {
    await client.query('SAVEPOINT sp_item');
    try {
      const res = await client.query(sql, params);
      await client.query('RELEASE SAVEPOINT sp_item');
      if ((res.rowCount || 0) > 0) counters[entity].imported += 1;
      else counters[entity].skipped += 1;
    } catch (err) {
      await client.query('ROLLBACK TO SAVEPOINT sp_item');
      counters[entity].failed += 1;
      errors.push(`${entity}[${label}]: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  try {
    await withDbTransaction(async (client) => {
      await client.query(`SELECT set_config('app.is_platform_owner', 'true', true)`);

      for (const plan of saasData?.plans || []) {
        const legacyId = String(plan.id || plan.code);
        await tryInsert(
          'saas_plans',
          client,
          `INSERT INTO saas_plans (id, legacy_id, code, name, currency, price_monthly, trial_days, max_routers, max_locations, max_customers, features, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
           ON CONFLICT (code) DO NOTHING`,
          [
            toDeterministicUuid(legacyId),
            legacyId,
            String(plan.code || 'starter'),
            String(plan.name || 'Starter'),
            String(plan.currency || 'USD').slice(0, 3),
            Number(plan.priceMonthly || 0),
            Number(plan.trialDays || 14),
            Number(plan.maxRouters || 3),
            Number(plan.maxLocations || 2),
            Number(plan.maxCustomers || 250),
            JSON.stringify(plan.features || []),
            Boolean(plan.isActive ?? true),
          ],
          legacyId
        );
      }

      for (const tenant of saasData?.tenants || []) {
        const legacyId = String(tenant.id);
        const tenantUuid = toDeterministicUuid(legacyId);
        const planUuid = tenant.saasPlanId ? toDeterministicUuid(String(tenant.saasPlanId)) : null;
        await tryInsert(
          'tenants',
          client,
          `INSERT INTO tenants (id, legacy_id, slug, business_name, owner_email, owner_name, country_code, default_currency, timezone, logo_url, primary_color, environment_mode, status, saas_plan_id, trial_ends_at, subscription_expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
           ON CONFLICT (slug) DO NOTHING`,
          [
            tenantUuid,
            legacyId,
            String(tenant.slug),
            String(tenant.businessName),
            String(tenant.ownerEmail),
            String(tenant.ownerName || 'Owner'),
            String(tenant.countryCode || 'KE').slice(0, 2),
            String(tenant.defaultCurrency || 'KES').slice(0, 3),
            String(tenant.timezone || 'UTC'),
            String(tenant.logoUrl || ''),
            String(tenant.primaryColor || '#2563eb'),
            tenant.environmentMode === 'production' ? 'production' : 'simulated',
            ['pending', 'trial', 'active', 'suspended', 'cancelled'].includes(String(tenant.status))
              ? String(tenant.status)
              : 'trial',
            planUuid,
            tenant.trialEndsAt ? String(tenant.trialEndsAt) : null,
            tenant.subscriptionExpiresAt ? String(tenant.subscriptionExpiresAt) : null,
          ],
          legacyId
        );
      }

      for (const loc of saasData?.locations || []) {
        const legacyId = String(loc.id);
        await tryInsert(
          'locations',
          client,
          `INSERT INTO locations (id, legacy_id, tenant_id, name, address, city, country_code, timezone, topology_note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (tenant_id, name) DO NOTHING`,
          [
            toDeterministicUuid(legacyId),
            legacyId,
            toDeterministicUuid(String(loc.tenantId)),
            String(loc.name),
            String(loc.address || ''),
            String(loc.city || ''),
            String(loc.countryCode || 'KE').slice(0, 2),
            String(loc.timezone || 'UTC'),
            String(loc.topologyNote || ''),
          ],
          legacyId
        );
      }

      for (const rtr of saasData?.routers || []) {
        const legacyId = String(rtr.id);
        const caps = (rtr.capabilities && typeof rtr.capabilities === 'object' ? rtr.capabilities : {}) as Record<string, unknown>;
        await tryInsert(
          'routers',
          client,
          `INSERT INTO routers (id, legacy_id, tenant_id, location_id, name, model, routeros_version, routeros_major, router_mode, host, api_port, protocol, username, encrypted_password, wireguard_enabled, wan_type, wan_interface, lan_interface, lan_subnet, dhcp_pool, hotspot_interface, auth_mode, nat_enabled, capabilities, health_status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb,$25)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(legacyId),
            legacyId,
            toDeterministicUuid(String(rtr.tenantId)),
            rtr.locationId ? toDeterministicUuid(String(rtr.locationId)) : null,
            String(rtr.name),
            String(caps.boardName || 'RouterOS Device'),
            String(caps.routerOsVersion || 'Unknown'),
            Number(caps.routerOsMajor) === 6 ? 6 : 7,
            rtr.routerMode === 'physical' ? 'physical' : 'simulated',
            String(rtr.host || '127.0.0.1'),
            Number(rtr.apiPort || 8728),
            ['api', 'api-ssl', 'rest'].includes(String(rtr.protocol)) ? String(rtr.protocol) : 'api',
            String(rtr.username || 'fleitexlink-api'),
            String(rtr.encryptedPassword || ''),
            Boolean(rtr.wireguardEnabled),
            ['pppoe', 'dhcp', 'static'].includes(String(rtr.wanType)) ? String(rtr.wanType) : 'dhcp',
            String(rtr.wanInterface || 'ether1'),
            String(rtr.lanInterface || 'bridge-lan'),
            rtr.lanSubnet ? String(rtr.lanSubnet) : null,
            String(rtr.dhcpPool || ''),
            String(rtr.hotspotInterface || 'bridge-lan'),
            ['native_hotspot', 'radius', 'hybrid'].includes(String(rtr.authMode)) ? String(rtr.authMode) : 'native_hotspot',
            Boolean(rtr.natEnabled ?? true),
            JSON.stringify(caps),
            rtr.status === 'offline' ? 'offline' : 'online',
          ],
          legacyId
        );
      }

      for (const pkg of saasData?.packages || []) {
        const legacyId = String(pkg.id);
        await tryInsert(
          'packages',
          client,
          `INSERT INTO packages (id, legacy_id, tenant_id, code, name, package_type, currency, price_kes, download_mbps, upload_mbps, billing_cycle, duration_minutes, duration_label, data_cap_mb, available, description)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'custom',$11,$12,$13,$14,$15)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(legacyId),
            legacyId,
            toDeterministicUuid(String(pkg.tenantId)),
            legacyId.toLowerCase(),
            String(pkg.name),
            ['time', 'data', 'bandwidth', 'hybrid'].includes(String(pkg.packageType)) ? String(pkg.packageType) : 'time',
            String(pkg.currency || 'USD').slice(0, 3),
            Number(pkg.price || 0),
            Number(pkg.downloadMbps || 5),
            Number(pkg.uploadMbps || 2),
            Math.max(1, Number(pkg.durationMinutes || 60)),
            String(pkg.durationLabel || '1 Hour'),
            Number(pkg.dataCapMb || 0),
            Boolean(pkg.enabled ?? true),
            String(pkg.description || ''),
          ],
          legacyId
        );
      }

      for (const cust of saasData?.customers || []) {
        const legacyId = String(cust.id);
        await tryInsert(
          'customers',
          client,
          `INSERT INTO customers (id, legacy_id, tenant_id, account_number, full_name, phone_normalized, email, currency, devices, data_used_mb, total_spent, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(legacyId),
            legacyId,
            toDeterministicUuid(String(cust.tenantId)),
            legacyId.toUpperCase(),
            String(cust.fullName),
            String(cust.phone || ''),
            cust.email ? String(cust.email).toLowerCase() : null,
            String(cust.currency || 'USD').slice(0, 3),
            JSON.stringify(cust.devices || []),
            Number(cust.dataUsedMb || 0),
            Number(cust.totalSpent || 0),
            ['active', 'pending', 'suspended', 'disconnected'].includes(String(cust.status)) ? String(cust.status) : 'active',
          ],
          legacyId
        );
      }

      for (const pcfg of saasData?.paymentConfigs || []) {
        const legacyId = String(pcfg.id);
        await tryInsert(
          'tenant_payment_configs',
          client,
          `INSERT INTO tenant_payment_configs (id, tenant_id, provider, enabled, environment, currency, encrypted_credentials, callback_secret_encrypted)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (tenant_id, provider) DO NOTHING`,
          [
            toDeterministicUuid(legacyId),
            toDeterministicUuid(String(pcfg.tenantId)),
            String(pcfg.provider || 'manual'),
            Boolean(pcfg.enabled),
            pcfg.environment === 'production' ? 'production' : 'sandbox',
            String(pcfg.currency || 'USD').slice(0, 3),
            String(pcfg.encryptedCredentials || ''),
            String(pcfg.encryptedCallbackSecret || ''),
          ],
          legacyId
        );
      }

      for (const tx of saasData?.transactions || []) {
        const legacyId = String(tx.id);
        await tryInsert(
          'payments',
          client,
          `INSERT INTO payments (id, legacy_id, tenant_id, customer_id, customer_name, package_id, package_name, provider, idempotency_key, provider_ref, phone_normalized, amount_kes, currency, status, mode, signature_verified)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'',$11,$12,$13,$14,$15)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            toDeterministicUuid(legacyId),
            legacyId,
            toDeterministicUuid(String(tx.tenantId)),
            tx.customerId ? toDeterministicUuid(String(tx.customerId)) : null,
            String(tx.customerName || 'Guest'),
            tx.packageId ? toDeterministicUuid(String(tx.packageId)) : null,
            String(tx.packageName || ''),
            tx.provider === 'mpesa_daraja' ? 'mpesa_daraja' : tx.provider === 'manual' ? 'cash' : 'bank',
            String(tx.idempotencyKey || legacyId),
            String(tx.reference || legacyId),
            Number(tx.amount || 0),
            String(tx.currency || 'USD').slice(0, 3),
            tx.status === 'completed' ? 'completed' : tx.status === 'failed' ? 'failed' : 'pending',
            tx.mode === 'live' ? 'live' : 'sandbox_unconfigured',
            Boolean(tx.signatureVerified),
          ],
          legacyId
        );
      }

      for (const acc of authData?.accounts || []) {
        const role = String(acc.role || 'customer');
        if (!['platform_owner', 'isp_admin', 'manager', 'technician', 'billing_staff', 'customer'].includes(role)) {
          counters.auth_accounts.skipped += 1;
          continue;
        }
        const legacyId = String(acc.id || acc.email);
        await tryInsert(
          'auth_accounts',
          client,
          `INSERT INTO auth_accounts (id, legacy_id, tenant_id, email, phone, full_name, role, account_number, password_salt, password_hash, email_verified, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (LOWER(email)) DO NOTHING`,
          [
            toDeterministicUuid(`auth_account:${legacyId}`),
            legacyId,
            role === 'platform_owner' || !acc.tenantId ? null : toDeterministicUuid(String(acc.tenantId)),
            String(acc.email).toLowerCase(),
            acc.phone ? String(acc.phone) : null,
            String(acc.fullName || 'User'),
            role,
            acc.accountNumber ? String(acc.accountNumber) : null,
            String(acc.passwordSalt || ''),
            String(acc.passwordHash || ''),
            Boolean(acc.emailVerified),
            Boolean(acc.isActive ?? true),
          ],
          legacyId
        );
      }

      for (const inv of saasData?.tenantInvoices || []) {
        const legacyId = String(inv.id || inv.invoiceNumber);
        const nowIso = new Date().toISOString();
        await tryInsert(
          'tenant_invoices',
          client,
          `INSERT INTO tenant_invoices (id, legacy_id, tenant_id, saas_plan_id, invoice_number, amount, currency, status, period_start, period_end, paid_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (invoice_number) DO NOTHING`,
          [
            toDeterministicUuid(`tenant_invoice:${legacyId}`),
            legacyId,
            toDeterministicUuid(String(inv.tenantId)),
            inv.saasPlanId ? toDeterministicUuid(String(inv.saasPlanId)) : null,
            String(inv.invoiceNumber || legacyId),
            Number(inv.amount || 0),
            String(inv.currency || 'USD').slice(0, 3),
            ['unpaid', 'paid', 'overdue', 'void'].includes(String(inv.status)) ? String(inv.status) : 'unpaid',
            inv.periodStart ? String(inv.periodStart) : nowIso,
            inv.periodEnd ? String(inv.periodEnd) : nowIso,
            inv.paidAt ? String(inv.paidAt) : null,
          ],
          legacyId
        );
      }

      for (const sess of saasData?.sessions || []) {
        const legacyId = String(sess.id);
        await tryInsert(
          'hotspot_sessions',
          client,
          `INSERT INTO hotspot_sessions (
             id, legacy_id, tenant_id, router_id, customer_id, customer_label, package_id, package_name,
             session_type, session_mode, hotspot_username, mac_address, device_identifier, ip_address,
             download_mbps, upload_mbps, data_used_mb, data_cap_mb, started_at, expires_at, status
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`session:${legacyId}`),
            legacyId,
            toDeterministicUuid(String(sess.tenantId)),
            sess.routerId ? toDeterministicUuid(String(sess.routerId)) : null,
            sess.customerId ? toDeterministicUuid(String(sess.customerId)) : null,
            String(sess.customerLabel || sess.customerName || 'Guest'),
            sess.packageId ? toDeterministicUuid(String(sess.packageId)) : null,
            String(sess.packageName || ''),
            sess.sessionType === 'trial' ? 'trial' : 'paid',
            sess.sessionMode === 'physical' ? 'physical' : 'simulated',
            String(sess.hotspotUsername || `HSU-${legacyId.slice(0, 8)}`),
            String(sess.macAddress || '02:00:00:00:00:FE'),
            String(sess.deviceIdentifier || legacyId),
            sess.ipAddress ? String(sess.ipAddress) : null,
            Number(sess.downloadMbps || 5),
            Number(sess.uploadMbps || 2),
            Number(sess.dataUsedMb || 0),
            Number(sess.dataCapMb || 0),
            sess.startedAt ? String(sess.startedAt) : new Date().toISOString(),
            sess.expiresAt ? String(sess.expiresAt) : new Date(Date.now() + 3600_000).toISOString(),
            ['pending_router', 'active', 'disconnected_retained', 'expired', 'terminated'].includes(String(sess.status))
              ? String(sess.status)
              : 'expired',
          ],
          legacyId
        );
      }

      for (const ticket of saasData?.tickets || []) {
        const legacyId = String(ticket.id || ticket.ticketNumber);
        await tryInsert(
          'support_tickets',
          client,
          `INSERT INTO support_tickets (id, legacy_id, tenant_id, tenant_name, ticket_number, subject, description, priority, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`ticket:${legacyId}`),
            legacyId,
            ticket.tenantId ? toDeterministicUuid(String(ticket.tenantId)) : null,
            String(ticket.tenantName || ''),
            String(ticket.ticketNumber || legacyId).toUpperCase(),
            String(ticket.subject || 'Support Request'),
            String(ticket.description || ticket.message || ''),
            ['low', 'normal', 'high', 'urgent'].includes(String(ticket.priority)) ? String(ticket.priority) : 'normal',
            ['open', 'in_progress', 'resolved', 'closed'].includes(String(ticket.status)) ? String(ticket.status) : 'open',
          ],
          legacyId
        );
      }

      for (const trial of runtimeData?.trialHistory || []) {
        const legacyId = String(trial.id || `${trial.macAddress}-${trial.trialStartedAt}`);
        await tryInsert(
          'trial_history',
          client,
          `INSERT INTO trial_history (
             id, legacy_id, router_id, device_mac, device_identifier, verified_phone,
             mac_randomized_flag, trial_started_at, trial_expires_at, trial_status, reidentify_hash
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`trial:${legacyId}`),
            legacyId,
            trial.routerId ? toDeterministicUuid(String(trial.routerId)) : null,
            String(trial.macAddress || trial.deviceMac || '02:00:00:00:00:FA'),
            String(trial.deviceIdentifier || legacyId),
            trial.verifiedPhone ? String(trial.verifiedPhone) : null,
            Boolean(trial.macRandomizedFlag),
            trial.trialStartedAt ? String(trial.trialStartedAt) : new Date().toISOString(),
            trial.trialExpiresAt ? String(trial.trialExpiresAt) : new Date().toISOString(),
            ['active', 'expired', 'terminated', 'blocked'].includes(String(trial.trialStatus))
              ? String(trial.trialStatus)
              : 'expired',
            String(trial.reidentifyHash || legacyId),
          ],
          legacyId
        );
      }

      for (const notif of runtimeData?.notifications || []) {
        const legacyId = String(notif.id);
        await tryInsert(
          'notifications',
          client,
          `INSERT INTO notifications (id, legacy_id, channel, recipient, subject, message, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(legacyId),
            legacyId,
            ['sms', 'email', 'admin_alert'].includes(String(notif.channel)) ? String(notif.channel) : 'admin_alert',
            String(notif.recipient || 'system'),
            String(notif.subject || ''),
            String(notif.message || ''),
            ['sent', 'queued_preview', 'failed'].includes(String(notif.status)) ? String(notif.status) : 'queued_preview',
          ],
          legacyId
        );
      }

      const defaultTenantUuid = toDeterministicUuid(process.env.DEFAULT_TENANT_ID || 'tnt-demo-sandbox');

      for (const dev of runtimeData?.networkDevices || []) {
        const legacyId = String(dev.id || dev.macAddress);
        await tryInsert(
          'network_devices',
          client,
          `INSERT INTO network_devices (id, legacy_id, tenant_id, name, mac_address, ip_address, interface_name, device_mode, clients_directly_visible, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`dev:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            String(dev.name || 'Network Device'),
            dev.macAddress ? String(dev.macAddress) : null,
            dev.ipAddress ? String(dev.ipAddress) : null,
            String(dev.interfaceName || ''),
            ['nat_router', 'bridge_ap', 'switch', 'direct_client'].includes(String(dev.deviceMode)) ? String(dev.deviceMode) : 'direct_client',
            Boolean(dev.clientsDirectlyVisible),
            String(dev.notes || ''),
          ],
          legacyId
        );
      }

      for (const bp of runtimeData?.bandwidthProfiles || []) {
        const legacyId = String(bp.id || bp.name);
        await tryInsert(
          'bandwidth_profiles',
          client,
          `INSERT INTO bandwidth_profiles (id, legacy_id, tenant_id, name, mikrotik_profile_name, download_mbps, upload_mbps, shared_users, keepalive_timeout_sec)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`bp:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            String(bp.name || legacyId),
            String(bp.mikrotikProfileName || legacyId),
            Number(bp.downloadMbps || 5),
            Number(bp.uploadMbps || 2),
            Number(bp.sharedUsers || 1),
            Number(bp.keepaliveTimeoutSec || 120),
          ],
          legacyId
        );
      }

      for (const sub of runtimeData?.subscriptions || []) {
        const legacyId = String(sub.id);
        await tryInsert(
          'subscriptions',
          client,
          `INSERT INTO subscriptions (id, legacy_id, tenant_id, package_name, device_mac, device_identifier, hotspot_username, phone, starts_at, expires_at, renewal_policy, retain_on_disconnect, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`sub:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            String(sub.packageName || ''),
            sub.deviceMac ? String(sub.deviceMac) : null,
            sub.deviceIdentifier ? String(sub.deviceIdentifier) : null,
            sub.hotspotUsername ? String(sub.hotspotUsername) : null,
            sub.phone ? String(sub.phone) : null,
            sub.startsAt ? String(sub.startsAt) : new Date().toISOString(),
            sub.expiresAt ? String(sub.expiresAt) : new Date().toISOString(),
            sub.renewalPolicy === 'replace_reset' ? 'replace_reset' : 'extend_remaining',
            Boolean(sub.retainOnDisconnect ?? true),
            ['pending_activation', 'active', 'expired', 'suspended', 'cancelled'].includes(String(sub.status)) ? String(sub.status) : 'active',
          ],
          legacyId
        );
      }

      for (const inv of runtimeData?.invoices || []) {
        const legacyId = String(inv.id || inv.invoiceNumber);
        await tryInsert(
          'invoices',
          client,
          `INSERT INTO invoices (id, legacy_id, tenant_id, invoice_number, package_name, amount_kes, currency, status, paid_at)
           VALUES ($1,$2,$3,$4,$5,$6,'KES',$7,$8)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`inv:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            String(inv.invoiceNumber || legacyId),
            String(inv.packageName || ''),
            Number(inv.amountKes || 0),
            ['unpaid', 'paid', 'void', 'refunded'].includes(String(inv.status)) ? String(inv.status) : 'unpaid',
            inv.paidAt ? String(inv.paidAt) : null,
          ],
          legacyId
        );
      }

      for (const rp of runtimeData?.payments || []) {
        const legacyId = String(rp.id);
        await tryInsert(
          'payments',
          client,
          `INSERT INTO payments (id, legacy_id, tenant_id, package_name, provider, method, idempotency_key, checkout_request_id, mpesa_receipt, mpesa_receipt_number, phone_normalized, device_mac, device_identifier, amount_kes, currency, status, mode, failure_reason)
           VALUES ($1,$2,$3,$4,'mpesa_daraja','mpesa',$5,$6,$7,$8,$9,$10,$11,$12,'KES',$13,$14,$15)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [
            toDeterministicUuid(`rpay:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            String(rp.packageName || ''),
            String(rp.idempotencyKey || `rpay:${legacyId}`),
            rp.checkoutRequestId ? String(rp.checkoutRequestId) : null,
            String(rp.mpesaReceiptNumber || ''),
            rp.mpesaReceiptNumber ? String(rp.mpesaReceiptNumber) : null,
            String(rp.phoneNormalized || ''),
            rp.deviceMac ? String(rp.deviceMac) : null,
            rp.deviceIdentifier ? String(rp.deviceIdentifier) : null,
            Number(rp.amountKes || 0),
            ['pending', 'completed', 'failed', 'duplicate_ignored'].includes(String(rp.status)) ? String(rp.status) : 'pending',
            rp.mode === 'live' ? 'live' : 'sandbox_unconfigured',
            rp.failureReason ? String(rp.failureReason) : null,
          ],
          legacyId
        );
      }

      for (const cb of runtimeData?.paymentCallbacks || []) {
        const legacyId = String(cb.id);
        await tryInsert(
          'payment_callbacks',
          client,
          `INSERT INTO payment_callbacks (id, legacy_id, tenant_id, checkout_request_id, mpesa_receipt_number, result_code, result_desc, signature_valid, is_duplicate, raw_payload)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'{}'::jsonb)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`pcb:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            String(cb.checkoutRequestId || ''),
            cb.mpesaReceiptNumber ? String(cb.mpesaReceiptNumber) : null,
            Number(cb.resultCode || 0),
            String(cb.resultDesc || ''),
            Boolean(cb.signatureValid),
            Boolean(cb.isDuplicate),
          ],
          legacyId
        );
      }

      if (runtimeData?.hotspotConfigSnapshot) {
        const hc = runtimeData.hotspotConfigSnapshot;
        await tryInsert(
          'hotspot_configs',
          client,
          `INSERT INTO hotspot_configs (tenant_id, enabled, trial_duration_minutes, trial_download_mbps, trial_upload_mbps, cooldown_hours, require_phone_verification, max_concurrent_trials, renewal_policy, retain_validity_on_disconnect, mac_randomization_policy, business_name, welcome_headline, welcome_subtext)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           ON CONFLICT (tenant_id) DO NOTHING`,
          [
            defaultTenantUuid,
            Boolean(hc.enabled ?? true),
            Number(hc.trialDurationMinutes || 15),
            Number(hc.trialDownloadMbps || 5),
            Number(hc.trialUploadMbps || 2),
            Number(hc.cooldownHours ?? 24),
            Boolean(hc.requirePhoneVerification),
            Number(hc.maxConcurrentTrials || 50),
            hc.renewalPolicy === 'replace_reset' ? 'replace_reset' : 'extend_remaining',
            Boolean(hc.retainValidityOnDisconnect ?? true),
            hc.macRandomizationPolicy === 'require_phone_if_random' ? 'require_phone_if_random' : 'flag_only',
            String(hc.businessName || 'fleitexLink Wi-Fi'),
            String(hc.welcomeHeadline || 'Welcome! Enjoy 15 minutes of free internet.'),
            String(hc.welcomeSubtext || 'One complimentary trial per device.'),
          ],
          'hotspot_config'
        );
      }

      for (const pc of runtimeData?.pendingCheckoutsSnapshot || []) {
        const legacyId = String(pc.checkoutRequestId || pc.id);
        await tryInsert(
          'pending_checkouts',
          client,
          `INSERT INTO pending_checkouts (id, legacy_id, tenant_id, checkout_request_id, merchant_request_id, package_name, amount_kes, phone_normalized, mac_address, device_identifier, mode, status, mpesa_receipt, failure_reason)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           ON CONFLICT (checkout_request_id) DO NOTHING`,
          [
            toDeterministicUuid(`chk:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            String(pc.checkoutRequestId || legacyId),
            String(pc.merchantRequestId || ''),
            String(pc.packageName || ''),
            Number(pc.amountKes || 0),
            String(pc.phone || ''),
            String(pc.macAddress || ''),
            String(pc.deviceId || ''),
            pc.mode === 'live' ? 'live' : 'sandbox_unconfigured',
            ['pending', 'completed', 'failed'].includes(String(pc.status)) ? String(pc.status) : 'pending',
            pc.mpesaReceiptNumber ? String(pc.mpesaReceiptNumber) : null,
            pc.status === 'failed' ? String(pc.message || '') : null,
          ],
          legacyId
        );
      }

      for (const aq of runtimeData?.activationQueue || []) {
        const legacyId = String(aq.id);
        await tryInsert(
          'activation_queue',
          client,
          `INSERT INTO activation_queue (id, legacy_id, tenant_id, operation, device_mac, hotspot_username, command, status, attempts, max_attempts, next_retry_at, last_error)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`aq:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            ['activate_paid', 'renew_paid', 'start_trial', 'disconnect_session', 'apply_queue'].includes(String(aq.operation)) ? String(aq.operation) : 'activate_paid',
            String(aq.deviceMac || ''),
            aq.hotspotUsername ? String(aq.hotspotUsername) : null,
            String(aq.command || ''),
            ['queued', 'retrying', 'succeeded', 'failed_permanent'].includes(String(aq.status)) ? String(aq.status) : 'queued',
            Number(aq.attempts || 0),
            Number(aq.maxAttempts || 5),
            new Date(Number(aq.nextRetryAt || Date.now())).toISOString(),
            aq.lastError ? String(aq.lastError) : null,
          ],
          legacyId
        );
      }

      for (const bkp of runtimeData?.routerBackups || []) {
        const legacyId = String(bkp.id);
        await tryInsert(
          'router_backups',
          client,
          `INSERT INTO router_backups (id, legacy_id, tenant_id, label, snapshot_summary, export_rsc, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`bkp:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            String(bkp.label || 'Backup'),
            String(bkp.snapshotSummary || ''),
            String(bkp.exportRsc || ''),
            String(bkp.createdBy || 'admin'),
          ],
          legacyId
        );
      }

      for (const pl of runtimeData?.routerConfigPlans || []) {
        const legacyId = String(pl.id);
        await tryInsert(
          'router_config_plans',
          client,
          `INSERT INTO router_config_plans (id, legacy_id, tenant_id, title, status, commands, diff_summary, proposed_by, approved_by)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`plan:${legacyId}`),
            legacyId,
            defaultTenantUuid,
            String(pl.title || 'Router Plan'),
            ['proposed', 'approved', 'applied', 'rolled_back', 'rejected'].includes(String(pl.status)) ? String(pl.status) : 'proposed',
            JSON.stringify(pl.commands || []),
            String(pl.diffSummary || ''),
            String(pl.proposedBy || 'admin'),
            pl.approvedBy ? String(pl.approvedBy) : null,
          ],
          legacyId
        );
      }

      for (const aud of runtimeData?.auditLogs || []) {
        const legacyId = String(aud.id);
        await tryInsert(
          'audit_logs',
          client,
          `INSERT INTO audit_logs (id, tenant_id, actor_email, actor_role, action, target_type, target_id, summary, metadata)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`aud:${legacyId}`),
            defaultTenantUuid,
            String(aud.actorEmail || 'system'),
            String(aud.actorRole || 'system'),
            String(aud.action || 'legacy.event'),
            String(aud.targetType || 'system'),
            aud.targetId ? String(aud.targetId) : null,
            String(aud.action || 'Legacy audit record'),
            JSON.stringify(aud.metadata || {}),
          ],
          legacyId
        );
      }

      for (const nev of runtimeData?.networkEvents || []) {
        const legacyId = String(nev.id);
        await tryInsert(
          'network_events',
          client,
          `INSERT INTO network_events (id, tenant_id, severity, event_type, summary, details)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb)
           ON CONFLICT (id) DO NOTHING`,
          [
            toDeterministicUuid(`nev:${legacyId}`),
            defaultTenantUuid,
            ['info', 'warning', 'error', 'critical'].includes(String(nev.severity)) ? String(nev.severity) : 'info',
            String(nev.eventType || 'legacy.event'),
            String(nev.summary || ''),
            JSON.stringify(nev.details || {}),
          ],
          legacyId
        );
      }

      // Post-import verification counts inside same transaction
      for (const table of Object.keys(counters)) {
        const res = await client.query(`SELECT COUNT(*)::int AS c FROM ${table}`);
        counters[table].pgCountAfter = Number(res.rows[0]?.c || 0);
      }

      if (DRY_RUN) {
        throw new Error('__DRY_RUN_ROLLBACK__');
      }
    });
  } catch (err) {
    if (err instanceof Error && err.message === '__DRY_RUN_ROLLBACK__') {
      console.log('[DRY RUN] Successfully validated and rolled back transaction.');
    } else {
      throw err;
    }
  }

  const unreconciled = Object.entries(counters)
    .filter(([, c]) => c.source > c.imported + c.skipped || c.failed > 0)
    .map(([table, c]) => ({ table, source: c.source, imported: c.imported, skipped: c.skipped, failed: c.failed }));

  console.log('=== Data Migration & Reconciliation Report ===');
  console.log(
    JSON.stringify(
      {
        dryRun: DRY_RUN,
        tablesCovered: Object.keys(counters).length,
        counters,
        unreconciledCount: unreconciled.length,
        unreconciled,
        errorsCount: errors.length,
        errors: errors.slice(0, 20),
        notes: 'Original JSON files preserved intact on disk. Re-run anytime; upserts use ON CONFLICT DO NOTHING.',
      },
      null,
      2
    )
  );
  await closePostgresPool();
}

main().catch((err) => {
  console.error('Migration failed and transaction rolled back:', err instanceof Error ? err.message : err);
  process.exit(1);
});
