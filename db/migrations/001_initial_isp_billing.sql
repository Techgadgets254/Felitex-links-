-- fleitexLink ISP Management & MikroTik Hotspot Billing Engine
-- Migration 001: Core Relational PostgreSQL Schema (16 required domain tables)
-- Apply with: psql "$PG_CONNECTION" -f db/migrations/001_initial_isp_billing.sql

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. users (unified identity table synced from Firebase Auth / customer portal)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  firebase_uid TEXT UNIQUE,
  email TEXT UNIQUE,
  phone TEXT,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'admin', 'support', 'technician', 'customer')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. administrators (privileged operators with granular permissions)
CREATE TABLE IF NOT EXISTS administrators (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  admin_level TEXT NOT NULL CHECK (admin_level IN ('super_admin', 'billing_admin', 'network_engineer', 'support_agent')),
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  vpn_required BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. customers (ISP & Hotspot subscribers)
CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  account_number TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone_normalized TEXT NOT NULL,
  email TEXT,
  physical_address TEXT,
  switch_port TEXT,
  ip_address INET,
  mac_address MACADDR,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'suspended', 'disconnected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone_normalized);
CREATE INDEX IF NOT EXISTS idx_customers_mac ON customers(mac_address);

-- 4. routers (MikroTik routers managed strictly via backend / WireGuard VPN)
CREATE TABLE IF NOT EXISTS routers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT 'MikroTik hAP lite (RB941-2nD)',
  routeros_version TEXT,
  host TEXT NOT NULL,
  api_port INTEGER NOT NULL DEFAULT 8728 CHECK (api_port BETWEEN 1 AND 65535),
  protocol TEXT NOT NULL CHECK (protocol IN ('api', 'api-ssl', 'rest')),
  username TEXT NOT NULL,
  encrypted_password TEXT NOT NULL, -- AES-256-GCM ciphertext (never exposed to browser)
  wireguard_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  wireguard_interface TEXT DEFAULT 'wg-fleitexlink',
  wireguard_peer_ip INET,
  wireguard_public_key TEXT,
  vpn_only_admin BOOLEAN NOT NULL DEFAULT TRUE,
  api_user_group TEXT NOT NULL DEFAULT 'fleitexlink-api',
  location TEXT,
  health_status TEXT NOT NULL DEFAULT 'unverified' CHECK (health_status IN ('online', 'degraded', 'offline', 'unverified')),
  last_latency_ms INTEGER,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. network_devices (distinguishes NAT customer routers vs Bridge APs vs direct clients)
CREATE TABLE IF NOT EXISTS network_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  router_id UUID NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  mac_address MACADDR NOT NULL,
  ip_address INET,
  interface_name TEXT,
  device_mode TEXT NOT NULL CHECK (device_mode IN ('nat_router', 'bridge_ap', 'switch', 'direct_client')),
  clients_directly_visible BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (router_id, mac_address)
);
CREATE INDEX IF NOT EXISTS idx_network_devices_mode ON network_devices(device_mode);

-- 6. bandwidth_profiles (RouterOS queue / hotspot profile templates)
CREATE TABLE IF NOT EXISTS bandwidth_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  mikrotik_profile_name TEXT NOT NULL UNIQUE,
  download_mbps NUMERIC(8,2) NOT NULL CHECK (download_mbps > 0),
  upload_mbps NUMERIC(8,2) NOT NULL CHECK (upload_mbps > 0),
  burst_download_mbps NUMERIC(8,2),
  burst_upload_mbps NUMERIC(8,2),
  shared_users INTEGER NOT NULL DEFAULT 1 CHECK (shared_users >= 1),
  keepalive_timeout_sec INTEGER NOT NULL DEFAULT 120,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. packages (Hotspot & home Wi-Fi billing plans)
CREATE TABLE IF NOT EXISTS packages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  bandwidth_profile_id UUID REFERENCES bandwidth_profiles(id) ON DELETE RESTRICT,
  price_kes NUMERIC(12,2) NOT NULL CHECK (price_kes >= 0),
  download_mbps NUMERIC(8,2) NOT NULL CHECK (download_mbps > 0),
  upload_mbps NUMERIC(8,2) NOT NULL CHECK (upload_mbps > 0),
  billing_cycle TEXT NOT NULL CHECK (billing_cycle IN ('hourly', 'daily', 'weekly', 'monthly', 'custom')),
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes >= 1),
  data_allowance_gb NUMERIC(10,2) NOT NULL DEFAULT 0, -- 0 = unlimited
  renewal_policy TEXT NOT NULL DEFAULT 'extend_remaining' CHECK (renewal_policy IN ('extend_remaining', 'replace_reset')),
  retain_on_disconnect BOOLEAN NOT NULL DEFAULT TRUE,
  available BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. subscriptions (active and historical subscriber validity windows)
CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  package_id UUID NOT NULL REFERENCES packages(id) ON DELETE RESTRICT,
  router_id UUID REFERENCES routers(id) ON DELETE SET NULL,
  device_mac MACADDR,
  device_identifier TEXT,
  hotspot_username TEXT UNIQUE,
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  remaining_seconds_snapshot INTEGER,
  renewal_policy TEXT NOT NULL DEFAULT 'extend_remaining' CHECK (renewal_policy IN ('extend_remaining', 'replace_reset')),
  retain_on_disconnect BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('pending_activation', 'active', 'expired', 'suspended', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_device ON subscriptions(device_mac, status);
CREATE INDEX IF NOT EXISTS idx_subscriptions_expires ON subscriptions(expires_at) WHERE status = 'active';

-- 9. trial_history (permanent abuse-resistant history for 15-min free trials)
CREATE TABLE IF NOT EXISTS trial_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  router_id UUID REFERENCES routers(id) ON DELETE SET NULL,
  device_mac MACADDR NOT NULL,
  device_identifier TEXT NOT NULL,
  verified_phone TEXT,
  mac_randomized_flag BOOLEAN NOT NULL DEFAULT FALSE,
  first_connection_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trial_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trial_expires_at TIMESTAMPTZ NOT NULL,
  trial_status TEXT NOT NULL CHECK (trial_status IN ('active', 'expired', 'terminated', 'blocked')),
  reidentify_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_trial_history_mac ON trial_history(device_mac);
CREATE INDEX IF NOT EXISTS idx_trial_history_device ON trial_history(device_identifier);
CREATE INDEX IF NOT EXISTS idx_trial_history_phone ON trial_history(verified_phone);
CREATE INDEX IF NOT EXISTS idx_trial_history_reid ON trial_history(reidentify_hash);

-- 10. hotspot_sessions (authoritative MikroTik active/expired sessions)
CREATE TABLE IF NOT EXISTS hotspot_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  router_id UUID REFERENCES routers(id) ON DELETE SET NULL,
  subscription_id UUID REFERENCES subscriptions(id) ON DELETE SET NULL,
  trial_id UUID REFERENCES trial_history(id) ON DELETE SET NULL,
  package_id UUID REFERENCES packages(id) ON DELETE SET NULL,
  session_type TEXT NOT NULL CHECK (session_type IN ('trial', 'paid')),
  hotspot_username TEXT NOT NULL,
  encrypted_access_token TEXT, -- automatic passwordless binding token
  mac_address MACADDR NOT NULL,
  device_identifier TEXT NOT NULL,
  ip_address INET,
  phone TEXT,
  download_mbps NUMERIC(8,2) NOT NULL,
  upload_mbps NUMERIC(8,2) NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  disconnect_retained_seconds INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('pending_router', 'active', 'disconnected_retained', 'expired', 'terminated')),
  router_command TEXT,
  terminated_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_hotspot_sessions_mac_status ON hotspot_sessions(mac_address, status);

-- 11. invoices
CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL UNIQUE,
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  subscription_id UUID REFERENCES subscriptions(id) ON DELETE SET NULL,
  package_id UUID REFERENCES packages(id) ON DELETE SET NULL,
  amount_kes NUMERIC(12,2) NOT NULL CHECK (amount_kes >= 0),
  currency CHAR(3) NOT NULL DEFAULT 'KES',
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'void', 'refunded')),
  due_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. payments (strict idempotency keys prevent double charging or duplicate access)
CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL,
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  package_id UUID REFERENCES packages(id) ON DELETE SET NULL,
  provider TEXT NOT NULL DEFAULT 'mpesa_daraja' CHECK (provider IN ('mpesa_daraja', 'cash', 'bank')),
  idempotency_key TEXT NOT NULL UNIQUE,
  checkout_request_id TEXT UNIQUE,
  merchant_request_id TEXT,
  mpesa_receipt_number TEXT UNIQUE,
  phone_normalized TEXT NOT NULL,
  device_mac MACADDR,
  device_identifier TEXT,
  amount_kes NUMERIC(12,2) NOT NULL CHECK (amount_kes >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed', 'duplicate_ignored')),
  failure_reason TEXT,
  mode TEXT NOT NULL DEFAULT 'live' CHECK (mode IN ('live', 'sandbox_unconfigured')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);

-- 13. payment_callbacks (immutable audit log of every webhook received)
CREATE TABLE IF NOT EXISTS payment_callbacks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID REFERENCES payments(id) ON DELETE SET NULL,
  checkout_request_id TEXT,
  mpesa_receipt_number TEXT,
  result_code INTEGER,
  result_desc TEXT,
  signature_valid BOOLEAN NOT NULL DEFAULT FALSE,
  is_duplicate BOOLEAN NOT NULL DEFAULT FALSE,
  raw_payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_callbacks_checkout ON payment_callbacks(checkout_request_id);

-- 14. support_tickets
CREATE TABLE IF NOT EXISTS support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_number TEXT NOT NULL UNIQUE,
  customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
  assigned_admin_id UUID REFERENCES administrators(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 15. audit_logs (immutable administrative and billing trail)
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

-- 16. network_events (router health, discovery, activation, failover events)
CREATE TABLE IF NOT EXISTS network_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  router_id UUID REFERENCES routers(id) ON DELETE SET NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_network_events_router ON network_events(router_id, created_at DESC);

COMMIT;
