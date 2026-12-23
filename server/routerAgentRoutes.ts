import { Router } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { withPlatformOwnerTransaction, withTenantTransaction } from './db/postgres.ts';
import { verifyBearerToken } from './authService.ts';
import { DEFAULT_PLATFORM_TENANT_KEY, resolveTenantUuid } from './repositories/legacyRepository.ts';

export const routerAgentRouter = Router();

const registerSchema = z.object({
  routerId: z.string().min(1).max(128),
  tenantId: z.string().min(3).max(80).optional(),
  name: z.string().trim().min(2).max(80).default('Direct MikroTik Connector'),
});
const jobSchema = z.object({
  routerId: z.string().min(1).max(128),
  tenantId: z.string().min(3).max(80).optional(),
  jobType: z.enum(['health_check', 'readonly_discovery']),
});
const provisionTestUserSchema = z.object({
  routerId: z.string().min(1).max(128),
  tenantId: z.string().min(3).max(80).optional(),
  packageId: z.string().uuid(),
  username: z.string().regex(/^fx-test-[a-z0-9]{4,10}$/),
  password: z.string().regex(/^[A-Za-z0-9!@#$%^&*()_+=.-]{10,64}$/),
});
const allowedHotspotProfiles = new Set([
  'Fleitex-Basic-5M',
  'Fleitex-Home-10M',
  'Fleitex-Family-15M',
  'Fleitex-Plus-20M',
]);
const resultSchema = z.object({
  jobId: z.string().uuid(),
  ok: z.boolean(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.string().max(1000).optional(),
});
const heartbeatSchema = z.object({
  version: z.string().max(40).optional(),
});

function tokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

async function authenticateAgent(authorization: string | undefined) {
  const match = /^Bearer ([A-Za-z0-9_-]{40,120})$/.exec(authorization || '');
  if (!match) return null;
  const hash = tokenHash(match[1]);
  return withPlatformOwnerTransaction(async (client) => {
    const found = await client.query(
      `SELECT id, tenant_id, router_id, status FROM router_agents
       WHERE token_hash = $1 AND revoked_at IS NULL LIMIT 1`,
      [hash],
    );
    return found.rows[0] || null;
  });
}

// ISP administrator: issue a one-time connector token for a router.
routerAgentRouter.post('/register', async (req, res) => {
  const session = await verifyBearerToken(req.headers.authorization);
  if (!session || !['platform_owner', 'isp_admin'].includes(session.role)) {
    res.status(403).json({ error: 'ISP administrator access required.' });
    return;
  }
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a valid router ID and connector name.' });
    return;
  }
  const requestedTenantId = session.role === 'platform_owner' ? (parsed.data.tenantId || DEFAULT_PLATFORM_TENANT_KEY) : session.tenantId;
  if (!requestedTenantId || (session.role !== 'platform_owner' && requestedTenantId !== session.tenantId)) {
    res.status(400).json({ error: 'A valid tenant ID is required for this router registration.' });
    return;
  }
  const tenantId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedTenantId) ? requestedTenantId : resolveTenantUuid(requestedTenantId);
  const token = randomBytes(36).toString('base64url');
  const hash = tokenHash(token);
  try {
    const agent = await withTenantTransaction({ tenantId }, async (client) => {
      const router = await client.query(
        `SELECT id FROM routers
         WHERE tenant_id = $1 AND (id::text = $2 OR legacy_id = $2) AND revoked_at IS NULL
         LIMIT 1`,
        [tenantId, parsed.data.routerId],
      );
      if (!router.rows[0]) throw new Error('Router not found in this ISP account.');
      const routerUuid = String(router.rows[0].id);
      const saved = await client.query(
        `INSERT INTO router_agents (tenant_id, router_id, name, token_hash, status)
         VALUES ($1,$2,$3,$4,'pending')
         ON CONFLICT (router_id) DO UPDATE SET
           name = EXCLUDED.name, token_hash = EXCLUDED.token_hash,
           status = 'pending', last_seen_at = NULL, revoked_at = NULL,
           agent_version = NULL
         RETURNING id, router_id, status`,
        [tenantId, routerUuid, parsed.data.name, hash],
      );
      return saved.rows[0];
    });
    res.status(201).json({
      agent: { id: agent.id, routerId: agent.router_id, status: agent.status },
      token,
      warning: 'Copy this token now. It is shown once and cannot be retrieved later.',
    });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to register connector.' });
  }
});

// ISP administrator: enqueue only the currently supported safe, read-only operations.
routerAgentRouter.post('/jobs', async (req, res) => {
  const session = await verifyBearerToken(req.headers.authorization);
  if (!session || !['platform_owner', 'isp_admin'].includes(session.role)) {
    res.status(403).json({ error: 'ISP administrator access required.' });
    return;
  }
  const parsed = jobSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid read-only router job.' });
    return;
  }
  const requestedTenantId = session.role === 'platform_owner' ? (parsed.data.tenantId || DEFAULT_PLATFORM_TENANT_KEY) : session.tenantId;
  if (!requestedTenantId || (session.role !== 'platform_owner' && requestedTenantId !== session.tenantId)) {
    res.status(400).json({ error: 'A valid tenant ID is required for this router job.' });
    return;
  }
  const tenantId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedTenantId) ? requestedTenantId : resolveTenantUuid(requestedTenantId);
  try {
    const job = await withTenantTransaction({ tenantId }, async (client) => {
      const found = await client.query(
        `SELECT id FROM routers WHERE tenant_id = $1
         AND (id::text = $2 OR legacy_id = $2) AND revoked_at IS NULL LIMIT 1`,
        [tenantId, parsed.data.routerId],
      );
      if (!found.rows[0]) throw new Error('Router not found in this ISP account.');
      const routerId = String(found.rows[0].id);
      const agent = await client.query(
        `SELECT id FROM router_agents
         WHERE tenant_id = $1 AND router_id = $2 AND revoked_at IS NULL`,
        [tenantId, routerId],
      );
      if (!agent.rows[0]) throw new Error('Register the direct MikroTik connector for this router first.');
      const inserted = await client.query(
        `INSERT INTO router_agent_jobs (tenant_id, router_id, agent_id, job_type)
         VALUES ($1,$2,$3,$4) RETURNING id, status, job_type, created_at`,
        [tenantId, routerId, agent.rows[0].id, parsed.data.jobType],
      );
      return inserted.rows[0];
    });
    res.status(201).json({ job });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to queue router job.' });
  }
});

// ISP administrator: provision one explicitly requested test account using a package's saved RouterOS profile.
// This endpoint is not connected to checkout or payment activation.
routerAgentRouter.post('/jobs/provision-test-user', async (req, res) => {
  const session = await verifyBearerToken(req.headers.authorization);
  if (!session || !['platform_owner', 'isp_admin'].includes(session.role)) {
    res.status(403).json({ error: 'ISP administrator access required.' });
    return;
  }
  const parsed = provisionTestUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid test-user details. Use an fx-test username and a 10–64 character password.' });
    return;
  }
  const requestedTenantId = session.role === 'platform_owner'
    ? (parsed.data.tenantId || DEFAULT_PLATFORM_TENANT_KEY)
    : session.tenantId;
  if (!requestedTenantId || (session.role !== 'platform_owner' && requestedTenantId !== session.tenantId)) {
    res.status(400).json({ error: 'A valid tenant ID is required for this router job.' });
    return;
  }
  const tenantId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedTenantId)
    ? requestedTenantId : resolveTenantUuid(requestedTenantId);
  try {
    const job = await withTenantTransaction({ tenantId }, async (client) => {
      const router = await client.query(
        `SELECT id FROM routers WHERE tenant_id=$1
         AND (id::text=$2 OR legacy_id=$2) AND revoked_at IS NULL LIMIT 1`,
        [tenantId, parsed.data.routerId],
      );
      if (!router.rows[0]) throw new Error('Router not found in this ISP account.');
      const routerId = String(router.rows[0].id);
      const pkg = await client.query(
        `SELECT id, name, mikrotik_profile_name FROM packages
         WHERE tenant_id=$1 AND id=$2 AND available=true LIMIT 1`,
        [tenantId, parsed.data.packageId],
      );
      if (!pkg.rows[0] || !allowedHotspotProfiles.has(String(pkg.rows[0].mikrotik_profile_name || ''))) {
        throw new Error('Selected package has no approved MikroTik profile. Choose a configured package.');
      }
      const agent = await client.query(
        `SELECT id FROM router_agents
         WHERE tenant_id=$1 AND router_id=$2 AND revoked_at IS NULL
           AND status='online' AND last_seen_at > NOW()-INTERVAL '2 minutes'
         LIMIT 1`,
        [tenantId, routerId],
      );
      if (!agent.rows[0]) throw new Error('The router connector is offline. Bring the Ubuntu connector online first.');
      const comment = 'fleitexlink:pending-job';
      const inserted = await client.query(
        `INSERT INTO router_agent_jobs
         (tenant_id, router_id, agent_id, job_type, payload, max_attempts)
         VALUES ($1,$2,$3,'provision_hotspot_user',$4::jsonb,3)
         RETURNING id, status, job_type, created_at`,
        [tenantId, routerId, agent.rows[0].id, JSON.stringify({
          username: parsed.data.username,
          password: parsed.data.password,
          profileName: String(pkg.rows[0].mikrotik_profile_name),
          packageName: String(pkg.rows[0].name),
        })],
      );
      // Replace the temporary comment with the job-bound ownership marker.
      await client.query(
        `UPDATE router_agent_jobs SET payload=jsonb_set(payload,'{comment}',to_jsonb('fleitexlink:' || id::text))
         WHERE id=$1`,
        [inserted.rows[0].id],
      );
      return { ...inserted.rows[0], profileName: String(pkg.rows[0].mikrotik_profile_name) };
    });
    res.status(201).json({
      job,
      message: 'Test-user provisioning queued. The connector will create only this hotspot user; existing users and router settings are untouched.',
    });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Unable to queue test-user provisioning.' });
  }
});

// Connector heartbeat. Agent credentials are bearer tokens stored only as hashes in Neon.
routerAgentRouter.post('/heartbeat', async (req, res) => {
  const agent = await authenticateAgent(req.headers.authorization);
  if (!agent || agent.status === 'revoked') {
    res.status(401).json({ error: 'Invalid or revoked connector token.' });
    return;
  }
  const parsed = heartbeatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid heartbeat payload.' });
    return;
  }
  await withPlatformOwnerTransaction(async (client) => {
    await client.query(
      `UPDATE router_agents SET status='online', last_seen_at=NOW(),
       last_ip=NULLIF($2,'')::inet, agent_version=$3
       WHERE id=$1 AND revoked_at IS NULL`,
      [agent.id, req.ip || '', parsed.data.version || null],
    );
    // A valid, authenticated direct heartbeat confirms this router is reachable
    // through its registered MikroTik connector (not a full RouterOS API audit).
    await client.query(
      `UPDATE routers SET health_status='online', last_seen_at=NOW(), updated_at=NOW()
       WHERE id=$1 AND revoked_at IS NULL`,
      [agent.router_id],
    );
  });
  res.json({ ok: true, serverTime: new Date().toISOString() });
});

// Connector claims one leased job at a time. Expired leases are safely reclaimable.
routerAgentRouter.get('/jobs/next', async (req, res) => {
  const agent = await authenticateAgent(req.headers.authorization);
  if (!agent || agent.status === 'revoked') {
    res.status(401).json({ error: 'Invalid or revoked connector token.' });
    return;
  }
  const job = await withPlatformOwnerTransaction(async (client) => {
    await client.query(
      `UPDATE router_agent_jobs SET
       status=CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
       lease_expires_at=NULL, updated_at=NOW(),
       last_error='Previous connector lease expired.'
       WHERE agent_id=$1 AND status='leased' AND lease_expires_at < NOW()`,
      [agent.id],
    );
    const claimed = await client.query(
      `WITH candidate AS (
         SELECT id FROM router_agent_jobs
         WHERE agent_id=$1 AND attempts < max_attempts
           AND (status='queued' OR (status='leased' AND lease_expires_at < NOW()))
         ORDER BY created_at ASC FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE router_agent_jobs j SET status='leased', attempts=j.attempts+1,
         lease_expires_at=NOW()+INTERVAL '90 seconds', updated_at=NOW()
       FROM candidate c WHERE j.id=c.id
       RETURNING j.id, j.job_type, j.payload, j.attempts`,
      [agent.id],
    );
    return claimed.rows[0] || null;
  });
  res.json({ job: job || null, pollAfterSeconds: 5 });
});

// ISP administrator polls a specific read-only job result.
routerAgentRouter.get('/jobs/:jobId', async (req, res) => {
  const session = await verifyBearerToken(req.headers.authorization);
  if (!session || !['platform_owner', 'isp_admin'].includes(session.role)) {
    res.status(403).json({ error: 'ISP administrator access required.' });
    return;
  }
  const requestedTenantId = session.role === 'platform_owner' ? DEFAULT_PLATFORM_TENANT_KEY : session.tenantId;
  if (!requestedTenantId) {
    res.status(400).json({ error: 'A valid tenant is required.' });
    return;
  }
  const tenantId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedTenantId) ? requestedTenantId : resolveTenantUuid(requestedTenantId);
  try {
    const found = await withTenantTransaction({ tenantId }, async (client) => {
      const result = await client.query(
        `SELECT id, status, job_type, result, last_error, created_at, updated_at
         FROM router_agent_jobs WHERE tenant_id=$1 AND id=$2 LIMIT 1`,
        [tenantId, req.params.jobId],
      );
      return result.rows[0] || null;
    });
    if (!found) { res.status(404).json({ error: 'Router job not found.' }); return; }
    res.json({ job: found });
  } catch {
    res.status(503).json({ error: 'Unable to retrieve router job status.' });
  }
});

// Connector reports a bounded result; it cannot report against another agent's jobs.
routerAgentRouter.post('/jobs/result', async (req, res) => {
  const agent = await authenticateAgent(req.headers.authorization);
  if (!agent || agent.status === 'revoked') {
    res.status(401).json({ error: 'Invalid or revoked connector token.' });
    return;
  }
  const parsed = resultSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid job result.' });
    return;
  }
  const serialized = JSON.stringify(parsed.data.result || {});
  if (serialized.length > 48_000) {
    res.status(413).json({ error: 'Job result exceeds the allowed size.' });
    return;
  }
  const updated = await withPlatformOwnerTransaction(async (client) => {
    const result = await client.query(
      `UPDATE router_agent_jobs SET
         status=CASE WHEN $3::boolean THEN 'succeeded'
                     WHEN attempts < max_attempts THEN 'queued' ELSE 'failed' END,
         result=CASE WHEN $3::boolean THEN $4::jsonb ELSE result END,
         payload=CASE WHEN job_type='provision_hotspot_user' AND ($3::boolean OR attempts >= max_attempts)
                      THEN '{}'::jsonb ELSE payload END,
         last_error=CASE WHEN $3::boolean THEN NULL ELSE LEFT(COALESCE($5,'Connector reported failure.'),1000) END,
         lease_expires_at=NULL, updated_at=NOW()
       WHERE id=$1 AND agent_id=$2 AND status='leased'
       RETURNING id,status`,
      [parsed.data.jobId, agent.id, parsed.data.ok, serialized, parsed.data.error || null],
    );
    return result.rows[0] || null;
  });
  if (!updated) {
    res.status(409).json({ error: 'Job lease not found or already completed.' });
    return;
  }
  await withPlatformOwnerTransaction(async (client) => {
    await client.query(
      `UPDATE routers SET health_status=CASE WHEN $2::boolean THEN 'online' ELSE 'degraded' END,
       last_seen_at=NOW(), updated_at=NOW()
       WHERE id=(SELECT router_id FROM router_agent_jobs WHERE id=$1 AND agent_id=$3)`,
      [parsed.data.jobId, parsed.data.ok, agent.id],
    );
  });
  res.json({ ok: true, job: updated });
});
