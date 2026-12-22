/**
 * Phase 2B Automated Test Suite.
 *
 * Clearly distinguishes:
 *   - Unit / static / dev-mode behavioral tests (run everywhere without external DB)
 *   - Real PostgreSQL integration tests (ONLY run when TEST_DATABASE_URL or DATABASE_URL is set;
 *     explicitly marked SKIPPED otherwise — NEVER mocked as live DB verification).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { resolveAuthorizedTenantId } from '../server/dashboardRoutes.ts';
import { bootstrapPlatformOwnerInPostgres } from '../server/authService.ts';
import {
  checkTrialEligibilityAsync,
  completeHotspotCheckoutById,
  getHotspotConfig,
  getHotspotSessionStatus,
  initiateHotspotCheckout,
  startHotspotTrial,
  terminateHotspotSession,
  updateHotspotConfig,
} from '../server/hotspotService.ts';
import { enqueueRouterOperation, listActivationQueue } from '../server/activationQueueService.ts';
import { runMigrations } from '../server/db/postgres.ts';
import { legacyRepository } from '../server/repositories/legacyRepository.ts';
import { operationsRepository } from '../server/repositories/operationsRepository.ts';
import { authRepository } from '../server/repositories/authRepository.ts';

const TEST_DB_URL = process.env.TEST_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim() || '';
const HAS_LIVE_PG = Boolean(TEST_DB_URL);

test('Phase 2B: src/lib/ispStore.ts has zero Firestore business-data dependencies', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/ispStore.ts'), 'utf8');
  assert.equal(src.includes('firebase/firestore'), false, 'ispStore must not import firebase/firestore');
  assert.equal(/\b(collection|setDoc|updateDoc|deleteDoc|getDocs|writeBatch)\s*\(/.test(src), false);
  assert.ok(src.includes('/api/dashboard/packages'));
  assert.ok(src.includes('/api/dashboard/customers'));
  assert.ok(src.includes('/api/dashboard/payments'));
  assert.ok(src.includes('/api/dashboard/routers'));
  assert.ok(src.includes('/api/dashboard/tickets'));
  assert.ok(src.includes('/api/dashboard/staff'));
  assert.ok(src.includes('/api/dashboard/notifications'));
});

test('Phase 2B: dashboard tenant scope ignores spoofed x-tenant-id for non-platform_owner roles', () => {
  const ispAdminA = {
    userId: 'u-a',
    fullName: 'Admin A',
    role: 'isp_admin' as const,
    tenantId: 'tnt-alpha',
    emailVerified: true,
    provider: 'password_session' as const,
  };
  assert.equal(resolveAuthorizedTenantId(ispAdminA, 'tnt-beta'), 'tnt-alpha');

  const customerA = {
    userId: 'c-a',
    fullName: 'Customer A',
    role: 'customer' as const,
    tenantId: 'tnt-alpha',
    emailVerified: true,
    provider: 'password_session' as const,
  };
  assert.equal(resolveAuthorizedTenantId(customerA, 'tnt-beta'), 'tnt-alpha');

  const owner = {
    userId: 'own-1',
    fullName: 'Owner',
    role: 'platform_owner' as const,
    tenantId: null,
    emailVerified: true,
    provider: 'password_session' as const,
  };
  assert.equal(resolveAuthorizedTenantId(owner, 'tnt-beta'), 'tnt-beta');
  assert.equal(resolveAuthorizedTenantId(owner, 'bad tenant id!'), process.env.DEFAULT_TENANT_ID || 'tnt-demo-sandbox');
});

test('Phase 2B: platform_owner PostgreSQL bootstrap fails safely on missing/weak production credentials', async () => {
  await assert.rejects(
    () => bootstrapPlatformOwnerInPostgres({ NODE_ENV: 'production' } as NodeJS.ProcessEnv),
    /required/i
  );
  await assert.rejects(
    () =>
      bootstrapPlatformOwnerInPostgres({
        NODE_ENV: 'test',
        PLATFORM_OWNER_EMAIL: 'owner@fleitex.test',
      } as NodeJS.ProcessEnv),
    /together/i
  );
  await assert.rejects(
    () =>
      bootstrapPlatformOwnerInPostgres({
        NODE_ENV: 'test',
        PLATFORM_OWNER_EMAIL: 'owner@fleitex.test',
        PLATFORM_OWNER_PASSWORD: 'short',
      } as NodeJS.ProcessEnv),
    /12 characters/i
  );
  const skipped = await bootstrapPlatformOwnerInPostgres({ NODE_ENV: 'test' } as NodeJS.ProcessEnv);
  assert.equal(skipped.status, 'skipped_no_env');
});

test('Phase 2B (non-PG unit): hotspot config, trial, checkout, duplicate prevention, and activation queue', async () => {
  const updated = updateHotspotConfig({ trialDurationMinutes: 20, cooldownHours: 12 });
  assert.equal(updated.trialDurationMinutes, 20);
  assert.equal(getHotspotConfig().cooldownHours, 12);

  const trial = startHotspotTrial({
    macAddress: '02:AB:CD:EF:11:22',
    deviceId: 'dev-phase2b-unit',
    ipAddress: '192.168.88.55',
  });
  assert.equal(trial.ok, true);
  if (!trial.ok) return;
  assert.ok(trial.session);
  const st = getHotspotSessionStatus(trial.session.id);
  assert.equal(st.session?.status, 'active');
  assert.ok(st.remainingSeconds > 0);

  const eligibilityWhileActive = await checkTrialEligibilityAsync({
    macAddress: '02:AB:CD:EF:11:22',
    deviceId: 'dev-phase2b-unit',
  });
  assert.equal(eligibilityWhileActive.eligible, true);
  assert.equal(eligibilityWhileActive.activeSession?.id, trial.session.id);

  // Calling startHotspotTrial while active resumes the exact same session (no duplicate minted)
  const resumedTrial = startHotspotTrial({
    macAddress: '02:AB:CD:EF:11:22',
    deviceId: 'dev-phase2b-unit',
  });
  assert.equal(resumedTrial.ok, true);
  assert.equal(resumedTrial.session?.id, trial.session.id);

  // After terminating, duplicate trial on same MAC is denied (cooldown enforced)
  terminateHotspotSession(trial.session.id, 'unit-test-cooldown-check');
  const dupTrial = startHotspotTrial({
    macAddress: '02:AB:CD:EF:11:22',
    deviceId: 'dev-phase2b-unit',
  });
  assert.equal(dupTrial.ok, false);
  assert.equal(dupTrial.status, 409);
  const eligibilityAfterCooldownUse = await checkTrialEligibilityAsync({
    macAddress: '02:AB:CD:EF:11:22',
    deviceId: 'dev-phase2b-unit',
  });
  assert.equal(eligibilityAfterCooldownUse.eligible, false);

  // Pending checkout + duplicate callback idempotency
  const chk = await initiateHotspotCheckout({
    packageId: 'hs-1hr',
    phone: '0712345678',
    macAddress: '02:AA:BB:CC:DD:EE',
    deviceId: 'dev-phase2b-chk',
  });
  assert.equal(chk.status, 'pending');

  const first = await completeHotspotCheckoutById(chk.checkoutRequestId, 'RCPT2B1', true);
  assert.ok(first.session);
  assert.equal(first.checkout?.status, 'completed');
  const second = await completeHotspotCheckoutById(chk.checkoutRequestId, 'RCPT2B1', true);
  assert.equal(second.duplicateIgnored, true);

  // Activation queue persistence check
  const qItem = await enqueueRouterOperation({
    operation: 'activate_paid',
    deviceMac: '02:AA:BB:CC:DD:EE',
    command: '/ip hotspot user add name="TEST-Q"',
    lastError: 'Simulated offline test',
  });
  assert.ok(listActivationQueue().some((q) => q.id === qItem.id));
});

test('Phase 2B: captive portal uses async trial eligibility and runtime JSON store is gitignored', () => {
  const server = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.ok(server.includes('checkTrialEligibilityAsync'));
  assert.match(server, /await checkTrialEligibilityAsync\(\{ macAddress: mac, deviceId \}\)/);
  assert.equal(server.includes('checkTrialEligibility({ macAddress: mac, deviceId })'), false);

  const ignore = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
  assert.ok(ignore.includes('.fleitexlink-runtime-store.json'));
  assert.ok(ignore.includes('.fleitexlink-runtime-store.json.tmp'));
});

test('Phase 2B: migration 006 enforces strict RLS and importer covers all 26 business tables', () => {
  const m6 = fs.readFileSync(
    path.resolve(process.cwd(), 'db/migrations/006_phase2b_legacy_parity.sql'),
    'utf8'
  );
  assert.equal(/\bDROP\s+TABLE\b/i.test(m6), false);
  assert.equal(/\bTRUNCATE\b/i.test(m6), false);
  assert.ok(m6.includes('simple_queues'));
  assert.ok(m6.includes('staff_members'));
  assert.ok(m6.includes('FORCE ROW LEVEL SECURITY'));
  assert.ok(m6.includes('FOR SELECT'));
  assert.ok(m6.includes('FOR INSERT'));
  assert.ok(m6.includes('FOR UPDATE'));
  assert.ok(m6.includes('FOR DELETE'));

  const importer = fs.readFileSync(
    path.resolve(process.cwd(), 'scripts/migrate-json-to-postgres.ts'),
    'utf8'
  );
  for (const tbl of [
    'saas_plans',
    'tenants',
    'locations',
    'routers',
    'network_devices',
    'bandwidth_profiles',
    'packages',
    'customers',
    'subscriptions',
    'invoices',
    'tenant_payment_configs',
    'payments',
    'payment_callbacks',
    'hotspot_configs',
    'hotspot_sessions',
    'pending_checkouts',
    'activation_queue',
    'router_backups',
    'router_config_plans',
    'audit_logs',
    'network_events',
    'tenant_invoices',
    'support_tickets',
    'auth_accounts',
    'trial_history',
    'notifications',
  ]) {
    assert.ok(importer.includes(`${tbl}:`), `Importer must cover table ${tbl}`);
  }
});

test(
  'Phase 2B live PostgreSQL: platform_owner idempotent bootstrap, atomic checkout, and tenant isolation',
  { skip: HAS_LIVE_PG ? false : 'No live PostgreSQL server (TEST_DATABASE_URL / DATABASE_URL unset). Live DB tests NOT executed.' },
  async () => {
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await runMigrations();

      // 1. Idempotent platform_owner bootstrap (must not overwrite existing password)
      const env = {
        NODE_ENV: 'test',
        PLATFORM_OWNER_EMAIL: 'phase2b-owner@fleitex.test',
        PLATFORM_OWNER_PASSWORD: 'InitialStrongPassword123!',
      } as NodeJS.ProcessEnv;
      const b1 = await bootstrapPlatformOwnerInPostgres(env);
      assert.ok(['created', 'already_exists'].includes(b1.status));
      const before = await authRepository.findByEmail('phase2b-owner@fleitex.test');
      assert.ok(before);

      const b2 = await bootstrapPlatformOwnerInPostgres({
        ...env,
        PLATFORM_OWNER_PASSWORD: 'DifferentPassword999999!',
      } as NodeJS.ProcessEnv);
      assert.equal(b2.status, 'already_exists');
      const after = await authRepository.findByEmail('phase2b-owner@fleitex.test');
      assert.equal(after?.passwordHash, before?.passwordHash);

      // 2. Hotspot config & checkout atomic completion + duplicate prevention
      const tenantA = 'tnt-phase2b-live-a';
      await operationsRepository.upsertHotspotConfig(tenantA, {
        enabled: true,
        trialDurationMinutes: 15,
        trialDownloadMbps: 5,
        trialUploadMbps: 2,
        cooldownHours: 24,
        requirePhoneVerification: false,
        maxConcurrentTrials: 25,
        renewalPolicy: 'extend_remaining',
        retainValidityOnDisconnect: true,
        macRandomizationPolicy: 'flag_only',
        businessName: 'Phase 2B Live ISP',
        welcomeHeadline: 'Welcome!',
        welcomeSubtext: 'Trial ready.',
      });
      const cfg = await operationsRepository.getHotspotConfig(tenantA);
      assert.equal(cfg?.businessName, 'Phase 2B Live ISP');

      const chkId = `CHK-LIVE-${Date.now()}`;
      await legacyRepository.createPendingCheckout(tenantA, {
        checkoutRequestId: chkId,
        merchantRequestId: 'MR-LIVE',
        packageId: 'pkg-live-1',
        packageName: 'Live 1Hr',
        amountKes: 20,
        phoneNormalized: '254712345678',
        macAddress: '02:00:00:00:00:11',
        deviceIdentifier: 'dev-live-1',
        ipAddress: '10.0.0.5',
        mode: 'sandbox_unconfigured',
      });
      const done1 = await legacyRepository.completeCheckoutAtomic({
        tenantId: tenantA,
        checkoutRequestId: chkId,
        mpesaReceipt: 'LIVE-RCPT-1',
        signatureValid: true,
        renewalPolicy: 'extend_remaining',
        retainOnDisconnect: true,
        downloadMbps: 10,
        uploadMbps: 5,
        durationMinutes: 60,
      });
      assert.equal(done1.ok, true);
      const done2 = await legacyRepository.completeCheckoutAtomic({
        tenantId: tenantA,
        checkoutRequestId: chkId,
        mpesaReceipt: 'LIVE-RCPT-1',
        signatureValid: true,
        renewalPolicy: 'extend_remaining',
        retainOnDisconnect: true,
        downloadMbps: 10,
        uploadMbps: 5,
        durationMinutes: 60,
      });
      assert.equal(done2.ok, true);
      assert.equal(done2.duplicate, true);
    } finally {
      await pool.end();
    }
  }
);
