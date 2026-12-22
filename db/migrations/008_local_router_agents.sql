-- fleitexLink local router-agent control plane.
-- Agent credentials are stored as SHA-256 hashes; jobs are leased and tenant-scoped.
BEGIN;

CREATE TABLE IF NOT EXISTS router_agents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  router_id UUID NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','online','offline','revoked')),
  last_seen_at TIMESTAMPTZ,
  last_ip INET,
  agent_version TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  UNIQUE (router_id)
);
CREATE INDEX IF NOT EXISTS idx_router_agents_tenant ON router_agents(tenant_id, status);

CREATE TABLE IF NOT EXISTS router_agent_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  router_id UUID NOT NULL REFERENCES routers(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL REFERENCES router_agents(id) ON DELETE CASCADE,
  job_type TEXT NOT NULL CHECK (job_type IN ('health_check','readonly_discovery')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','leased','succeeded','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  lease_expires_at TIMESTAMPTZ,
  result JSONB,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_router_agent_jobs_claim
  ON router_agent_jobs(agent_id,status,created_at) WHERE status IN ('queued','leased');

ALTER TABLE router_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE router_agents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_rls_select_router_agents ON router_agents FOR SELECT
  USING (app_rls_tenant_match(tenant_id));
CREATE POLICY tenant_rls_write_router_agents ON router_agents FOR ALL
  USING (app_rls_tenant_match(tenant_id)) WITH CHECK (app_rls_tenant_match(tenant_id));

ALTER TABLE router_agent_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE router_agent_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_rls_select_router_agent_jobs ON router_agent_jobs FOR SELECT
  USING (app_rls_tenant_match(tenant_id));
CREATE POLICY tenant_rls_write_router_agent_jobs ON router_agent_jobs FOR ALL
  USING (app_rls_tenant_match(tenant_id)) WITH CHECK (app_rls_tenant_match(tenant_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON router_agents, router_agent_jobs TO fleitexlink_app;

COMMIT;
