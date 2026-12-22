-- fleitexLink ISP Management & MikroTik Hotspot Billing Engine
-- Migration 002: Offline Activation Queue, Staged Config Plans & Router Backups

BEGIN;

-- Reliable retry queue when router is offline or temporarily unreachable after payment
CREATE TABLE IF NOT EXISTS activation_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  router_id UUID REFERENCES routers(id) ON DELETE SET NULL,
  payment_id UUID REFERENCES payments(id) ON DELETE SET NULL,
  session_id UUID REFERENCES hotspot_sessions(id) ON DELETE SET NULL,
  operation TEXT NOT NULL CHECK (operation IN ('activate_paid', 'renew_paid', 'start_trial', 'disconnect_session', 'apply_queue')),
  device_mac MACADDR,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'retrying', 'succeeded', 'failed_permanent')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_activation_queue_pending ON activation_queue(status, next_retry_at);

-- Immutable router config backups prior to applying approved plans
CREATE TABLE IF NOT EXISTS router_backups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  router_id UUID NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  snapshot_json JSONB NOT NULL,
  export_rsc TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Staged configuration deployment plans (never auto-overwrite RouterOS without admin approval)
CREATE TABLE IF NOT EXISTS router_config_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  router_id UUID NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
  backup_id UUID REFERENCES router_backups(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'applied', 'rolled_back', 'rejected')),
  commands JSONB NOT NULL,
  diff_summary TEXT NOT NULL,
  proposed_by TEXT NOT NULL,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  applied_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
