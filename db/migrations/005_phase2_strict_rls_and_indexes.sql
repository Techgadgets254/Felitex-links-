-- fleitexLink Universal Multi-Tenant ISP Billing & MikroTik Management SaaS
-- Migration 005: Hardened Strict RLS (explicit SELECT/INSERT/UPDATE/DELETE),
--   Auth Session/Token RLS, Privileged-Field Triggers, Router Telemetry,
--   Global Settings, Tenant-Scoped Unique Constraints & Pagination Indexes.
-- Non-destructive: strictly additive schema hardening (no table removal or data clearing).

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Safe fail-closed UUID parsing helper (never raises 22P02 on malformed setting values)
CREATE OR REPLACE FUNCTION app_current_tenant_uuid()
RETURNS UUID
LANGUAGE SQL
STABLE
AS $$
  SELECT CASE
    WHEN current_setting('app.current_tenant_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN current_setting('app.current_tenant_id', true)::uuid
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION app_is_platform_owner()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
AS $$
  SELECT current_setting('app.is_platform_owner', true) = 'true';
$$;

CREATE OR REPLACE FUNCTION app_rls_tenant_match(row_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
AS $$
  SELECT
    app_is_platform_owner()
    OR (
      row_tenant_id IS NOT NULL
      AND app_current_tenant_uuid() IS NOT NULL
      AND row_tenant_id = app_current_tenant_uuid()
    );
$$;

-- 2. Additional schema refinements for complete business persistence
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS summary TEXT;
ALTER TABLE router_deployment_logs ADD COLUMN IF NOT EXISTS commands_preview JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS dhcp_pool TEXT;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS hotspot_interface TEXT;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS auth_mode TEXT NOT NULL DEFAULT 'native_hotspot' CHECK (auth_mode IN ('native_hotspot', 'radius', 'hybrid'));
ALTER TABLE routers ADD COLUMN IF NOT EXISTS nat_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS cpu_percent NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS memory_percent NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS uptime TEXT NOT NULL DEFAULT '—';
ALTER TABLE routers ADD COLUMN IF NOT EXISTS active_sessions_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS onboarding_step INTEGER NOT NULL DEFAULT 1;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS duration_label TEXT;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS data_cap_mb NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS devices JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS active_package_id UUID REFERENCES packages(id) ON DELETE SET NULL;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS data_used_mb NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS total_spent NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS currency CHAR(3) NOT NULL DEFAULT 'KES';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS customer_name TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS package_name TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS signature_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refund_reason TEXT;
ALTER TABLE hotspot_sessions ADD COLUMN IF NOT EXISTS customer_id UUID REFERENCES customers(id) ON DELETE SET NULL;
ALTER TABLE hotspot_sessions ADD COLUMN IF NOT EXISTS customer_label TEXT;
ALTER TABLE hotspot_sessions ADD COLUMN IF NOT EXISTS package_name TEXT;
ALTER TABLE hotspot_sessions ADD COLUMN IF NOT EXISTS session_mode TEXT NOT NULL DEFAULT 'simulated' CHECK (session_mode IN ('simulated', 'physical'));
ALTER TABLE hotspot_sessions ADD COLUMN IF NOT EXISTS data_used_mb NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE hotspot_sessions ADD COLUMN IF NOT EXISTS data_cap_mb NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS tenant_name TEXT;
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE hotspot_sessions ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE trial_history ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE tenant_invoices ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE router_backups ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE router_config_plans ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE router_deployment_logs ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE auth_accounts ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE saas_plans ADD COLUMN IF NOT EXISTS legacy_id TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS legacy_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_legacy_id ON tenants (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_routers_legacy_id ON routers (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_locations_legacy_id ON locations (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_packages_legacy_id ON packages (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_legacy_id ON customers (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_legacy_id ON payments (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_hotspot_sessions_legacy_id ON hotspot_sessions (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_trial_history_legacy_id ON trial_history (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_legacy_id ON invoices (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_invoices_legacy_id ON tenant_invoices (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_accounts_legacy_id ON auth_accounts (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_saas_plans_legacy_id ON saas_plans (legacy_id) WHERE legacy_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_legacy_id ON notifications (legacy_id) WHERE legacy_id IS NOT NULL;

-- 3. Add router_telemetry table for time-series monitoring & global_settings for platform owner
CREATE TABLE IF NOT EXISTS router_telemetry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  router_id UUID NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
  cpu_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  memory_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
  active_sessions INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  rx_bps BIGINT NOT NULL DEFAULT 0,
  tx_bps BIGINT NOT NULL DEFAULT 0,
  health_status TEXT NOT NULL DEFAULT 'online' CHECK (health_status IN ('online', 'degraded', 'offline', 'simulated_online', 'unverified')),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_router_telemetry_lookup ON router_telemetry (tenant_id, router_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS global_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Convert global unique constraints on tenant-scoped identifiers to tenant-scoped unique indexes
--    (so ISP Alpha and ISP Beta can independently use the same package code, account number, etc.)
ALTER TABLE packages DROP CONSTRAINT IF EXISTS packages_code_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_packages_tenant_code ON packages (tenant_id, LOWER(code)) WHERE tenant_id IS NOT NULL;

ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_account_number_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_tenant_account_number ON customers (tenant_id, UPPER(account_number)) WHERE tenant_id IS NOT NULL;

ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_invoice_number_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_tenant_invoice_number ON invoices (tenant_id, UPPER(invoice_number)) WHERE tenant_id IS NOT NULL;

ALTER TABLE support_tickets DROP CONSTRAINT IF EXISTS support_tickets_ticket_number_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_support_tickets_tenant_number ON support_tickets (tenant_id, UPPER(ticket_number)) WHERE tenant_id IS NOT NULL;

ALTER TABLE subscriptions DROP CONSTRAINT IF EXISTS subscriptions_hotspot_username_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_tenant_hotspot_user ON subscriptions (tenant_id, hotspot_username) WHERE tenant_id IS NOT NULL AND hotspot_username IS NOT NULL;

ALTER TABLE bandwidth_profiles DROP CONSTRAINT IF EXISTS bandwidth_profiles_name_key;
ALTER TABLE bandwidth_profiles DROP CONSTRAINT IF EXISTS bandwidth_profiles_mikrotik_profile_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bp_tenant_name ON bandwidth_profiles (tenant_id, LOWER(name)) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bp_tenant_mikrotik_name ON bandwidth_profiles (tenant_id, LOWER(mikrotik_profile_name)) WHERE tenant_id IS NOT NULL;

-- Tenant-scoped payment reference uniqueness
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_tenant_provider_ref
  ON payments (tenant_id, provider_ref)
  WHERE tenant_id IS NOT NULL AND provider_ref IS NOT NULL;

-- 5. Composite pagination & query performance indexes
CREATE INDEX IF NOT EXISTS idx_customers_tenant_created ON customers (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_customers_tenant_status ON customers (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_packages_tenant_available ON packages (tenant_id, available, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_tenant_created ON payments (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_tenant_status_created ON payments (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_tenant_started ON hotspot_sessions (tenant_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_tenant_status_expires ON hotspot_sessions (tenant_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_routers_tenant_location ON routers (tenant_id, location_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created ON audit_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_events_tenant_created ON network_events (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_tenant_status ON support_tickets (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activation_queue_tenant_status ON activation_queue (tenant_id, status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_router_deployment_logs_tenant_created ON router_deployment_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_router_backups_tenant_router ON router_backups (tenant_id, router_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trials_tenant_started ON trial_history (tenant_id, trial_started_at DESC);

-- 6. Prevent non-platform_owner from mutating privileged columns on tenants / auth_accounts
CREATE OR REPLACE FUNCTION guard_tenant_privileged_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT app_is_platform_owner() THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Cannot change tenant id.' USING ERRCODE = '42501';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.saas_plan_id IS DISTINCT FROM OLD.saas_plan_id
       OR NEW.environment_mode IS DISTINCT FROM OLD.environment_mode
       OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
       OR NEW.subscription_expires_at IS DISTINCT FROM OLD.subscription_expires_at THEN
      RAISE EXCEPTION 'Only platform_owner may change tenant subscription, plan, mode, or status.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_tenant_privileged_fields ON tenants;
CREATE TRIGGER trg_guard_tenant_privileged_fields
  BEFORE UPDATE ON tenants
  FOR EACH ROW
  EXECUTE FUNCTION guard_tenant_privileged_fields();

CREATE OR REPLACE FUNCTION guard_auth_account_privileged_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT app_is_platform_owner() THEN
    IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
      RAISE EXCEPTION 'Cannot reassign account to another tenant.' USING ERRCODE = '42501';
    END IF;
    IF NEW.role = 'platform_owner' AND OLD.role <> 'platform_owner' THEN
      RAISE EXCEPTION 'Cannot escalate account role to platform_owner.' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_auth_account_privileged_fields ON auth_accounts;
CREATE TRIGGER trg_guard_auth_account_privileged_fields
  BEFORE UPDATE ON auth_accounts
  FOR EACH ROW
  EXECUTE FUNCTION guard_auth_account_privileged_fields();

-- 7. Explicit SELECT, INSERT, UPDATE, DELETE RLS policies on EVERY tenant-owned table
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'customers',
    'routers',
    'packages',
    'payments',
    'subscriptions',
    'invoices',
    'hotspot_sessions',
    'trial_history',
    'support_tickets',
    'locations',
    'tenant_payment_configs',
    'radius_configs',
    'radius_accounting',
    'tenant_portal_configs',
    'router_deployment_logs',
    'tenant_invoices',
    'audit_logs',
    'network_events',
    'activation_queue',
    'router_backups',
    'router_config_plans',
    'network_devices',
    'bandwidth_profiles',
    'payment_callbacks',
    'hotspot_configs',
    'pending_checkouts',
    'notifications',
    'auth_accounts',
    'auth_sessions',
    'router_telemetry'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_select_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_write_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_insert_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_update_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_delete_%s ON %I', tbl, tbl);

    EXECUTE format(
      'CREATE POLICY tenant_rls_select_%s ON %I FOR SELECT USING (app_rls_tenant_match(tenant_id))',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY tenant_rls_insert_%s ON %I FOR INSERT WITH CHECK (app_rls_tenant_match(tenant_id))',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY tenant_rls_update_%s ON %I FOR UPDATE USING (app_rls_tenant_match(tenant_id)) WITH CHECK (app_rls_tenant_match(tenant_id))',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY tenant_rls_delete_%s ON %I FOR DELETE USING (app_rls_tenant_match(tenant_id))',
      tbl, tbl
    );
  END LOOP;
END;
$$;

-- One-time auth token tables: strictly platform/system context only (never directly readable by tenants)
ALTER TABLE email_verification_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE email_verification_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_only_email_verify ON email_verification_tokens;
CREATE POLICY platform_only_email_verify ON email_verification_tokens
  FOR ALL
  USING (app_is_platform_owner())
  WITH CHECK (app_is_platform_owner());

ALTER TABLE password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE password_reset_tokens FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS platform_only_password_reset ON password_reset_tokens;
CREATE POLICY platform_only_password_reset ON password_reset_tokens
  FOR ALL
  USING (app_is_platform_owner())
  WITH CHECK (app_is_platform_owner());

-- Tenants table: explicit per-command policies (tenants can only SELECT/UPDATE own row; INSERT/DELETE platform_owner only)
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_self_isolation ON tenants;
DROP POLICY IF EXISTS tenants_select_policy ON tenants;
DROP POLICY IF EXISTS tenants_insert_policy ON tenants;
DROP POLICY IF EXISTS tenants_update_policy ON tenants;
DROP POLICY IF EXISTS tenants_delete_policy ON tenants;

CREATE POLICY tenants_select_policy ON tenants
  FOR SELECT
  USING (app_is_platform_owner() OR (app_current_tenant_uuid() IS NOT NULL AND id = app_current_tenant_uuid()));
CREATE POLICY tenants_insert_policy ON tenants
  FOR INSERT
  WITH CHECK (app_is_platform_owner());
CREATE POLICY tenants_update_policy ON tenants
  FOR UPDATE
  USING (app_is_platform_owner() OR (app_current_tenant_uuid() IS NOT NULL AND id = app_current_tenant_uuid()))
  WITH CHECK (app_is_platform_owner() OR (app_current_tenant_uuid() IS NOT NULL AND id = app_current_tenant_uuid()));
CREATE POLICY tenants_delete_policy ON tenants
  FOR DELETE
  USING (app_is_platform_owner());

-- SaaS plans: globally readable active plans; writes strictly platform_owner only
ALTER TABLE saas_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE saas_plans FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS saas_plans_select_policy ON saas_plans;
DROP POLICY IF EXISTS saas_plans_write_policy ON saas_plans;
CREATE POLICY saas_plans_select_policy ON saas_plans
  FOR SELECT
  USING (is_active = TRUE OR app_is_platform_owner());
CREATE POLICY saas_plans_write_policy ON saas_plans
  FOR ALL
  USING (app_is_platform_owner())
  WITH CHECK (app_is_platform_owner());

-- Global platform settings: strictly platform_owner only
ALTER TABLE global_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE global_settings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS global_settings_owner_only ON global_settings;
CREATE POLICY global_settings_owner_only ON global_settings
  FOR ALL
  USING (app_is_platform_owner())
  WITH CHECK (app_is_platform_owner());

-- 8. Ensure restricted fleitexlink_app role has NOBYPASSRLS and proper grants
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleitexlink_app') THEN
    CREATE ROLE fleitexlink_app NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOLOGIN;
  ELSE
    ALTER ROLE fleitexlink_app NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END;
$$;

GRANT USAGE ON SCHEMA public TO fleitexlink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fleitexlink_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fleitexlink_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fleitexlink_app;

COMMIT;
