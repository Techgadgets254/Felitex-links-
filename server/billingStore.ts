import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface BillingDbState {
  routers: Array<{
    id: string;
    name: string;
    model: string;
    routerOsVersion: string;
    host: string;
    apiPort: number;
    protocol: 'api' | 'api-ssl' | 'rest';
    username: string;
    encryptedPassword: string;
    wireguardEnabled: boolean;
    wireguardInterface: string;
    wireguardPeerIp: string;
    wireguardPublicKey: string;
    vpnOnlyAdmin: boolean;
    apiUserGroup: string;
    location: string;
    healthStatus: 'online' | 'degraded' | 'offline' | 'unverified';
    lastLatencyMs: number | null;
    lastSeenAt: string | null;
    updatedAt: string;
  }>;
  networkDevices: Array<{
    id: string;
    routerId: string;
    name: string;
    macAddress: string;
    ipAddress: string;
    interfaceName: string;
    deviceMode: 'nat_router' | 'bridge_ap' | 'switch' | 'direct_client';
    clientsDirectlyVisible: boolean;
    notes: string;
    lastSeenAt: string;
  }>;
  bandwidthProfiles: Array<{
    id: string;
    name: string;
    mikrotikProfileName: string;
    downloadMbps: number;
    uploadMbps: number;
    sharedUsers: number;
    keepaliveTimeoutSec: number;
  }>;
  trialHistory: Array<{
    id: string;
    routerId: string;
    deviceMac: string;
    deviceIdentifier: string;
    verifiedPhone?: string;
    macRandomizedFlag: boolean;
    firstConnectionAt: string;
    trialStartedAt: string;
    trialExpiresAt: string;
    trialStatus: 'active' | 'expired' | 'terminated' | 'blocked';
    reidentifyHash: string;
  }>;
  subscriptions: Array<{
    id: string;
    packageId: string;
    packageName: string;
    routerId: string;
    deviceMac: string;
    deviceIdentifier: string;
    hotspotUsername: string;
    phone?: string;
    startsAt: string;
    expiresAt: string;
    renewalPolicy: 'extend_remaining' | 'replace_reset';
    retainOnDisconnect: boolean;
    status: 'pending_activation' | 'active' | 'expired' | 'suspended' | 'cancelled';
    updatedAt: string;
  }>;
  invoices: Array<{
    id: string;
    invoiceNumber: string;
    subscriptionId?: string;
    packageId: string;
    packageName: string;
    amountKes: number;
    currency: 'KES';
    status: 'unpaid' | 'paid' | 'void' | 'refunded';
    createdAt: string;
    paidAt?: string;
  }>;
  payments: Array<{
    id: string;
    invoiceId?: string;
    packageId: string;
    packageName: string;
    idempotencyKey: string;
    checkoutRequestId: string;
    merchantRequestId: string;
    mpesaReceiptNumber?: string;
    phoneNormalized: string;
    deviceMac: string;
    deviceIdentifier: string;
    amountKes: number;
    status: 'pending' | 'completed' | 'failed' | 'duplicate_ignored';
    mode: 'live' | 'sandbox_unconfigured';
    failureReason?: string;
    createdAt: string;
    updatedAt: string;
  }>;
  paymentCallbacks: Array<{
    id: string;
    paymentId?: string;
    checkoutRequestId: string;
    mpesaReceiptNumber?: string;
    resultCode: number;
    resultDesc: string;
    signatureValid: boolean;
    isDuplicate: boolean;
    receivedAt: string;
  }>;
  activationQueue: Array<{
    id: string;
    routerId: string;
    paymentId?: string;
    sessionId?: string;
    operation: 'activate_paid' | 'renew_paid' | 'start_trial' | 'disconnect_session' | 'apply_queue';
    deviceMac: string;
    hotspotUsername?: string;
    command: string;
    status: 'queued' | 'retrying' | 'succeeded' | 'failed_permanent';
    attempts: number;
    maxAttempts: number;
    nextRetryAt: number;
    lastError?: string;
    createdAt: string;
    updatedAt: string;
  }>;
  routerBackups: Array<{
    id: string;
    routerId: string;
    label: string;
    snapshotSummary: string;
    exportRsc: string;
    createdBy: string;
    createdAt: string;
  }>;
  routerConfigPlans: Array<{
    id: string;
    routerId: string;
    backupId?: string;
    title: string;
    status: 'proposed' | 'approved' | 'applied' | 'rolled_back' | 'rejected';
    commands: string[];
    diffSummary: string;
    proposedBy: string;
    approvedBy?: string;
    approvedAt?: string;
    appliedAt?: string;
    rolledBackAt?: string;
    createdAt: string;
  }>;
  auditLogs: Array<{
    id: string;
    actorEmail: string;
    actorRole: string;
    action: string;
    targetType: string;
    targetId?: string;
    metadata: Record<string, unknown>;
    createdAt: string;
  }>;
  networkEvents: Array<{
    id: string;
    routerId: string;
    severity: 'info' | 'warning' | 'error' | 'critical';
    eventType: string;
    summary: string;
    details?: Record<string, unknown>;
    createdAt: string;
  }>;
  notifications: Array<{
    id: string;
    channel: 'sms' | 'email' | 'admin_alert';
    recipient: string;
    subject: string;
    message: string;
    status: 'sent' | 'queued_preview' | 'failed';
    createdAt: string;
  }>;
  hotspotConfigSnapshot?: Record<string, unknown> | null;
  hotspotPackagesSnapshot?: Array<Record<string, unknown>>;
  hotspotSessionsSnapshot?: Array<Record<string, unknown>>;
  pendingCheckoutsSnapshot?: Array<Record<string, unknown>>;
}

const DEFAULT_ROUTER_ID = 'rtr-hap-lite-01';

function createInitialState(): BillingDbState {
  const now = new Date().toISOString();
  return {
    routers: [
      {
        id: DEFAULT_ROUTER_ID,
        name: 'hAP lite Core',
        model: 'MikroTik hAP lite (RB941-2nD)',
        routerOsVersion: 'RouterOS 7.15.3 (stable)',
        host: process.env.MIKROTIK_HOST || '192.168.88.1',
        apiPort: Number(process.env.MIKROTIK_PORT || 8728),
        protocol: (process.env.MIKROTIK_PROTOCOL as 'api' | 'api-ssl' | 'rest') || 'api',
        username: process.env.MIKROTIK_USERNAME || 'fleitexlink-api',
        encryptedPassword: '',
        wireguardEnabled: true,
        wireguardInterface: 'wg-fleitexlink',
        wireguardPeerIp: process.env.MIKROTIK_WG_PEER_IP || '10.99.0.2',
        wireguardPublicKey: process.env.MIKROTIK_WG_PUBLIC_KEY || '',
        vpnOnlyAdmin: true,
        apiUserGroup: 'fleitexlink-api',
        location: 'Main Distribution Rack',
        healthStatus: 'unverified',
        lastLatencyMs: null,
        lastSeenAt: null,
        updatedAt: now,
      },
    ],
    networkDevices: [
      {
        id: 'dev-sw-a',
        routerId: DEFAULT_ROUTER_ID,
        name: 'Switch A (Estate North)',
        macAddress: '48:A9:8A:10:22:01',
        ipAddress: '192.168.88.2',
        interfaceName: 'ether2-Switch1',
        deviceMode: 'switch',
        clientsDirectlyVisible: true,
        notes: 'Managed/unmanaged distribution switch forwarding Layer-2 frames to Block A.',
        lastSeenAt: now,
      },
      {
        id: 'dev-ap-north',
        routerId: DEFAULT_ROUTER_ID,
        name: 'Outdoor Hotspot AP (North)',
        macAddress: '74:4D:28:44:11:0A',
        ipAddress: '192.168.88.10',
        interfaceName: 'ether2-Switch1',
        deviceMode: 'bridge_ap',
        clientsDirectlyVisible: true,
        notes: 'Bridge-mode AP — individual client MAC addresses remain visible to MikroTik Hotspot.',
        lastSeenAt: now,
      },
      {
        id: 'dev-cust-rtr-01',
        routerId: DEFAULT_ROUTER_ID,
        name: 'Unit 4B Customer Router (TP-Link)',
        macAddress: 'C0:06:C3:88:19:44',
        ipAddress: '192.168.88.42',
        interfaceName: 'ether2-Switch1',
        deviceMode: 'nat_router',
        clientsDirectlyVisible: false,
        notes: 'NAT/router mode — phones/laptops behind this WAN port share one MAC on the main MikroTik.',
        lastSeenAt: now,
      },
      {
        id: 'dev-cust-rtr-02',
        routerId: DEFAULT_ROUTER_ID,
        name: 'Unit 12A Customer Router (Tenda)',
        macAddress: '04:95:E6:71:3C:18',
        ipAddress: '192.168.88.58',
        interfaceName: 'ether3-Switch2',
        deviceMode: 'nat_router',
        clientsDirectlyVisible: false,
        notes: 'NAT/router mode — enforce quotas against the customer router WAN IP/MAC queue.',
        lastSeenAt: now,
      },
      {
        id: 'dev-ap-south',
        routerId: DEFAULT_ROUTER_ID,
        name: 'Courtyard Hotspot AP (South)',
        macAddress: '74:4D:28:44:11:0B',
        ipAddress: '192.168.88.11',
        interfaceName: 'ether3-Switch2',
        deviceMode: 'bridge_ap',
        clientsDirectlyVisible: true,
        notes: 'Bridge-mode AP — eligible for per-device 15-min trial and passwordless paid Hotspot tokens.',
        lastSeenAt: now,
      },
    ],
    bandwidthProfiles: [
      { id: 'bp-trial', name: 'Free Trial 5M/2M', mikrotikProfileName: 'trial-profile', downloadMbps: 5, uploadMbps: 2, sharedUsers: 1, keepaliveTimeoutSec: 120 },
      { id: 'bp-5m', name: 'Quick 5M/2M', mikrotikProfileName: 'hs-5m', downloadMbps: 5, uploadMbps: 2, sharedUsers: 1, keepaliveTimeoutSec: 120 },
      { id: 'bp-10m', name: 'Stream 10M/5M', mikrotikProfileName: 'hs-10m', downloadMbps: 10, uploadMbps: 5, sharedUsers: 1, keepaliveTimeoutSec: 120 },
      { id: 'bp-15m', name: 'Weekly 15M/6M', mikrotikProfileName: 'hs-15m', downloadMbps: 15, uploadMbps: 6, sharedUsers: 2, keepaliveTimeoutSec: 120 },
      { id: 'bp-20m', name: 'Monthly 20M/10M', mikrotikProfileName: 'hs-20m', downloadMbps: 20, uploadMbps: 10, sharedUsers: 3, keepaliveTimeoutSec: 120 },
    ],
    trialHistory: [],
    subscriptions: [],
    invoices: [],
    payments: [],
    paymentCallbacks: [],
    activationQueue: [],
    routerBackups: [],
    routerConfigPlans: [],
    auditLogs: [
      {
        id: `AUD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        actorEmail: 'system@fleitexlink.local',
        actorRole: 'system',
        action: 'engine.initialized',
        targetType: 'billing_engine',
        metadata: { mode: 'transactional_wal_store', postgresMigrationsReady: true },
        createdAt: now,
      },
    ],
    networkEvents: [
      {
        id: `NEV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        routerId: DEFAULT_ROUTER_ID,
        severity: 'info',
        eventType: 'topology.mode_aware',
        summary: 'Read-only discovery enabled; downstream NAT routers and bridge APs tracked separately.',
        createdAt: now,
      },
    ],
    notifications: [],
    hotspotConfigSnapshot: null,
    hotspotPackagesSnapshot: [],
    hotspotSessionsSnapshot: [],
    pendingCheckoutsSnapshot: [],
  };
}

// Local atomic WAL snapshot file (never stores plaintext secrets)
const STORE_PATH = path.resolve(process.cwd(), '.fleitexlink-runtime-store.json');

function loadState(): BillingDbState {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<BillingDbState>;
      const base = createInitialState();
      return {
        ...base,
        ...parsed,
        routers: parsed.routers?.length ? parsed.routers : base.routers,
        networkDevices: parsed.networkDevices?.length ? parsed.networkDevices : base.networkDevices,
        bandwidthProfiles: parsed.bandwidthProfiles?.length ? parsed.bandwidthProfiles : base.bandwidthProfiles,
      };
    }
  } catch {
    // Fall back safely to fresh initial state if snapshot is unreadable
  }
  return createInitialState();
}

let state: BillingDbState = loadState();
let persistScheduled = false;

function schedulePersist() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JSON-WAL persistence is forbidden in production. Use PostgreSQL repositories.');
  }
  if (persistScheduled) return;
  persistScheduled = true;
  setTimeout(() => {
    persistScheduled = false;
    try {
      const tmpPath = `${STORE_PATH}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, STORE_PATH);
    } catch {
      // Ignore write errors in read-only sandboxes
    }
  }, 150);
}

// Async mutex providing serialized ACID-style transaction semantics
let txChain: Promise<unknown> = Promise.resolve();

export async function runBillingTransaction<T>(fn: (db: BillingDbState) => T | Promise<T>): Promise<T> {
  const prev = txChain;
  let release!: () => void;
  txChain = new Promise<void>((resolve) => {
    release = resolve;
  });

  await prev;
  const snapshot = JSON.stringify(state);
  try {
    const result = await fn(state);
    schedulePersist();
    return result;
  } catch (err) {
    // Roll back state atomically on transaction failure
    state = JSON.parse(snapshot) as BillingDbState;
    throw err;
  } finally {
    release();
  }
}

export function getBillingStateReadonly(): Readonly<BillingDbState> {
  return state;
}

export function getPrimaryRouterId(): string {
  return state.routers[0]?.id || DEFAULT_ROUTER_ID;
}

export function recordAuditLog(input: {
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
}) {
  state.auditLogs.unshift({
    id: `AUD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    actorEmail: input.actorEmail,
    actorRole: input.actorRole,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: input.metadata || {},
    createdAt: new Date().toISOString(),
  });
  if (state.auditLogs.length > 500) state.auditLogs.length = 500;
  schedulePersist();
}

export function recordNetworkEvent(input: {
  routerId?: string;
  severity: 'info' | 'warning' | 'error' | 'critical';
  eventType: string;
  summary: string;
  details?: Record<string, unknown>;
}) {
  state.networkEvents.unshift({
    id: `NEV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
    routerId: input.routerId || getPrimaryRouterId(),
    severity: input.severity,
    eventType: input.eventType,
    summary: input.summary,
    details: input.details,
    createdAt: new Date().toISOString(),
  });
  if (state.networkEvents.length > 500) state.networkEvents.length = 500;
  schedulePersist();
}

export function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}
