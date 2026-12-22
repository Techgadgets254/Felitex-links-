import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import { config as loadEnv } from 'dotenv';
import {
  applyApprovedConfigPlan,
  applySimpleQueueAsync,
  approveRouterConfigPlan,
  createProposedHotspotConfigPlan,
  generateBandwidthCsv,
  getMikrotikStatusSnapshotAsync,
  listRouterPlansAndBackupsAsync,
  rollbackConfigPlan,
  runReadonlyRouterDiscovery,
  testMikrotikConnection,
} from './server/mikrotikService.ts';
import {
  getMpesaConfigStatus,
  initiateMpesaStkPush,
  normalizeKenyanPhone,
  queryMpesaStkStatus,
  verifyDarajaCallbackRequest,
} from './server/mpesaService.ts';
import {
  bootstrapPlatformOwnerInPostgres,
  createCustomerSession,
  registerOrResetCustomerCredential,
  revokeSession,
  updateCustomerPassword,
  verifyBearerToken,
  type AuthSession,
} from './server/authService.ts';
import {
  buildMikrotikHotspotScript,
  checkTrialEligibilityAsync,
  completeHotspotCheckoutByIdAsync,
  failHotspotCheckoutByIdAsync,
  getHotspotCheckoutAsync,
  getHotspotConfigAsync,
  getHotspotSessionStatusAsync,
  initiateHotspotCheckoutAsync,
  listHotspotPackagesAsync,
  listHotspotSessionsAsync,
  listTrialHistoryAsync,
  startHotspotTrialAsync,
  syncHotspotPackagesFromAdminAsync,
  terminateHotspotSessionAsync,
  updateHotspotConfigAsync,
} from './server/hotspotService.ts';
import { createRateLimiter } from './server/rateLimiter.ts';
import { getBillingStateReadonly, recordAuditLog } from './server/billingStore.ts';
import {
  listActivationQueueAsync,
  processActivationQueueItem,
  retryPendingActivationQueue,
} from './server/activationQueueService.ts';
import {
  getDownstreamTopologySummaryAsync,
  listAuditLogsAsync,
  listNetworkEventsAsync,
} from './server/monitoringService.ts';
import { listNotifications, listNotificationsAsync } from './server/notificationService.ts';
import { saasRouter } from './server/saasRoutes.ts';
import { dashboardRouter } from './server/dashboardRoutes.ts';
import { DEFAULT_PLATFORM_TENANT_KEY, legacyRepository } from './server/repositories/legacyRepository.ts';
import { operationsRepository } from './server/repositories/operationsRepository.ts';
import { getStorageMode, isPostgresAuthoritative, validateStartupConfig } from './server/config.ts';
import { checkDatabaseHealth, closePostgresPool, getPostgresPool, isPostgresConfigured, runMigrations } from './server/db/postgres.ts';
import { isAdminOrOwner } from './server/rbac.ts';
import { routerAgentRouter } from './server/routerAgentRoutes.ts';

loadEnv();

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

declare global {
  namespace Express {
    interface Request {
      authSession?: AuthSession;
      rawBody?: string;
    }
  }
}

async function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const session = await verifyBearerToken(req.headers.authorization);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  req.authSession = session;
  next();
}

function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!req.authSession || !isAdminOrOwner(req.authSession.role)) {
    res.status(403).json({ error: 'Administrator access required.' });
    return;
  }
  next();
}

// Rate limiters
const authLimiter = createRateLimiter({ name: 'auth', windowMs: 60_000, maxRequests: 20 });
const hotspotLimiter = createRateLimiter({ name: 'hotspot', windowMs: 60_000, maxRequests: 40 });
const callbackLimiter = createRateLimiter({ name: 'callback', windowMs: 60_000, maxRequests: 120 });

// Zod validation schemas
const mikrotikTestSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  host: z.string().min(3).max(120),
  apiPort: z.coerce.number().int().min(1).max(65535),
  protocol: z.enum(['api', 'api-ssl', 'rest']),
  username: z.string().min(1).max(64),
  password: z.string().max(128).optional(),
  location: z.string().max(120).optional(),
  wireguardEnabled: z.boolean().optional(),
  wireguardPeerIp: z.string().max(45).optional(),
  vpnOnlyAdmin: z.boolean().optional(),
});

const queueApplySchema = z.object({
  customerId: z.string().min(1).max(128),
  customerName: z.string().min(1).max(120),
  targetIp: z.string().min(7).max(45),
  downloadMbps: z.coerce.number().min(1).max(10000),
  uploadMbps: z.coerce.number().min(1).max(10000),
  enabled: z.boolean(),
});

const stkPushSchema = z.object({
  phone: z.string().min(9).max(20),
  amountKes: z.coerce.number().min(1).max(500000),
  accountNumber: z.string().min(2).max(32),
  description: z.string().max(40).optional(),
});

const customerLoginSchema = z.object({
  identifier: z.string().min(3).max(160),
  password: z.string().min(1).max(128),
});

const provisionPortalSchema = z.object({
  customerId: z.string().min(1).max(128),
  accountNumber: z.string().min(2).max(32),
  phone: z.string().min(9).max(20),
  fullName: z.string().min(2).max(120),
  email: z.string().email().optional().or(z.literal('')),
  password: z.string().min(8).max(128),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

export async function createServer(): Promise<express.Express> {
  const startup = validateStartupConfig();
  for (const warn of startup.warnings) {
    console.warn(`[startup] ${warn}`);
  }
  if (!startup.ok) {
    for (const err of startup.errors) {
      console.error(`[startup:error] ${err}`);
    }
    throw new Error('Production startup validation failed. Configure required secrets and DATABASE_URL.');
  }

  if (isPostgresConfigured()) {
    const dbHealth = await checkDatabaseHealth();
    if (!dbHealth.connected) {
      if (isProduction) {
        throw new Error(`PostgreSQL connectivity check failed: ${dbHealth.error || 'unreachable'}`);
      }
      console.warn(`[postgres] Connectivity check warning: ${dbHealth.error || 'unreachable'}`);
    } else {
      // Vercel's application role is deliberately DML-only. Schema changes are
      // applied through Neon migrations, never by a serverless cold start.
      let mig: { applied: string[]; alreadyApplied: string[] };
      if (process.env.VERCEL === '1') {
        const db = getPostgresPool();
        if (!db) throw new Error('PostgreSQL pool is unavailable.');
        const migrationRows = await db.query<{ version: string }>(
          'SELECT version FROM schema_migrations ORDER BY version'
        );
        const required = [
          '001_initial_isp_billing.sql',
          '002_router_discovery_and_queue.sql',
          '003_multi_tenant_saas.sql',
          '004_complete_rls_auth_and_persistence.sql',
          '005_phase2_strict_rls_and_indexes.sql',
          '006_phase2b_legacy_parity.sql',
          '007_lockdown_legacy_identity_tables',
          '008_local_router_agents.sql',
        ];
        const applied = new Set(migrationRows.rows.map((row) => row.version));
        const missing = required.filter((version) => !applied.has(version));
        if (missing.length) {
          throw new Error(`Database schema is not ready; missing migrations: ${missing.join(', ')}`);
        }
        mig = { applied: [], alreadyApplied: required };
      } else {
        mig = await runMigrations();
      }
      console.log(
        `[postgres] Connected (${dbHealth.latencyMs}ms). Migrations applied: ${mig.applied.length}, existing: ${mig.alreadyApplied.length}.`
      );
      const boot = await bootstrapPlatformOwnerInPostgres();
      if (boot.status === 'created') {
        console.log(`[auth] Bootstrapped platform_owner account (${boot.email}) in PostgreSQL.`);
      } else if (boot.status === 'conflict_non_owner') {
        console.warn(`[auth] Skipped platform_owner bootstrap for ${boot.email}: existing account holds a non-owner role.`);
      }
    }
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(
    express.json({
      limit: '512kb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf.toString('utf8');
      },
    })
  );

  // Health endpoint (non-secret persistence, pool monitoring & security readiness status)
  app.get('/api/health', async (_req, res) => {
    const pgHealth = isPostgresConfigured()
      ? await checkDatabaseHealth()
      : { configured: false, connected: false, latencyMs: null, lastConnectedAt: null, pool: null };
    const storageMode = getStorageMode();
    const healthy = storageMode === 'postgresql' ? pgHealth.connected : true;
    res.status(healthy ? 200 : 503).json({
      ok: healthy,
      service: 'fleitexLink ISP API',
      timestamp: new Date().toISOString(),
      persistence: {
        storageMode,
        postgresAuthoritative: isPostgresAuthoritative(),
        postgresConfigured: pgHealth.configured,
        postgresConnected: pgHealth.connected,
        latencyMs: pgHealth.latencyMs,
        pool: pgHealth.pool,
      },
      security: {
        encryptionKeyConfigured: startup.encryptionKeyConfigured,
        callbackVerificationEnforced: true,
      },
    });
  });

  // Universal Multi-Tenant SaaS Platform API (/api/saas/*)
  app.use('/api/saas', saasRouter);
  app.use('/api/mikrotik/agents', routerAgentRouter);
  // Authoritative Dashboard Business-Data API (/api/dashboard/* — replaces Firestore)
  app.use('/api/dashboard', dashboardRouter);

  // --- Auth Routes ---
  app.get('/api/auth/session', requireAuth, (req, res) => {
    res.json({ session: req.authSession });
  });

  app.post('/api/auth/customer/login', authLimiter, async (req, res) => {
    const parsed = customerLoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter your account number or phone and password.' });
      return;
    }
    const result = await createCustomerSession(parsed.data.identifier, parsed.data.password);
    if (!result) {
      res.status(401).json({ error: 'Invalid customer credentials. Ask your ISP administrator to activate your portal password.' });
      return;
    }
    res.json(result);
  });

  app.post('/api/auth/customer/provision', requireAuth, requireAdmin, async (req, res) => {
    const parsed = provisionPortalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid customer portal credentials payload.' });
      return;
    }
    const phoneNormalized = normalizeKenyanPhone(parsed.data.phone);
    if (!phoneNormalized) {
      res.status(400).json({ error: 'Use a valid Kenyan phone number (07/01/+254/254).' });
      return;
    }
    await registerOrResetCustomerCredential({
      customerId: parsed.data.customerId,
      tenantId: req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY,
      accountNumber: parsed.data.accountNumber,
      phoneNormalized,
      fullName: parsed.data.fullName,
      email: parsed.data.email || undefined,
      password: parsed.data.password,
    });
    recordAuditLog({
      actorEmail: req.authSession?.email || 'admin',
      actorRole: 'admin',
      action: 'customer.portal.provisioned',
      targetType: 'customer',
      targetId: parsed.data.customerId,
    });
    res.json({ ok: true, accountNumber: parsed.data.accountNumber.toUpperCase() });
  });

  app.post('/api/auth/customer/change-password', requireAuth, authLimiter, async (req, res) => {
    if (req.authSession?.role !== 'customer' || !req.authSession.accountNumber) {
      res.status(400).json({ error: 'Password changes apply to customer credential logins.' });
      return;
    }
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }
    const outcome = await updateCustomerPassword(
      req.authSession.accountNumber,
      parsed.data.currentPassword,
      parsed.data.newPassword
    );
    if (!outcome.ok) {
      res.status(400).json({ error: outcome.error });
      return;
    }
    res.json({ ok: true, message: 'Password updated successfully.' });
  });

  app.post('/api/auth/logout', (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      revokeSession(authHeader.slice(7).trim());
    }
    res.json({ ok: true });
  });

  // --- MikroTik RouterOS Routes (Admin-Only Backend RBAC) ---
  app.get('/api/mikrotik/status', requireAuth, requireAdmin, async (req, res) => {
    res.json(await getMikrotikStatusSnapshotAsync(req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY));
  });

  app.post('/api/mikrotik/test-connection', requireAuth, requireAdmin, async (req, res) => {
    const parsed = mikrotikTestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid router connection parameters.' });
      return;
    }
    const result = await testMikrotikConnection(parsed.data);
    if (isPostgresAuthoritative()) {
      await operationsRepository.recordAuditLog({
        tenantId: req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY,
        actorEmail: req.authSession?.email || 'admin',
        actorRole: req.authSession?.role || 'admin',
        action: 'router.connection.tested',
        targetType: 'router',
        summary: `Tested connection to ${parsed.data.host}`,
        metadata: { host: parsed.data.host, protocol: parsed.data.protocol, connected: result.connected },
      });
    } else {
      recordAuditLog({
        actorEmail: req.authSession?.email || 'admin',
        actorRole: 'admin',
        action: 'router.connection.tested',
        targetType: 'router',
        metadata: { host: parsed.data.host, protocol: parsed.data.protocol, connected: result.connected },
      });
    }
    res.json(result);
  });

  // Read-Only Router Discovery (Rule H: NEVER mutates RouterOS)
  app.get('/api/mikrotik/discovery', requireAuth, requireAdmin, async (_req, res) => {
    const snapshot = await runReadonlyRouterDiscovery();
    res.json(snapshot);
  });

  app.get('/api/mikrotik/topology', requireAuth, requireAdmin, async (req, res) => {
    res.json(await getDownstreamTopologySummaryAsync(req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY));
  });

  // Staged Configuration Plans (propose -> approve -> apply with backup -> rollback)
  app.get('/api/mikrotik/plans', requireAuth, requireAdmin, async (req, res) => {
    res.json(await listRouterPlansAndBackupsAsync(req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY));
  });

  app.post('/api/mikrotik/plans/propose', requireAuth, requireAdmin, async (req, res) => {
    const cfg = await getHotspotConfigAsync(req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY);
    const hostUrl = process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    const title = typeof req.body?.title === 'string' && req.body.title.trim()
      ? req.body.title.trim().slice(0, 100)
      : `Hotspot Policy (${cfg.trialDurationMinutes}m trial · ${cfg.cooldownHours}h cooldown)`;
    const plan = await createProposedHotspotConfigPlan({
      title,
      portalUrl: hostUrl,
      trialMinutes: cfg.trialDurationMinutes,
      trialDownloadMbps: cfg.trialDownloadMbps,
      trialUploadMbps: cfg.trialUploadMbps,
      cooldownHours: cfg.cooldownHours,
      proposedBy: req.authSession?.email || 'admin',
    });
    res.json({ plan });
  });

  app.post('/api/mikrotik/plans/:planId/approve', requireAuth, requireAdmin, async (req, res) => {
    try {
      const plan = await approveRouterConfigPlan(req.params.planId, req.authSession?.email || 'admin');
      res.json({ plan });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to approve plan.' });
    }
  });

  app.post('/api/mikrotik/plans/:planId/apply', requireAuth, requireAdmin, async (req, res) => {
    try {
      const result = await applyApprovedConfigPlan(req.params.planId, req.authSession?.email || 'admin');
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to apply plan.' });
    }
  });

  app.post('/api/mikrotik/plans/:planId/rollback', requireAuth, requireAdmin, async (req, res) => {
    try {
      const plan = await rollbackConfigPlan(req.params.planId, req.authSession?.email || 'admin');
      res.json({ plan });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to roll back plan.' });
    }
  });

  app.post('/api/mikrotik/queue/apply', requireAuth, requireAdmin, async (req, res) => {
    const parsed = queueApplySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid queue rule payload.' });
      return;
    }
    const tenantId = req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    const result = await applySimpleQueueAsync(parsed.data, tenantId);
    if (isPostgresAuthoritative()) {
      await operationsRepository.recordAuditLog({
        tenantId,
        actorEmail: req.authSession?.email || 'admin',
        actorRole: req.authSession?.role || 'admin',
        action: 'router.queue.updated',
        targetType: 'customer',
        targetId: parsed.data.customerId,
        summary: `Queue updated for ${parsed.data.customerName} (${result.entry.rateLimit})`,
        metadata: { rateLimit: result.entry.rateLimit, state: result.entry.state },
      });
    } else {
      recordAuditLog({
        actorEmail: req.authSession?.email || 'admin',
        actorRole: 'admin',
        action: 'router.queue.updated',
        targetType: 'customer',
        targetId: parsed.data.customerId,
        metadata: { rateLimit: result.entry.rateLimit, state: result.entry.state },
      });
    }
    res.json(result);
  });

  app.get('/api/mikrotik/bandwidth/export', requireAuth, requireAdmin, (req, res) => {
    const iface = typeof req.query.interface === 'string' ? req.query.interface.replace(/[^a-zA-Z0-9_-]/g, '') : 'all';
    const csv = generateBandwidthCsv(iface);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="fleitexlink-bandwidth-${iface || 'all'}.csv"`);
    res.send(csv);
  });

  // --- M-Pesa Daraja Payment Routes ---
  app.get('/api/mpesa/status', requireAuth, (_req, res) => {
    res.json(getMpesaConfigStatus());
  });

  app.post('/api/mpesa/stkpush', requireAuth, hotspotLimiter, async (req, res) => {
    const parsed = stkPushSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid phone number, amount, and account number.' });
      return;
    }
    try {
      const result = await initiateMpesaStkPush(parsed.data);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to initiate M-Pesa request.' });
    }
  });

  // Strictly fail-closed & idempotent Safaricom M-Pesa Daraja callback
  app.post('/api/mpesa/callback', callbackLimiter, async (req, res) => {
    const sigHeader = req.get('X-fleitexLink-Signature') || req.get('X-Callback-Signature') || '';
    const urlToken = typeof req.query.token === 'string' ? req.query.token : '';
    const verification = verifyDarajaCallbackRequest({
      rawBody: req.rawBody || JSON.stringify(req.body || {}),
      signatureHeader: sigHeader,
      urlToken,
    });
    if (!verification.valid) {
      recordAuditLog({
        actorEmail: 'mpesa-webhook@unverified',
        actorRole: 'system',
        action: 'mpesa.callback.rejected',
        targetType: 'payment_callback',
        metadata: { reason: verification.reason, method: verification.method },
      });
      res.status(401).json({ ResultCode: 1, ResultDesc: verification.reason });
      return;
    }

    const stkCallback = req.body?.Body?.stkCallback;
    if (!stkCallback || typeof stkCallback.ResultCode !== 'number') {
      res.status(400).json({ ResultCode: 1, ResultDesc: 'Malformed callback payload' });
      return;
    }
    const checkoutRequestId = typeof stkCallback.CheckoutRequestID === 'string' ? stkCallback.CheckoutRequestID : '';
    if (!checkoutRequestId) {
      res.status(400).json({ ResultCode: 1, ResultDesc: 'Missing CheckoutRequestID' });
      return;
    }

    if (stkCallback.ResultCode === 0) {
      // Double-check against Daraja STK Query API when live payments are enabled
      const stkQuery = await queryMpesaStkStatus(checkoutRequestId);
      if (!stkQuery.skipped && !stkQuery.verified) {
        recordAuditLog({
          actorEmail: 'mpesa-webhook@system',
          actorRole: 'system',
          action: 'mpesa.callback.stk_query_failed',
          targetType: 'payment_callback',
          targetId: checkoutRequestId,
          metadata: { reason: stkQuery.reason || 'unconfirmed' },
        });
        res.status(409).json({ ResultCode: 1, ResultDesc: 'Callback could not be confirmed by Daraja STK Query.' });
        return;
      }

      const items = Array.isArray(stkCallback.CallbackMetadata?.Item) ? stkCallback.CallbackMetadata.Item : [];
      const receiptObj = items.find((i: { Name?: string; Value?: unknown }) => i?.Name === 'MpesaReceiptNumber');
      const receipt = receiptObj?.Value ? String(receiptObj.Value) : 'MPESA-OK';
      await completeHotspotCheckoutByIdAsync(checkoutRequestId, receipt, true);
    } else {
      await failHotspotCheckoutByIdAsync(
        checkoutRequestId,
        typeof stkCallback.ResultDesc === 'string' ? stkCallback.ResultDesc : 'Payment cancelled or failed.',
        true
      );
    }
    res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  });

  // --- Public Captive Portal Routes (MikroTik Hotspot Redirect) ---
  app.get('/api/hotspot/portal-info', hotspotLimiter, async (req, res) => {
    const mac = typeof req.query.mac === 'string' ? req.query.mac.slice(0, 32) : '';
    const deviceId = typeof req.query.deviceId === 'string' ? req.query.deviceId.slice(0, 64) : '';
    const config = await getHotspotConfigAsync();
    const eligibility = await checkTrialEligibilityAsync({ macAddress: mac, deviceId });
    res.json({
      config: {
        enabled: config.enabled,
        trialDurationMinutes: config.trialDurationMinutes,
        trialDownloadMbps: config.trialDownloadMbps,
        trialUploadMbps: config.trialUploadMbps,
        cooldownHours: config.cooldownHours,
        requirePhoneVerification: config.requirePhoneVerification,
        businessName: config.businessName,
        welcomeHeadline: config.welcomeHeadline,
        welcomeSubtext: config.welcomeSubtext,
      },
      eligibility,
      packages: await listHotspotPackagesAsync(false),
      mpesaConfigured: getMpesaConfigStatus().configured,
    });
  });

  const hotspotTrialSchema = z.object({
    macAddress: z.string().max(40).optional(),
    deviceId: z.string().max(64).optional(),
    ipAddress: z.string().max(45).optional(),
    phone: z.string().max(20).optional(),
  });

  app.post('/api/hotspot/trial/start', hotspotLimiter, async (req, res) => {
    const parsed = hotspotTrialSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid device identification parameters.' });
      return;
    }
    const result = await startHotspotTrialAsync({
      macAddress: parsed.data.macAddress,
      deviceId: parsed.data.deviceId,
      ipAddress: parsed.data.ipAddress || (typeof req.ip === 'string' ? req.ip : ''),
      phone: parsed.data.phone,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  app.get('/api/hotspot/session/:sessionId', hotspotLimiter, async (req, res) => {
    const sid = req.params.sessionId.replace(/[^a-zA-Z0-9_-]/g, '');
    res.json(await getHotspotSessionStatusAsync(sid));
  });

  const hotspotCheckoutSchema = z.object({
    packageId: z.string().min(1).max(128),
    phone: z.string().min(9).max(20),
    macAddress: z.string().max(40).optional(),
    deviceId: z.string().max(64).optional(),
    ipAddress: z.string().max(45).optional(),
  });

  app.post('/api/hotspot/checkout', hotspotLimiter, async (req, res) => {
    const parsed = hotspotCheckoutSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Select a valid package and Safaricom M-Pesa phone number.' });
      return;
    }
    try {
      const checkout = await initiateHotspotCheckoutAsync({
        packageId: parsed.data.packageId,
        phone: parsed.data.phone,
        macAddress: parsed.data.macAddress,
        deviceId: parsed.data.deviceId,
        ipAddress: parsed.data.ipAddress || (typeof req.ip === 'string' ? req.ip : ''),
      });
      res.json({ checkout });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to start M-Pesa checkout.' });
    }
  });

  app.get('/api/hotspot/checkout/:checkoutRequestId', hotspotLimiter, async (req, res) => {
    const cid = req.params.checkoutRequestId.replace(/[^a-zA-Z0-9_-]/g, '');
    res.json(await getHotspotCheckoutAsync(cid));
  });

  // --- Admin Hotspot Configuration, Trial History & Billing Engine ---
  app.get('/api/admin/hotspot/overview', requireAuth, requireAdmin, async (req, res) => {
    const tenantId = req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    const hostUrl = process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    res.json({
      config: await getHotspotConfigAsync(tenantId),
      packages: await listHotspotPackagesAsync(true, tenantId),
      sessions: await listHotspotSessionsAsync(tenantId),
      trialHistory: await listTrialHistoryAsync(80, tenantId),
      activationQueue: await listActivationQueueAsync(tenantId),
      mikrotikScript: buildMikrotikHotspotScript(hostUrl),
      mpesa: getMpesaConfigStatus(),
    });
  });

  app.get('/api/admin/billing/overview', requireAuth, requireAdmin, async (req, res) => {
    const tenantId = req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    if (isPostgresAuthoritative()) {
      const [payments, paymentCallbacks, invoices, subscriptions, bandwidthProfiles, activationQueue, auditLogs, networkEvents, notifications] =
        await Promise.all([
          legacyRepository.listPayments(tenantId, { limit: 60 }),
          legacyRepository.listPaymentCallbacks(tenantId, 60),
          legacyRepository.listInvoices(tenantId, 60),
          legacyRepository.listSubscriptions(tenantId, 60),
          legacyRepository.listBandwidthProfiles(tenantId),
          listActivationQueueAsync(tenantId),
          listAuditLogsAsync(60, tenantId),
          listNetworkEventsAsync(60, tenantId),
          listNotificationsAsync(40, tenantId),
        ]);
      res.json({
        payments,
        paymentCallbacks,
        invoices,
        subscriptions,
        bandwidthProfiles,
        activationQueue,
        auditLogs,
        networkEvents,
        notifications,
      });
      return;
    }
    const db = getBillingStateReadonly();
    res.json({
      payments: db.payments.slice(0, 60),
      paymentCallbacks: db.paymentCallbacks.slice(0, 60),
      invoices: db.invoices.slice(0, 60),
      subscriptions: db.subscriptions.slice(0, 60),
      bandwidthProfiles: db.bandwidthProfiles,
      activationQueue: await listActivationQueueAsync(tenantId),
      auditLogs: await listAuditLogsAsync(60, tenantId),
      networkEvents: await listNetworkEventsAsync(60, tenantId),
      notifications: listNotifications(40),
    });
  });

  app.get('/api/admin/activation-queue', requireAuth, requireAdmin, async (req, res) => {
    res.json({ items: await listActivationQueueAsync(req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY) });
  });

  app.post('/api/admin/activation-queue/retry', requireAuth, requireAdmin, async (req, res) => {
    const result = await retryPendingActivationQueue(req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY);
    res.json(result);
  });

  app.post('/api/admin/activation-queue/:queueId/retry', requireAuth, requireAdmin, async (req, res) => {
    const qid = req.params.queueId.replace(/[^a-zA-Z0-9_-]/g, '');
    const result = await processActivationQueueItem(qid, req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY);
    res.json(result);
  });

  const hotspotConfigSchema = z.object({
    enabled: z.boolean().optional(),
    trialDurationMinutes: z.coerce.number().int().min(1).max(180).optional(),
    trialDownloadMbps: z.coerce.number().min(1).max(500).optional(),
    trialUploadMbps: z.coerce.number().min(1).max(500).optional(),
    cooldownHours: z.coerce.number().int().min(0).max(8760).optional(),
    requirePhoneVerification: z.boolean().optional(),
    maxConcurrentTrials: z.coerce.number().int().min(1).max(5000).optional(),
    renewalPolicy: z.enum(['extend_remaining', 'replace_reset']).optional(),
    retainValidityOnDisconnect: z.boolean().optional(),
    macRandomizationPolicy: z.enum(['flag_only', 'require_phone_if_random']).optional(),
    businessName: z.string().min(2).max(80).optional(),
    welcomeHeadline: z.string().min(4).max(140).optional(),
    welcomeSubtext: z.string().min(4).max(260).optional(),
  });

  app.put('/api/admin/hotspot/config', requireAuth, requireAdmin, async (req, res) => {
    const parsed = hotspotConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid hotspot configuration values.' });
      return;
    }
    const tenantId = req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    const hostUrl = process.env.APP_URL || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    const updated = await updateHotspotConfigAsync(parsed.data, tenantId);
    if (isPostgresAuthoritative()) {
      await operationsRepository.recordAuditLog({
        tenantId,
        actorEmail: req.authSession?.email || 'admin',
        actorRole: req.authSession?.role || 'admin',
        action: 'hotspot.config.updated',
        targetType: 'hotspot_config',
        summary: `Updated hotspot policy (${updated.trialDurationMinutes}m trial, ${updated.cooldownHours}h cooldown).`,
        metadata: {
          trialDurationMinutes: updated.trialDurationMinutes,
          cooldownHours: updated.cooldownHours,
          renewalPolicy: updated.renewalPolicy,
        },
      });
    } else {
      recordAuditLog({
        actorEmail: req.authSession?.email || 'admin',
        actorRole: 'admin',
        action: 'hotspot.config.updated',
        targetType: 'hotspot_config',
        metadata: {
          trialDurationMinutes: updated.trialDurationMinutes,
          cooldownHours: updated.cooldownHours,
          renewalPolicy: updated.renewalPolicy,
        },
      });
    }
    res.json({
      config: updated,
      mikrotikScript: buildMikrotikHotspotScript(hostUrl),
    });
  });

  const hotspotSyncPackagesSchema = z.object({
    packages: z.array(
      z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(80),
        priceKes: z.coerce.number().min(0).max(1000000),
        downloadMbps: z.coerce.number().min(1).max(10000),
        uploadMbps: z.coerce.number().min(1).max(10000),
        billingCycle: z.enum(['hourly', 'daily', 'weekly', 'monthly', 'custom']),
        durationMinutes: z.coerce.number().min(1).max(527040),
        durationLabel: z.string().min(1).max(40),
        dataAllowanceGb: z.coerce.number().min(0).max(100000),
        description: z.string().max(320),
        available: z.boolean(),
      })
    ).max(100),
  });

  app.post('/api/admin/hotspot/packages/sync', requireAuth, requireAdmin, async (req, res) => {
    const parsed = hotspotSyncPackagesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid hotspot packages sync payload.' });
      return;
    }
    const tenantId = req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    const count = await syncHotspotPackagesFromAdminAsync(
      parsed.data.packages,
      tenantId,
      req.authSession?.userId || 'admin'
    );
    res.json({ ok: true, count });
  });

  app.post('/api/admin/hotspot/session/:sessionId/terminate', requireAuth, requireAdmin, async (req, res) => {
    const sid = req.params.sessionId.replace(/[^a-zA-Z0-9_-]/g, '');
    const tenantId = req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    const terminated = await terminateHotspotSessionAsync(sid, 'Terminated by administrator.', tenantId);
    if (!terminated) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    if (isPostgresAuthoritative()) {
      await operationsRepository.recordAuditLog({
        tenantId,
        actorEmail: req.authSession?.email || 'admin',
        actorRole: req.authSession?.role || 'admin',
        action: 'hotspot.session.terminated',
        targetType: 'hotspot_session',
        targetId: sid,
        summary: `Terminated hotspot session ${sid}.`,
      });
    } else {
      recordAuditLog({
        actorEmail: req.authSession?.email || 'admin',
        actorRole: 'admin',
        action: 'hotspot.session.terminated',
        targetType: 'hotspot_session',
        targetId: sid,
      });
    }
    res.json({ session: terminated });
  });

  // Admin-only preview trigger to verify post-payment activation path without waiting for Safaricom sandbox webhook
  app.post('/api/admin/hotspot/checkout/:checkoutRequestId/confirm-preview', requireAuth, requireAdmin, async (req, res) => {
    const cid = req.params.checkoutRequestId.replace(/[^a-zA-Z0-9_-]/g, '');
    const tenantId = req.authSession?.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
    const existing = await getHotspotCheckoutAsync(cid, tenantId);
    if (!existing.checkout || existing.checkout.mode !== 'sandbox_unconfigured') {
      res.status(400).json({ error: 'Preview confirmation is only allowed for unconfigured sandbox checkouts.' });
      return;
    }
    const result = await completeHotspotCheckoutByIdAsync(cid, 'SANDBOX-PREVIEW', true, tenantId);
    res.json(result);
  });

  // Serve frontend (Vite middleware in dev, dist/ static in prod)
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  return app;
}

// Local Node.js development / traditional server entry point.
// Vercel imports createServer() from api/index.ts and invokes the Express app
// as a serverless handler, so it must never open its own listening socket there.
if (process.env.VERCEL !== '1') {
  createServer()
    .then((app) => {
      const httpServer = app.listen(PORT, '0.0.0.0', () => {
        console.log(`fleitexLink server listening on http://localhost:${PORT} (storageMode=${getStorageMode()})`);
      });

      let closing = false;
      const shutdown = (signal: string) => {
        if (closing) return;
        closing = true;
        console.log(`[shutdown] Received ${signal}; closing HTTP server and PostgreSQL pool...`);
        httpServer.close(async () => {
          await closePostgresPool();
          process.exit(0);
        });
        setTimeout(() => process.exit(1), 10_000).unref();
      };
      process.on('SIGTERM', () => shutdown('SIGTERM'));
      process.on('SIGINT', () => shutdown('SIGINT'));
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}
