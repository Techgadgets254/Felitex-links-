import test from 'node:test';
import assert from 'node:assert/strict';
import {
  __resetSaasStateForTests,
  assertTenantAccess,
  createEncryptedSecretEnvelope,
  createSeededSaasState,
  getSaasStateReadonly,
} from '../server/saasStore.ts';
import {
  finalizeVerifiedTenantPayment,
  initiateTenantPayment,
  verifyTenantWebhookSignature,
} from '../server/paymentProviderService.ts';
import {
  buildCapabilityAwarePlan,
  detectRouterCapabilities,
  registerOrUpdateTenantRouter,
  simulateRouterDisconnectReconnect,
} from '../server/universalRouterService.ts';
import { encryptSecret, signPayloadHmac } from '../server/cryptoService.ts';

test('tenant isolation blocks cross-tenant access', () => {
  const denied = assertTenantAccess({
    actorRole: 'admin',
    actorTenantId: 'tenant-a',
    requestedTenantId: 'tenant-b',
  });
  assert.equal(denied.ok, false);

  const allowed = assertTenantAccess({
    actorRole: 'admin',
    actorTenantId: 'tenant-a',
    requestedTenantId: 'tenant-a',
  });
  assert.equal(allowed.ok, true);

  const owner = assertTenantAccess({
    actorRole: 'platform_owner',
    requestedTenantId: 'tenant-b',
  });
  assert.equal(owner.ok, true);
});

test('payment callback rejects unverified signature and prevents duplicate activation', async () => {
  __resetSaasStateForTests(createSeededSaasState());
  const db = getSaasStateReadonly();
  const tenantId = db.tenants[0].id;
  const pkgId = db.packages[0].id;

  // Store encrypted webhook secret
  db.paymentConfigs[0].encryptedCallbackSecret = encryptSecret('test-webhook-secret');
  db.paymentConfigs[0].encryptedCredentials = createEncryptedSecretEnvelope({ key: 'demo' });

  const txn = await initiateTenantPayment({
    tenantId,
    packageId: pkgId,
    provider: 'mpesa_daraja',
    customerName: 'Test Guest',
    phoneOrEmail: '+10000000099',
    macAddress: '02:11:22:33:44:55',
    deviceToken: 'DEV-TEST-01',
    simulateMode: true,
  });

  // 1. Unverified callback MUST fail and grant no session
  const sessionsBefore = db.sessions.length;
  const rejected = await finalizeVerifiedTenantPayment({
    tenantId,
    transactionId: txn.id,
    signatureVerified: false,
    providerStatus: 'success',
  });
  assert.equal(rejected.ok, false);
  assert.equal(getSaasStateReadonly().sessions.length, sessionsBefore);

  // 2. HMAC verification check
  const rawBody = JSON.stringify({ reference: txn.reference, status: 'success' });
  const validSig = signPayloadHmac(rawBody, 'test-webhook-secret');
  assert.equal(verifyTenantWebhookSignature(tenantId, 'mpesa_daraja', rawBody, validSig).valid, true);
  assert.equal(verifyTenantWebhookSignature(tenantId, 'mpesa_daraja', rawBody, 'deadbeef').valid, false);

  // 3. Verified callback activates exactly ONE session
  const first = await finalizeVerifiedTenantPayment({
    tenantId,
    transactionId: txn.id,
    signatureVerified: true,
    providerStatus: 'success',
    macAddress: '02:11:22:33:44:55',
  });
  assert.equal(first.ok, true);
  assert.ok(first.sessionId);

  // 4. Duplicate callback MUST be idempotent
  const duplicate = await finalizeVerifiedTenantPayment({
    tenantId,
    transactionId: txn.id,
    signatureVerified: true,
    providerStatus: 'success',
    macAddress: '02:11:22:33:44:55',
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(getSaasStateReadonly().sessions.length, sessionsBefore + 1);
});

test('RouterOS v6 vs v7 capability detection prevents unsupported WireGuard/REST commands on v6', async () => {
  __resetSaasStateForTests(createSeededSaasState());
  const db = getSaasStateReadonly();
  const tenantId = db.tenants[0].id;
  const locationId = db.locations[0].id;

  const v6Caps = detectRouterCapabilities({ routerOsMajor: 6 });
  assert.equal(v6Caps.supportsRestApi, false);
  assert.equal(v6Caps.supportsWireguard, false);

  const v7Caps = detectRouterCapabilities({ routerOsMajor: 7 });
  assert.equal(v7Caps.supportsRestApi, true);
  assert.equal(v7Caps.supportsWireguard, true);

  await assert.rejects(() =>
    registerOrUpdateTenantRouter({
      tenantId,
      locationId,
      name: 'Invalid v6 REST',
      routerMode: 'simulated',
      host: '10.90.0.5',
      apiPort: 443,
      protocol: 'rest',
      username: 'fleitexlink-api',
      routerOsMajor: 6,
      wanType: 'dhcp',
      wanInterface: 'ether1',
      lanInterface: 'ether2',
      lanSubnet: '10.60.0.0/24',
      dhcpPool: '10.60.0.20-10.60.0.200',
      hotspotInterface: 'ether2',
      authMode: 'native_hotspot',
      natEnabled: true,
      wireguardEnabled: false,
      actorEmail: 'test@example.invalid',
    })
  );

  const created = await registerOrUpdateTenantRouter({
    tenantId,
    locationId,
    name: 'Test v6 Node',
    routerMode: 'simulated',
    host: '10.90.0.6',
    apiPort: 8728,
    protocol: 'api',
    username: 'fleitexlink-api',
    routerOsMajor: 6,
    wanType: 'pppoe',
    wanInterface: 'ether1',
    lanInterface: 'ether2',
    lanSubnet: '10.61.0.0/24',
    dhcpPool: '10.61.0.20-10.61.0.200',
    hotspotInterface: 'ether2',
    authMode: 'native_hotspot',
    natEnabled: true,
    wireguardEnabled: true,
    actorEmail: 'test@example.invalid',
  });
  const plan = buildCapabilityAwarePlan(created.router);
  assert.equal(plan.commands.some((c) => c.includes('/interface wireguard')), false);
  assert.equal(created.router.capabilities.supportsWireguard, false);
});

test('simulated router supports disconnect and reconnect recovery lifecycle', async () => {
  __resetSaasStateForTests(createSeededSaasState());
  const db = getSaasStateReadonly();
  const tenantId = db.tenants[0].id;
  const routerId = db.routers[0].id;

  const off = await simulateRouterDisconnectReconnect(tenantId, routerId, false);
  assert.equal(off.status, 'offline');

  const on = await simulateRouterDisconnectReconnect(tenantId, routerId, true);
  assert.equal(on.status, 'simulated_online');
});
