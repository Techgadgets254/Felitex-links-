-- fleitexLink Universal Multi-Tenant ISP Billing & MikroTik Management SaaS
-- Migration 004: Complete RLS Coverage, Persistent Auth/Sessions, Unification Tables & Restricted App Role
-- Non-destructive migration: preserves all existing rows and tables from migrations 001–003.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Track applied migrations idempotently
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Persistent multi-tenant authentication accounts (replaces in-memory credentials)
CREATE TABLE IF NOT EXISTS auth_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE, -- NULL only for platform_owner
  firebase_uid TEXT UNIQUE,
  email TEXT NOT NULL,
  phone TEXT,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN (
    'platform_owner',
    'isp_admin',
    'manager',
    'technician',
    'billing_staff',
    'customer'
  )),
  account_number TEXT,
  password_salt TEXT,
  password_hash TEXT,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_accounts_email_lower ON auth_accounts (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_auth_accounts_tenant_role ON auth_accounts (tenant_id, role);
CREATE UNIQUE INDEX IF NOT EXISTS idx_auth_accounts_tenant_acct_num
  ON auth_accounts (tenant_id, UPPER(account_number))
  WHERE account_number IS NOT NULL;

-- Ensure duplicate business names cannot register independently
CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_business_name_lower ON tenants (LOWER(business_name));

-- 3. Persistent server-side sessions (stores SHA-256 hash of bearer token, never plaintext)
CREATE TABLE IF NOT EXISTS auth_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,
  account_id UUID NOT NULL REFERENCES auth_accounts(id) ON DELETE CASCADE,
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  user_agent TEXT,
  ip_address INET,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_account ON auth_sessions (account_id);
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions (expires_at) WHERE revoked_at IS NULL;

-- 4. Email verification & password reset tokens (hashed at rest)
CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES auth_accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES auth_accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Persistent Hotspot configs, pending checkouts, and notifications (replaces in-memory maps)
CREATE TABLE IF NOT EXISTS hotspot_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  trial_duration_minutes INTEGER NOT NULL DEFAULT 15 CHECK (trial_duration_minutes BETWEEN 1 AND 1440),
  trial_download_mbps NUMERIC(8,2) NOT NULL DEFAULT 5,
  trial_upload_mbps NUMERIC(8,2) NOT NULL DEFAULT 2,
  cooldown_hours INTEGER NOT NULL DEFAULT 24 CHECK (cooldown_hours BETWEEN 0 AND 8760),
  require_phone_verification BOOLEAN NOT NULL DEFAULT FALSE,
  max_concurrent_trials INTEGER NOT NULL DEFAULT 50,
  renewal_policy TEXT NOT NULL DEFAULT 'extend_remaining' CHECK (renewal_policy IN ('extend_remaining', 'replace_reset')),
  retain_validity_on_disconnect BOOLEAN NOT NULL DEFAULT TRUE,
  mac_randomization_policy TEXT NOT NULL DEFAULT 'flag_only' CHECK (mac_randomization_policy IN ('flag_only', 'require_phone_if_random')),
  business_name TEXT NOT NULL,
  welcome_headline TEXT NOT NULL,
  welcome_subtext TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pending_checkouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  checkout_request_id TEXT NOT NULL UNIQUE,
  merchant_request_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  payment_id UUID REFERENCES payments(id) ON DELETE SET NULL,
  package_id UUID REFERENCES packages(id) ON DELETE SET NULL,
  provider TEXT NOT NULL DEFAULT 'mpesa_daraja',
  environment TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed', 'expired')),
  phone_normalized TEXT,
  mac_address MACADDR,
  device_identifier TEXT,
  ip_address INET,
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'KES',
  receipt_number TEXT,
  message TEXT,
  session_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pending_checkouts_tenant ON pending_checkouts (tenant_id, status);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'email', 'admin_alert')),
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'queued_preview', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_notifications_tenant ON notifications (tenant_id, created_at DESC);

-- 6. Ensure tenant_id exists on remaining legacy tables for complete RLS coverage
ALTER TABLE network_devices ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE bandwidth_profiles ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE activation_queue ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE router_backups ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE router_config_plans ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE payment_callbacks ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;

-- Indexes on newly tenant-scoped tables
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant ON subscriptions (tenant_id);
CREATE INDEX IF NOT EXISTS idx_invoices_tenant ON invoices (tenant_id);
CREATE INDEX IF NOT EXISTS idx_locations_tenant ON locations (tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_payment_configs_tenant ON tenant_payment_configs (tenant_id);
CREATE INDEX IF NOT EXISTS idx_radius_configs_tenant ON radius_configs (tenant_id);
CREATE INDEX IF NOT EXISTS idx_radius_accounting_tenant ON radius_accounting (tenant_id);
CREATE INDEX IF NOT EXISTS idx_router_deployment_logs_tenant ON router_deployment_logs (tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_invoices_tenant ON tenant_invoices (tenant_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant ON audit_logs (tenant_id);
CREATE INDEX IF NOT EXISTS idx_network_events_tenant ON network_events (tenant_id);
CREATE INDEX IF NOT EXISTS idx_activation_queue_tenant ON activation_queue (tenant_id);
CREATE INDEX IF NOT EXISTS idx_router_backups_tenant ON router_backups (tenant_id);
CREATE INDEX IF NOT EXISTS idx_router_config_plans_tenant ON router_config_plans (tenant_id);
CREATE INDEX IF NOT EXISTS idx_network_devices_tenant ON network_devices (tenant_id);
CREATE INDEX IF NOT EXISTS idx_bandwidth_profiles_tenant ON bandwidth_profiles (tenant_id);
CREATE INDEX IF NOT EXISTS idx_payment_callbacks_tenant ON payment_callbacks (tenant_id);

-- 7. Key rotation tracking column on secrets-bearing tables (non-breaking)
ALTER TABLE routers ADD COLUMN IF NOT EXISTS encryption_key_version TEXT NOT NULL DEFAULT 'v1';
ALTER TABLE tenant_payment_configs ADD COLUMN IF NOT EXISTS encryption_key_version TEXT NOT NULL DEFAULT 'v1';
ALTER TABLE radius_configs ADD COLUMN IF NOT EXISTS encryption_key_version TEXT NOT NULL DEFAULT 'v1';

-- 8. Helper SQL function for RLS evaluation:
-- Platform owner explicitly sets: SET LOCAL app.is_platform_owner = 'true';
-- Tenant sessions set:           SET LOCAL app.current_tenant_id = '<uuid>';
-- Default (unset) DENIES access (fail-closed).
CREATE OR REPLACE FUNCTION app_rls_tenant_match(row_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
AS $$
  SELECT
    current_setting('app.is_platform_owner', true) = 'true'
    OR (
      row_tenant_id IS NOT NULL
      AND row_tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
    );
$$;

-- 9. Enable & Force Row Level Security on EVERY tenant-owned table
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
    'auth_accounts'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_select_%s ON %I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_rls_write_%s ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_rls_select_%s ON %I FOR SELECT USING (app_rls_tenant_match(tenant_id))',
      tbl,
      tbl
    );
    EXECUTE format(
      'CREATE POLICY tenant_rls_write_%s ON %I FOR ALL USING (app_rls_tenant_match(tenant_id)) WITH CHECK (app_rls_tenant_match(tenant_id))',
      tbl,
      tbl
    );
  END LOOP;
END;
$$;

-- Tenants table itself: a tenant may only see/update its own row; platform owner sees all
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_self_isolation ON tenants;
CREATE POLICY tenant_self_isolation ON tenants
  FOR ALL
  USING (
    current_setting('app.is_platform_owner', true) = 'true'
    OR id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.is_platform_owner', true) = 'true'
    OR id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid
  );

-- 10. Restricted application database role (NOBYPASSRLS)
-- Passwords are NEVER hardcoded; set via DBA: ALTER ROLE fleitexlink_app WITH LOGIN PASSWORD '...';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleitexlink_app') THEN
    CREATE ROLE fleitexlink_app NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOLOGIN;
  ELSE
    ALTER ROLE fleitexlink_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END;
$$;

GRANT USAGE ON SCHEMA public TO fleitexlink_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO fleitexlink_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO fleitexlink_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO fleitexlink_app;

COMMIT;
