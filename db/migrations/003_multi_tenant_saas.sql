-- fleitexLink Universal Multi-Tenant ISP Billing & MikroTik Management SaaS
-- Migration 003: Multi-Tenant SaaS Isolation, Locations, Multi-Provider Payments, RADIUS & RLS Policies
-- Apply after 001_initial_isp_billing.sql and 002_router_discovery_and_queue.sql

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. SaaS subscription plans sold by the platform owner to independent ISPs
CREATE TABLE IF NOT EXISTS saas_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  price_monthly NUMERIC(12,2) NOT NULL CHECK (price_monthly >= 0),
  trial_days INTEGER NOT NULL DEFAULT 14 CHECK (trial_days >= 0),
  max_routers INTEGER NOT NULL DEFAULT 2 CHECK (max_routers >= 1),
  max_locations INTEGER NOT NULL DEFAULT 1 CHECK (max_locations >= 1),
  max_customers INTEGER NOT NULL DEFAULT 200 CHECK (max_customers >= 1),
  features JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Independent ISP business tenants
CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE,
  business_name TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  country_code CHAR(2) NOT NULL DEFAULT 'KE',
  default_currency CHAR(3) NOT NULL DEFAULT 'KES',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  logo_url TEXT,
  primary_color TEXT NOT NULL DEFAULT '#2563eb',
  environment_mode TEXT NOT NULL DEFAULT 'simulated' CHECK (environment_mode IN ('simulated', 'production')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'trial', 'active', 'suspended', 'cancelled')),
  saas_plan_id UUID REFERENCES saas_plans(id) ON DELETE SET NULL,
  trial_ends_at TIMESTAMPTZ,
  subscription_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Tenant SaaS billing invoices
CREATE TABLE IF NOT EXISTS tenant_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  saas_plan_id UUID REFERENCES saas_plans(id) ON DELETE SET NULL,
  invoice_number TEXT NOT NULL UNIQUE,
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'overdue', 'void')),
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Network locations per ISP (supports multiple towns, buildings, offices)
CREATE TABLE IF NOT EXISTS locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  address TEXT,
  city TEXT,
  country_code CHAR(2) NOT NULL DEFAULT 'KE',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  topology_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, name)
);

-- 5. Per-tenant encrypted payment provider credentials (M-Pesa, Paystack, Flutterwave, Manual)
CREATE TABLE IF NOT EXISTS tenant_payment_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('mpesa_daraja', 'paystack', 'flutterwave', 'manual')),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  environment TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
  currency CHAR(3) NOT NULL DEFAULT 'KES',
  encrypted_credentials TEXT NOT NULL, -- AES-256-GCM JSON envelope (never exposed to browser)
  callback_secret_encrypted TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, provider)
);

-- 6. Optional central RADIUS configuration per ISP
CREATE TABLE IF NOT EXISTS radius_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  auth_mode TEXT NOT NULL DEFAULT 'native_hotspot' CHECK (auth_mode IN ('native_hotspot', 'radius', 'hybrid')),
  server_host TEXT,
  auth_port INTEGER NOT NULL DEFAULT 1812,
  acct_port INTEGER NOT NULL DEFAULT 1813,
  coa_port INTEGER NOT NULL DEFAULT 3799,
  encrypted_shared_secret TEXT,
  default_concurrent_sessions INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. RADIUS accounting log (optional for larger deployments)
CREATE TABLE IF NOT EXISTS radius_accounting (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  acct_session_id TEXT NOT NULL,
  username TEXT NOT NULL,
  nas_ip INET,
  framed_ip INET,
  calling_station_mac MACADDR,
  session_time_sec BIGINT NOT NULL DEFAULT 0,
  input_octets BIGINT NOT NULL DEFAULT 0,
  output_octets BIGINT NOT NULL DEFAULT 0,
  terminate_cause TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, acct_session_id)
);

-- 8. Customizable captive portal branding & trial rules per ISP
CREATE TABLE IF NOT EXISTS tenant_portal_configs (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  business_display_name TEXT NOT NULL,
  logo_url TEXT,
  welcome_headline TEXT NOT NULL,
  welcome_subtext TEXT NOT NULL,
  terms_and_conditions TEXT,
  payment_instructions TEXT,
  trial_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  trial_duration_minutes INTEGER NOT NULL DEFAULT 15 CHECK (trial_duration_minutes BETWEEN 1 AND 1440),
  trial_max_per_device INTEGER NOT NULL DEFAULT 1,
  trial_cooldown_hours INTEGER NOT NULL DEFAULT 24,
  require_phone_verification BOOLEAN NOT NULL DEFAULT FALSE,
  mac_randomization_policy TEXT NOT NULL DEFAULT 'require_phone_or_token' CHECK (mac_randomization_policy IN ('flag_only', 'require_phone_or_token')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Router onboarding & deployment audit log
CREATE TABLE IF NOT EXISTS router_deployment_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  router_id UUID NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
  step_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'validated', 'applied', 'rolled_back', 'failed')),
  message TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_email TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. Scope existing tables to tenant_id for strict multi-tenant isolation
ALTER TABLE customers ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS location_id UUID REFERENCES locations(id) ON DELETE SET NULL;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS router_mode TEXT NOT NULL DEFAULT 'simulated' CHECK (router_mode IN ('simulated', 'physical'));
ALTER TABLE routers ADD COLUMN IF NOT EXISTS routeros_major INTEGER CHECK (routeros_major IN (6, 7));
ALTER TABLE routers ADD COLUMN IF NOT EXISTS wan_type TEXT NOT NULL DEFAULT 'dhcp' CHECK (wan_type IN ('pppoe', 'dhcp', 'static'));
ALTER TABLE routers ADD COLUMN IF NOT EXISTS wan_interface TEXT;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS lan_interface TEXT;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS lan_subnet CIDR;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS capabilities JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE routers ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

ALTER TABLE packages ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE packages ADD COLUMN IF NOT EXISTS currency CHAR(3) NOT NULL DEFAULT 'KES';
ALTER TABLE packages ADD COLUMN IF NOT EXISTS package_type TEXT NOT NULL DEFAULT 'time' CHECK (package_type IN ('time', 'data', 'bandwidth', 'hybrid'));
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency CHAR(3) NOT NULL DEFAULT 'KES';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_ref TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refund_status TEXT NOT NULL DEFAULT 'none' CHECK (refund_status IN ('none', 'requested', 'refunded'));
ALTER TABLE hotspot_sessions ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE trial_history ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE;
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL;
ALTER TABLE network_events ADD COLUMN IF NOT EXISTS tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL;

-- Tenant-scoped indexes for fast isolated queries
CREATE INDEX IF NOT EXISTS idx_customers_tenant ON customers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_routers_tenant ON routers(tenant_id);
CREATE INDEX IF NOT EXISTS idx_packages_tenant ON packages(tenant_id);
CREATE INDEX IF NOT EXISTS idx_payments_tenant ON payments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_sessions_tenant ON hotspot_sessions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_trials_tenant ON trial_history(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tickets_tenant ON support_tickets(tenant_id);

-- PostgreSQL Row-Level Security (RLS) policy templates for VPS production enforcement
-- Application sets: SET LOCAL app.current_tenant_id = '<tenant-uuid>';
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE routers ENABLE ROW LEVEL SECURITY;
ALTER TABLE packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_customers ON customers;
CREATE POLICY tenant_isolation_customers ON customers
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation_routers ON routers;
CREATE POLICY tenant_isolation_routers ON routers
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation_packages ON packages;
CREATE POLICY tenant_isolation_packages ON packages
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

DROP POLICY IF EXISTS tenant_isolation_payments ON payments;
CREATE POLICY tenant_isolation_payments ON payments
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

COMMIT;
