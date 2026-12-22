-- fleitexLink Universal Multi-Tenant ISP Billing & MikroTik Management SaaS
-- Migration 006: Phase 2B Complete Legacy Parity (Hotspot, Checkouts, Queues, Plans,
--   Billing, Invoices, Subscriptions, Tickets, Staff, Notifications & Importer Legacy IDs)
-- Non-destructive: strictly additive schema hardening (no table removal or data clearing).

BEGIN;

-- 1. Parity columns for existing business tables
ALTER TABLE customers ADD COLUMN IF NOT EXISTS location TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS estate TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS installation_date TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS package_name TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS monthly_amount_kes NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS router_mac TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS ip_address TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS connection_method TEXT NOT NULL DEFAULT 'Hotspot';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS switch_port TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS balance_kes NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS download_mbps NUMERIC(8,2) NOT NULL DEFAULT 10;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS upload_mbps NUMERIC(8,2) NOT NULL DEFAULT 5;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS auth_uid TEXT NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS owner_id TEXT NOT NULL DEFAULT '';

ALTER TABLE packages ADD COLUMN IF NOT EXISTS duration_days NUMERIC(8,2) NOT NULL DEFAULT 30;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS data_allowance_gb NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS mikrotik_profile_name TEXT;

ALTER TABLE payments ADD COLUMN IF NOT EXISTS account_number TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS mpesa_receipt TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'mpesa';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS reference TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS auth_uid TEXT NOT NULL DEFAULT '';

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS customer_name TEXT NOT NULL DEFAULT '';
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS package_name TEXT NOT NULL DEFAULT '';
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS amount_kes NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS auto_renew BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS device_mac TEXT;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS device_identifier TEXT;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS renewal_policy TEXT NOT NULL DEFAULT 'extend_remaining';
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS retain_on_disconnect BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS phone TEXT;

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS package_name TEXT NOT NULL DEFAULT '';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE pending_checkouts ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE pending_checkouts ADD COLUMN IF NOT EXISTS package_name TEXT NOT NULL DEFAULT '';
ALTER TABLE pending_checkouts ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'sandbox_unconfigured';

ALTER TABLE activation_queue ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE activation_queue ADD COLUMN IF NOT EXISTS hotspot_username TEXT;
ALTER TABLE activation_queue ADD COLUMN IF NOT EXISTS command TEXT NOT NULL DEFAULT '';

ALTER TABLE network_devices ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE bandwidth_profiles ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE payment_callbacks ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE router_backups ADD COLUMN IF NOT EXISTS snapshot_summary TEXT NOT NULL DEFAULT '';

ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS customer_name TEXT NOT NULL DEFAULT '';
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS auth_uid TEXT NOT NULL DEFAULT '';
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'general';
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS reply TEXT NOT NULL DEFAULT '';

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS auth_uid TEXT NOT NULL DEFAULT '';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS read_flag BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Simple queue rules persistence (replaces in-memory queueState Map in mikrotikService)
CREATE TABLE IF NOT EXISTS simple_queues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  router_id UUID REFERENCES routers(id) ON DELETE SET NULL,
  customer_key TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  target_ip TEXT NOT NULL,
  rate_limit TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'disabled')),
  command_preview TEXT NOT NULL DEFAULT '',
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, customer_key)
);

-- 3. Tenant staff directory persistence (replaces Firestore 'staff' collection)
CREATE TABLE IF NOT EXISTS staff_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_id TEXT,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL,
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Legacy ID partial unique indexes for idempotent imports
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_legacy_id ON subscriptions (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_pending_checkouts_legacy_id ON pending_checkouts (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_activation_queue_legacy_id ON activation_queue (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_network_devices_legacy_id ON network_devices (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bandwidth_profiles_legacy_id ON bandwidth_profiles (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_callbacks_legacy_id ON payment_callbacks (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_router_backups_legacy_id ON router_backups (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_router_config_plans_legacy_id ON router_config_plans (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_router_deployment_logs_legacy_id ON router_deployment_logs (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_members_legacy_id ON staff_members (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_support_tickets_legacy_id ON support_tickets (legacy_id) WHERE legacy_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_simple_queues_tenant ON simple_queues (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_staff_members_tenant ON staff_members (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pending_checkouts_tenant_created ON pending_checkouts (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_callbacks_tenant_received ON payment_callbacks (tenant_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_created ON invoices (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_created ON subscriptions (tenant_id, created_at DESC);

-- 5. Strict FORCE RLS + explicit SELECT/INSERT/UPDATE/DELETE policies on new tenant tables
DO $$
DECLARE
  tbl TEXT;
  new_tables TEXT[] := ARRAY['simple_queues', 'staff_members'];
BEGIN
  FOREACH tbl IN ARRAY new_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_select_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_insert_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_update_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_delete_%s ON %I', tbl, tbl);
    EXECUTE format('CREATE POLICY tenant_rls_select_%s ON %I FOR SELECT USING (app_rls_tenant_match(tenant_id))', tbl, tbl);
    EXECUTE format('CREATE POLICY tenant_rls_insert_%s ON %I FOR INSERT WITH CHECK (app_rls_tenant_match(tenant_id))', tbl, tbl);
    EXECUTE format('CREATE POLICY tenant_rls_update_%s ON %I FOR UPDATE USING (app_rls_tenant_match(tenant_id)) WITH CHECK (app_rls_tenant_match(tenant_id))', tbl, tbl);
    EXECUTE format('CREATE POLICY tenant_rls_delete_%s ON %I FOR DELETE USING (app_rls_tenant_match(tenant_id))', tbl, tbl);
  END LOOP;
END;
$$;

GRANT SELECT, INSERT, UPDATE, DELETE ON simple_queues, staff_members TO fleitexlink_app;

COMMIT;
