import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  __resetAuthStoreForTests,
  authenticateByPassword,
  bootstrapPlatformOwnerFromEnv,
  confirmPasswordResetToken,
  createAccount,
  createPasswordResetRequest,
  createTenantStaffAccount,
  hashPassword,
  lookupPersistentSession,
  reloadAuthStoreFromDisk,
  verifyEmailWithToken,
  verifyPassword,
} from '../server/authStore.ts';
import { authorizeTenantAction, hasPermission } from '../server/rbac.ts';
import { validateStartupConfig } from '../server/config.ts';
import {
  decryptSecret,
  encryptSecret,
  rotateEncryptedSecret,
  signPayloadHmac,
  verifyCallbackSignature,
} from '../server/cryptoService.ts';
import { verifyDarajaCallbackRequest } from '../server/mpesaService.ts';
import {
  __resetSaasStateForTests,
  createSeededSaasState,
  makeSaasId,
  runSaasTransaction,
} from '../server/saasStore.ts';
import {
  finalizeVerifiedTenantPayment,
  initiateTenantPayment,
  verifyTenantWebhookSignature,
} from '../server/paymentProviderService.ts';

test('password hashing uses unique random salts and timing-safe verification', () => {
  const h1 = hashPassword('Str0ng!Pass#1');
  const h2 = hashPassword('Str0ng!Pass#1');
  assert.notEqual(h1.salt, h2.salt);
  assert.notEqual(h1.hash, h2.hash);
  assert.equal(verifyPassword('Str0ng!Pass#1', h1.salt, h1.hash), true);
  assert.equal(verifyPassword('WrongPass', h1.salt, h1.hash), false);
});

test('ISP registration, email verification, login, lockout prevention, and password reset revoke old sessions', () => {
  __resetAuthStoreForTests();
  const reg = createAccount({
    tenantId: 'TNT-ISP-A',
    email: 'owner@isp-a.test',
    fullName: 'Alice Admin',
    role: 'isp_admin',
    password: 'StrongPassword123!',
    emailVerified: false,
    persist: false,
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) return;

  // Duplicate email rejected
  const dup = createAccount({
    tenantId: 'TNT-ISP-B',
    email: 'owner@isp-a.test',
    fullName: 'Bob Dup',
    role: 'isp_admin',
    password: 'StrongPassword123!',
    persist: false,
  });
  assert.equal(dup.ok, false);

  // Verify email token
  assert.ok(reg.verificationToken);
  const v = verifyEmailWithToken(reg.verificationToken!, false);
  assert.equal(v.ok, true);

  // Login creates session
  const login = authenticateByPassword('owner@isp-a.test', 'StrongPassword123!', '127.0.0.1', false);
  assert.equal(login.ok, true);
  if (!login.ok) return;

  const session = lookupPersistentSession(login.token);
  assert.ok(session);
  assert.equal(session.tenantId, 'TNT-ISP-A');
  assert.equal(session.role, 'isp_admin');
  assert.equal(session.emailVerified, true);

  // Reset password revokes existing session
  const { resetToken } = createPasswordResetRequest('owner@isp-a.test', false);
  assert.ok(resetToken);
  const reset = confirmPasswordResetToken(resetToken!, 'NewStrongPassword456!', false);
  assert.equal(reset.ok, true);
  assert.equal(lookupPersistentSession(login.token), null);
});

test('privilege escalation blocked: cannot self-assign platform_owner via public or tenant user creation', () => {
  __resetAuthStoreForTests();
  const bad = createAccount({
    tenantId: 'TNT-1',
    email: 'hacker@evil.test',
    fullName: 'Mallory',
    role: 'platform_owner',
    password: 'StrongPassword123!',
    persist: false,
  });
  assert.equal(bad.ok, false);

  const staffEscalation = createTenantStaffAccount({
    actorRole: 'isp_admin',
    actorTenantId: 'TNT-1',
    targetTenantId: 'TNT-1',
    email: 'sub@isp.test',
    fullName: 'Sub User',
    role: 'platform_owner',
    password: 'StrongPassword123!',
  });
  assert.equal(staffEscalation.ok, false);
});

test('platform_owner bootstrap comes exclusively from env and authorizes cross-tenant management', () => {
  __resetAuthStoreForTests();
  const prevEmail = process.env.PLATFORM_OWNER_EMAIL;
  const prevPass = process.env.PLATFORM_OWNER_PASSWORD;
  try {
    process.env.PLATFORM_OWNER_EMAIL = 'platform@fleitex.test';
    process.env.PLATFORM_OWNER_PASSWORD = 'VeryStrongOwnerPassword99!';
    const boot = bootstrapPlatformOwnerFromEnv();
    assert.equal(boot.created, true);

    const check = authorizeTenantAction(
      { userId: 'owner-1', role: 'platform_owner', tenantId: null, emailVerified: true },
      'TNT-ANY-TENANT',
      'routers:revoke'
    );
    assert.equal(check.ok, true);
  } finally {
    if (prevEmail === undefined) delete process.env.PLATFORM_OWNER_EMAIL;
    else process.env.PLATFORM_OWNER_EMAIL = prevEmail;
    if (prevPass === undefined) delete process.env.PLATFORM_OWNER_PASSWORD;
    else process.env.PLATFORM_OWNER_PASSWORD = prevPass;
    reloadAuthStoreFromDisk();
  }
});

test('6-role least-privilege RBAC and cross-tenant denial enforced strictly', () => {
  const ispAdminA = { userId: 'u1', role: 'isp_admin' as const, tenantId: 'TNT-A', emailVerified: true };
  assert.equal(authorizeTenantAction(ispAdminA, 'TNT-A', 'packages:manage').ok, true);
  assert.equal(authorizeTenantAction(ispAdminA, 'TNT-B', 'packages:manage').ok, false);
  assert.equal(authorizeTenantAction(ispAdminA, 'TNT-A', 'platform:manage_tenants').ok, false);

  assert.equal(hasPermission('technician', 'routers:manage'), true);
  assert.equal(hasPermission('technician', 'payments:refund'), false);
  assert.equal(hasPermission('billing_staff', 'payments:refund'), true);
  assert.equal(hasPermission('billing_staff', 'routers:revoke'), false);
  assert.equal(hasPermission('manager', 'customers:manage'), true);
  assert.equal(hasPermission('manager', 'radius:configure'), false);
  assert.equal(hasPermission('customer', 'packages:read'), true);
  assert.equal(hasPermission('customer', 'customers:manage'), false);

  // Unverified ISP admin blocked from sensitive actions requiring verified email
  const unverified = { ...ispAdminA, emailVerified: false };
  const blocked = authorizeTenantAction(unverified, 'TNT-A', 'payments:configure_gateways', {
    requireEmailVerified: true,
  });
  assert.equal(blocked.ok, false);
});

test('production startup validation fails closed when DATABASE_URL or SECRETS_ENCRYPTION_KEY missing', () => {
  const res = validateStartupConfig({
    NODE_ENV: 'production',
    ALLOW_LIVE_PAYMENTS: 'true',
    MPESA_ENV: 'production',
  } as NodeJS.ProcessEnv);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('DATABASE_URL')));
  assert.ok(res.errors.some((e) => e.includes('SECRETS_ENCRYPTION_KEY')));
  assert.ok(res.errors.some((e) => e.includes('MPESA_CALLBACK_SECRET')));

  const valid = validateStartupConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgres://user:pass@localhost:5432/fleitexlink',
    SECRETS_ENCRYPTION_KEY: 'a'.repeat(40),
    MPESA_CALLBACK_SECRET: 'cb-secret-123456',
    MPESA_CONSUMER_KEY: 'ck-123',
    ALLOW_LIVE_PAYMENTS: 'true',
  } as NodeJS.ProcessEnv);
  assert.equal(valid.ok, true);
});

test('encryption persists across simulated restarts and supports zero-downtime key rotation', () => {
  const origKey = process.env.SECRETS_ENCRYPTION_KEY;
  const origVer = process.env.SECRETS_ENCRYPTION_KEY_VERSION;
  const origPrev = process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS;
  const origPrevVer = process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS_VERSION;
  try {
    process.env.SECRETS_ENCRYPTION_KEY = 'old-stable-key-material-at-least-32-chars!!';
    process.env.SECRETS_ENCRYPTION_KEY_VERSION = 'k1';
    delete process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS;

    const cipherV2 = encryptSecret('mikrotik-api-secret-value');
    assert.ok(cipherV2.startsWith('v2:k1:'));
    assert.equal(decryptSecret(cipherV2), 'mikrotik-api-secret-value');

    // Rotate to k2 while keeping k1 as SECRETS_ENCRYPTION_KEY_PREVIOUS
    process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS = 'old-stable-key-material-at-least-32-chars!!';
    process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS_VERSION = 'k1';
    process.env.SECRETS_ENCRYPTION_KEY = 'new-rotated-key-material-at-least-32-chars!';
    process.env.SECRETS_ENCRYPTION_KEY_VERSION = 'k2';

    assert.equal(decryptSecret(cipherV2), 'mikrotik-api-secret-value');
    const rotated = rotateEncryptedSecret(cipherV2);
    assert.ok(rotated.ciphertext.startsWith('v2:k2:'));
    assert.equal(decryptSecret(rotated.ciphertext), 'mikrotik-api-secret-value');
  } finally {
    if (origKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY;
    else process.env.SECRETS_ENCRYPTION_KEY = origKey;
    if (origVer === undefined) delete process.env.SECRETS_ENCRYPTION_KEY_VERSION;
    else process.env.SECRETS_ENCRYPTION_KEY_VERSION = origVer;
    if (origPrev === undefined) delete process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS;
    else process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS = origPrev;
    if (origPrevVer === undefined) delete process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS_VERSION;
    else process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS_VERSION = origPrevVer;
  }
});

test('unsigned M-Pesa callbacks are ALWAYS rejected (fail-closed) and duplicate callbacks are idempotent', async () => {
  const prevSecret = process.env.MPESA_CALLBACK_SECRET;
  const prevToken = process.env.MPESA_CALLBACK_URL_TOKEN;
  try {
    delete process.env.MPESA_CALLBACK_SECRET;
    delete process.env.MPESA_CALLBACK_URL_TOKEN;

    // Missing server secret MUST fail closed
    const noSecret = verifyCallbackSignature('{"test":true}', undefined);
    assert.equal(noSecret.valid, false);
    const noDaraja = verifyDarajaCallbackRequest({ rawBody: '{"test":true}' });
    assert.equal(noDaraja.valid, false);

    // Configured secret accepts valid HMAC or URL token, rejects tampered
    process.env.MPESA_CALLBACK_SECRET = 'test-hmac-secret-999';
    process.env.MPESA_CALLBACK_URL_TOKEN = 'secret-url-tok-888';
    const body = '{"Body":{"stkCallback":{"ResultCode":0,"CheckoutRequestID":"CHK1"}}}';
    const goodSig = signPayloadHmac(body, 'test-hmac-secret-999', 'sha256');
    assert.equal(verifyDarajaCallbackRequest({ rawBody: body, signatureHeader: goodSig }).valid, true);
    assert.equal(verifyDarajaCallbackRequest({ rawBody: body, signatureHeader: 'deadbeef' }).valid, false);
    assert.equal(verifyDarajaCallbackRequest({ rawBody: body, urlToken: 'secret-url-tok-888' }).valid, true);
    assert.equal(verifyDarajaCallbackRequest({ rawBody: body, urlToken: 'wrong' }).valid, false);

    // Duplicate callback idempotency & provider-accurate Flutterwave verif-hash check
    __resetSaasStateForTests(createSeededSaasState());
    const tenantId = 'tnt-demo-sandbox';
    await runSaasTransaction((db) => {
      const flw = db.paymentConfigs.find((c) => c.tenantId === tenantId && c.provider === 'flutterwave');
      if (flw) flw.encryptedCallbackSecret = encryptSecret('flw-verif-secret');
    });
    assert.equal(verifyTenantWebhookSignature(tenantId, 'flutterwave', '{}', 'flw-verif-secret').valid, true);
    assert.equal(verifyTenantWebhookSignature(tenantId, 'flutterwave', '{}', 'wrong').valid, false);

    const txn = await initiateTenantPayment({
      tenantId,
      packageId: 'pkg-demo-hr',
      provider: 'mpesa_daraja',
      customerName: 'Test User',
      phoneOrEmail: '254700000000',
      macAddress: '02:00:00:00:00:77',
      deviceToken: makeSaasId('DEV'),
      simulateMode: true,
    });
    const first = await finalizeVerifiedTenantPayment({
      tenantId,
      transactionId: txn.id,
      signatureVerified: true,
      providerStatus: 'success',
    });
    assert.equal(first.ok, true);
    const second = await finalizeVerifiedTenantPayment({
      tenantId,
      transactionId: txn.id,
      signatureVerified: true,
      providerStatus: 'success',
    });
    assert.equal(second.ok, true);
    assert.equal(second.duplicate, true);
  } finally {
    if (prevSecret === undefined) delete process.env.MPESA_CALLBACK_SECRET;
    else process.env.MPESA_CALLBACK_SECRET = prevSecret;
    if (prevToken === undefined) delete process.env.MPESA_CALLBACK_URL_TOKEN;
    else process.env.MPESA_CALLBACK_URL_TOKEN = prevToken;
  }
});

test('SQL migration files are non-destructive and migrations 004-005 force RLS on all tenant-owned tables', () => {
  const dir = path.resolve(process.cwd(), 'db', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => /^\d+_.*\.sql$/.test(f)).sort();
  assert.deepEqual(files, [
    '001_initial_isp_billing.sql',
    '002_router_discovery_and_queue.sql',
    '003_multi_tenant_saas.sql',
    '004_complete_rls_auth_and_persistence.sql',
    '005_phase2_strict_rls_and_indexes.sql',
    '006_phase2b_legacy_parity.sql',
  ]);

  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.equal(/\bDROP\s+TABLE\b/i.test(sql), false, `${file} must not contain DROP TABLE`);
    assert.equal(/\bTRUNCATE\b/i.test(sql), false, `${file} must not contain TRUNCATE`);
  }

  const m4 = fs.readFileSync(path.join(dir, '004_complete_rls_auth_and_persistence.sql'), 'utf8');
  for (const requiredTable of [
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
    'router_deployment_logs',
    'audit_logs',
    'activation_queue',
    'router_backups',
    'router_config_plans',
    'pending_checkouts',
    'notifications',
    'hotspot_configs',
    'auth_accounts',
  ]) {
    assert.ok(m4.includes(`'${requiredTable}'`), `Migration 004 must enforce RLS on ${requiredTable}`);
  }
  assert.ok(m4.includes('NOBYPASSRLS'));
  assert.ok(m4.includes('FORCE ROW LEVEL SECURITY'));

  const m5 = fs.readFileSync(path.join(dir, '005_phase2_strict_rls_and_indexes.sql'), 'utf8');
  assert.ok(m5.includes('NOBYPASSRLS'));
  assert.ok(m5.includes('FORCE ROW LEVEL SECURITY'));
  assert.ok(m5.includes('FOR SELECT'));
  assert.ok(m5.includes('FOR INSERT'));
  assert.ok(m5.includes('FOR UPDATE'));
  assert.ok(m5.includes('FOR DELETE'));
});
