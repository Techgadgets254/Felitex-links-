import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { encryptSecret, maskSecret } from './cryptoService.ts';

export type TenantStatus = 'pending' | 'trial' | 'active' | 'suspended' | 'cancelled';
export type EnvironmentMode = 'simulated' | 'production';
export type PaymentProviderKey = 'mpesa_daraja' | 'paystack' | 'flutterwave' | 'manual';
export type WanType = 'pppoe' | 'dhcp' | 'static';
export type PackageType = 'time' | 'data' | 'bandwidth' | 'hybrid';

export interface SaasPlan {
  id: string;
  code: string;
  name: string;
  currency: string;
  priceMonthly: number;
  trialDays: number;
  maxRouters: number;
  maxLocations: number;
  maxCustomers: number;
  features: string[];
  isActive: boolean;
}

export interface TenantRecord {
  id: string;
  slug: string;
  businessName: string;
  ownerEmail: string;
  ownerName: string;
  countryCode: string;
  defaultCurrency: string;
  timezone: string;
  logoUrl: string;
  primaryColor: string;
  environmentMode: EnvironmentMode;
  status: TenantStatus;
  saasPlanId: string;
  trialEndsAt: string | null;
  subscriptionExpiresAt: string | null;
  portalConfig: {
    welcomeHeadline: string;
    welcomeSubtext: string;
    termsAndConditions: string;
    paymentInstructions: string;
    trialEnabled: boolean;
    trialDurationMinutes: number;
    trialMaxPerDevice: number;
    trialCooldownHours: number;
    requirePhoneVerification: boolean;
    macRandomizationPolicy: 'flag_only' | 'require_phone_or_token';
  };
  radiusConfig: {
    enabled: boolean;
    authMode: 'native_hotspot' | 'radius' | 'hybrid';
    serverHost: string;
    authPort: number;
    acctPort: number;
    coaPort: number;
    encryptedSharedSecret: string;
    defaultConcurrentSessions: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface TenantInvoice {
  id: string;
  tenantId: string;
  saasPlanId: string;
  invoiceNumber: string;
  amount: number;
  currency: string;
  status: 'unpaid' | 'paid' | 'overdue' | 'void';
  periodStart: string;
  periodEnd: string;
  paidAt?: string;
  createdAt: string;
}

export interface NetworkLocation {
  id: string;
  tenantId: string;
  name: string;
  address: string;
  city: string;
  countryCode: string;
  timezone: string;
  topologyNote: string;
  createdAt: string;
}

export interface RouterCapabilities {
  routerOsMajor: 6 | 7;
  routerOsVersion: string;
  architecture: string;
  boardName: string;
  totalMemoryMb: number;
  supportsRestApi: boolean;
  supportsWireguard: boolean;
  supportsHotspot: boolean;
  supportsPppoe: boolean;
  supportsRadius: boolean;
  availableInterfaces: string[];
}

export interface ManagedRouter {
  id: string;
  tenantId: string;
  locationId: string;
  name: string;
  routerMode: 'simulated' | 'physical';
  host: string;
  apiPort: number;
  protocol: 'api' | 'api-ssl' | 'rest';
  username: string;
  encryptedPassword: string;
  wireguardEnabled: boolean;
  wireguardPeerIp: string;
  wanType: WanType;
  wanInterface: string;
  lanInterface: string;
  lanSubnet: string;
  dhcpPool: string;
  hotspotInterface: string;
  authMode: 'native_hotspot' | 'radius' | 'hybrid';
  natEnabled: boolean;
  capabilities: RouterCapabilities;
  status: 'online' | 'offline' | 'simulated_online' | 'unverified' | 'revoked';
  cpuPercent: number;
  memoryPercent: number;
  uptime: string;
  activeSessionsCount: number;
  lastLatencyMs: number | null;
  lastSeenAt: string | null;
  onboardingStep: number;
  revokedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RouterDeploymentLog {
  id: string;
  tenantId: string;
  routerId: string;
  stepName: string;
  status: 'pending' | 'validated' | 'applied' | 'rolled_back' | 'failed';
  message: string;
  commandsPreview?: string[];
  actorEmail: string;
  createdAt: string;
}

export interface RouterConfigBackup {
  id: string;
  tenantId: string;
  routerId: string;
  label: string;
  snapshotJson: string;
  exportScript: string;
  createdBy: string;
  createdAt: string;
}

export interface TenantPackage {
  id: string;
  tenantId: string;
  name: string;
  packageType: PackageType;
  currency: string;
  price: number;
  downloadMbps: number;
  uploadMbps: number;
  durationMinutes: number;
  durationLabel: string;
  dataCapMb: number; // 0 = unlimited
  enabled: boolean;
  description: string;
  createdAt: string;
}

export interface TenantCustomer {
  id: string;
  tenantId: string;
  fullName: string;
  phone: string;
  email?: string;
  status: 'active' | 'expired' | 'suspended' | 'pending';
  devices: Array<{ mac: string; label: string; lastSeenAt: string }>;
  activePackageId?: string;
  activePackageName?: string;
  expiresAt?: string;
  dataUsedMb: number;
  totalSpent: number;
  currency: string;
  createdAt: string;
}

export interface TenantPaymentConfig {
  id: string;
  tenantId: string;
  provider: PaymentProviderKey;
  enabled: boolean;
  environment: 'sandbox' | 'production';
  currency: string;
  encryptedCredentials: string;
  encryptedCallbackSecret: string;
  updatedAt: string;
}

export interface TenantTransaction {
  id: string;
  tenantId: string;
  customerId?: string;
  customerName: string;
  packageId: string;
  packageName: string;
  provider: PaymentProviderKey;
  currency: string;
  amount: number;
  idempotencyKey: string;
  reference: string;
  status: 'pending' | 'completed' | 'failed' | 'refunded';
  mode: 'simulated' | 'live';
  signatureVerified: boolean;
  failureReason?: string;
  refundReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TenantSession {
  id: string;
  tenantId: string;
  routerId: string;
  customerId?: string;
  customerLabel: string;
  packageId?: string;
  packageName: string;
  type: 'trial' | 'paid';
  mode: 'simulated' | 'physical';
  macAddress: string;
  deviceToken: string;
  startedAt: string;
  expiresAt: string;
  dataUsedMb: number;
  dataCapMb: number;
  status: 'active' | 'expired' | 'terminated';
}

export interface TenantTrialEntry {
  id: string;
  tenantId: string;
  deviceToken: string;
  macAddress: string;
  verifiedPhone?: string;
  macRandomized: boolean;
  startedAt: string;
  expiresAt: string;
  status: 'active' | 'expired' | 'blocked';
}

export interface PlatformSupportTicket {
  id: string;
  tenantId: string;
  tenantName: string;
  subject: string;
  message: string;
  priority: 'low' | 'normal' | 'high';
  status: 'open' | 'in_progress' | 'resolved';
  createdAt: string;
}

export interface SaasAuditEntry {
  id: string;
  tenantId: string | null; // null = platform level
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId?: string;
  summary: string;
  createdAt: string;
}

export interface SaasDatabaseState {
  plans: SaasPlan[];
  tenants: TenantRecord[];
  tenantInvoices: TenantInvoice[];
  locations: NetworkLocation[];
  routers: ManagedRouter[];
  deploymentLogs: RouterDeploymentLog[];
  backups: RouterConfigBackup[];
  packages: TenantPackage[];
  customers: TenantCustomer[];
  paymentConfigs: TenantPaymentConfig[];
  transactions: TenantTransaction[];
  sessions: TenantSession[];
  trials: TenantTrialEntry[];
  tickets: PlatformSupportTicket[];
  auditLogs: SaasAuditEntry[];
  globalSettings: {
    platformName: string;
    defaultTrialDays: number;
    allowSelfRegistration: boolean;
    maintenanceMode: boolean;
    defaultCurrency: string;
  };
}

export function makeSaasId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

export function createSeededSaasState(): SaasDatabaseState {
  const now = new Date();
  const iso = now.toISOString();
  const in14Days = new Date(now.getTime() + 14 * 86400_000).toISOString();
  const in30Days = new Date(now.getTime() + 30 * 86400_000).toISOString();
  const in7Days = new Date(now.getTime() + 7 * 86400_000).toISOString();
  const ago2Hours = new Date(now.getTime() - 2 * 3600_000).toISOString();

  const planStarter = 'plan-starter';
  const planGrowth = 'plan-growth';
  const planEnterprise = 'plan-enterprise';

  const demoTenantId = 'tnt-demo-sandbox';
  const locA = 'loc-demo-hub';
  const locB = 'loc-demo-branch';
  const rtrSim = 'rtr-demo-sim-01';
  const rtrSim2 = 'rtr-demo-sim-02';

  return {
    plans: [
      {
        id: planStarter,
        code: 'starter',
        name: 'Starter',
        currency: 'USD',
        priceMonthly: 29,
        trialDays: 14,
        maxRouters: 3,
        maxLocations: 2,
        maxCustomers: 250,
        features: ['hotspot_portal', 'native_auth', 'mpesa_paystack', 'backups'],
        isActive: true,
      },
      {
        id: planGrowth,
        code: 'growth',
        name: 'Growth',
        currency: 'USD',
        priceMonthly: 79,
        trialDays: 14,
        maxRouters: 15,
        maxLocations: 10,
        maxCustomers: 2000,
        features: ['hotspot_portal', 'native_auth', 'multi_gateway', 'wireguard_vpn', 'backups', 'analytics'],
        isActive: true,
      },
      {
        id: planEnterprise,
        code: 'enterprise',
        name: 'Enterprise',
        currency: 'USD',
        priceMonthly: 199,
        trialDays: 14,
        maxRouters: 100,
        maxLocations: 50,
        maxCustomers: 25000,
        features: ['hotspot_portal', 'central_radius', 'multi_gateway', 'wireguard_vpn', 'custom_branding', 'api_access'],
        isActive: true,
      },
    ],
    // Strictly a clearly-labeled development demo tenant — zero hardcoded personal home/ISP details
    tenants: [
      {
        id: demoTenantId,
        slug: 'demo-wireless',
        businessName: 'Demo Wireless (Simulated)',
        ownerEmail: 'demo@example.invalid',
        ownerName: 'Demo Operator',
        countryCode: 'US',
        defaultCurrency: 'USD',
        timezone: 'UTC',
        logoUrl: '',
        primaryColor: '#2563eb',
        environmentMode: 'simulated',
        status: 'trial',
        saasPlanId: planGrowth,
        trialEndsAt: in14Days,
        subscriptionExpiresAt: in30Days,
        portalConfig: {
          welcomeHeadline: 'Welcome to Demo Wireless',
          welcomeSubtext: 'Select a plan or claim a short simulated trial to explore the captive portal.',
          termsAndConditions: 'Acceptable use policy applies. This portal runs in simulated development mode.',
          paymentInstructions: 'Choose any configured payment provider to complete checkout.',
          trialEnabled: true,
          trialDurationMinutes: 15,
          trialMaxPerDevice: 1,
          trialCooldownHours: 24,
          requirePhoneVerification: false,
          macRandomizationPolicy: 'require_phone_or_token',
        },
        radiusConfig: {
          enabled: false,
          authMode: 'native_hotspot',
          serverHost: '',
          authPort: 1812,
          acctPort: 1813,
          coaPort: 3799,
          encryptedSharedSecret: '',
          defaultConcurrentSessions: 1,
        },
        createdAt: iso,
        updatedAt: iso,
      },
    ],
    tenantInvoices: [
      {
        id: 'tinv-demo-01',
        tenantId: demoTenantId,
        saasPlanId: planGrowth,
        invoiceNumber: 'SAAS-DEMO-001',
        amount: 0,
        currency: 'USD',
        status: 'paid',
        periodStart: iso,
        periodEnd: in14Days,
        paidAt: iso,
        createdAt: iso,
      },
    ],
    locations: [
      {
        id: locA,
        tenantId: demoTenantId,
        name: 'Simulated Main Site',
        address: 'Sandbox Lab Rack A',
        city: 'Virtual City',
        countryCode: 'US',
        timezone: 'UTC',
        topologyNote: 'Development simulation environment — no physical hardware attached.',
        createdAt: iso,
      },
      {
        id: locB,
        tenantId: demoTenantId,
        name: 'Simulated Branch Site',
        address: 'Sandbox Lab Rack B',
        city: 'Virtual North',
        countryCode: 'US',
        timezone: 'UTC',
        topologyNote: 'Used to test multi-location revenue and router failover.',
        createdAt: iso,
      },
    ],
    routers: [
      {
        id: rtrSim,
        tenantId: demoTenantId,
        locationId: locA,
        name: 'Sim-Core-Router-v7',
        routerMode: 'simulated',
        host: '10.200.0.10',
        apiPort: 8729,
        protocol: 'rest',
        username: 'fleitexlink-api',
        encryptedPassword: '',
        wireguardEnabled: true,
        wireguardPeerIp: '10.200.0.10',
        wanType: 'dhcp',
        wanInterface: 'ether1',
        lanInterface: 'bridge-lan',
        lanSubnet: '10.50.0.0/24',
        dhcpPool: '10.50.0.20-10.50.0.250',
        hotspotInterface: 'bridge-lan',
        authMode: 'native_hotspot',
        natEnabled: true,
        capabilities: {
          routerOsMajor: 7,
          routerOsVersion: '7.16 (Simulated)',
          architecture: 'arm64 (virtual)',
          boardName: 'CHR Simulator',
          totalMemoryMb: 256,
          supportsRestApi: true,
          supportsWireguard: true,
          supportsHotspot: true,
          supportsPppoe: true,
          supportsRadius: true,
          availableInterfaces: ['ether1', 'ether2', 'ether3', 'bridge-lan', 'wg-mgmt'],
        },
        status: 'simulated_online',
        cpuPercent: 18,
        memoryPercent: 31,
        uptime: '4d 11h 20m',
        activeSessionsCount: 2,
        lastLatencyMs: 12,
        lastSeenAt: iso,
        onboardingStep: 11,
        createdAt: iso,
        updatedAt: iso,
      },
      {
        id: rtrSim2,
        tenantId: demoTenantId,
        locationId: locB,
        name: 'Sim-Branch-Router-v6',
        routerMode: 'simulated',
        host: '10.200.0.11',
        apiPort: 8728,
        protocol: 'api',
        username: 'fleitexlink-api',
        encryptedPassword: '',
        wireguardEnabled: false,
        wireguardPeerIp: '',
        wanType: 'pppoe',
        wanInterface: 'ether1',
        lanInterface: 'ether2',
        lanSubnet: '10.51.0.0/24',
        dhcpPool: '10.51.0.20-10.51.0.200',
        hotspotInterface: 'ether2',
        authMode: 'native_hotspot',
        natEnabled: true,
        capabilities: {
          routerOsMajor: 6,
          routerOsVersion: '6.49.17 (Simulated)',
          architecture: 'mipsbe (virtual)',
          boardName: 'Legacy v6 Simulator',
          totalMemoryMb: 64,
          supportsRestApi: false,
          supportsWireguard: false,
          supportsHotspot: true,
          supportsPppoe: true,
          supportsRadius: true,
          availableInterfaces: ['ether1', 'ether2', 'ether3', 'ether4'],
        },
        status: 'simulated_online',
        cpuPercent: 27,
        memoryPercent: 48,
        uptime: '9d 03h 14m',
        activeSessionsCount: 1,
        lastLatencyMs: 24,
        lastSeenAt: iso,
        onboardingStep: 11,
        createdAt: iso,
        updatedAt: iso,
      },
    ],
    deploymentLogs: [
      {
        id: 'dlog-demo-01',
        tenantId: demoTenantId,
        routerId: rtrSim,
        stepName: 'activate_router',
        status: 'applied',
        message: 'Simulated RouterOS v7 node initialized for development testing (no real router touched).',
        actorEmail: 'system@fleitexlink.local',
        createdAt: iso,
      },
    ],
    backups: [],
    packages: [
      {
        id: 'pkg-demo-hr',
        tenantId: demoTenantId,
        name: 'Demo Hourly Pass',
        packageType: 'time',
        currency: 'USD',
        price: 1,
        downloadMbps: 5,
        uploadMbps: 2,
        durationMinutes: 60,
        durationLabel: '1 Hour',
        dataCapMb: 0,
        enabled: true,
        description: 'Example time-based plan (edit or delete anytime).',
        createdAt: iso,
      },
      {
        id: 'pkg-demo-day',
        tenantId: demoTenantId,
        name: 'Demo Daily Data (5 GB)',
        packageType: 'data',
        currency: 'USD',
        price: 3,
        downloadMbps: 10,
        uploadMbps: 4,
        durationMinutes: 1440,
        durationLabel: '24 Hours',
        dataCapMb: 5120,
        enabled: true,
        description: 'Example data-capped plan demonstrating usage enforcement.',
        createdAt: iso,
      },
      {
        id: 'pkg-demo-mo',
        tenantId: demoTenantId,
        name: 'Demo Monthly Bandwidth',
        packageType: 'bandwidth',
        currency: 'USD',
        price: 25,
        downloadMbps: 20,
        uploadMbps: 10,
        durationMinutes: 43200,
        durationLabel: '30 Days',
        dataCapMb: 0,
        enabled: true,
        description: 'Example unlimited monthly subscription.',
        createdAt: iso,
      },
    ],
    customers: [
      {
        id: 'cust-demo-01',
        tenantId: demoTenantId,
        fullName: 'Demo Subscriber A',
        phone: '+10000000001',
        email: 'subscriber-a@example.invalid',
        status: 'active',
        devices: [{ mac: '02:00:00:00:00:01', label: 'Simulated Phone', lastSeenAt: iso }],
        activePackageId: 'pkg-demo-mo',
        activePackageName: 'Demo Monthly Bandwidth',
        expiresAt: in30Days,
        dataUsedMb: 12480,
        totalSpent: 25,
        currency: 'USD',
        createdAt: iso,
      },
      {
        id: 'cust-demo-02',
        tenantId: demoTenantId,
        fullName: 'Demo Subscriber B',
        phone: '+10000000002',
        email: 'subscriber-b@example.invalid',
        status: 'active',
        devices: [{ mac: '02:00:00:00:00:02', label: 'Simulated Laptop', lastSeenAt: iso }],
        activePackageId: 'pkg-demo-day',
        activePackageName: 'Demo Daily Data (5 GB)',
        expiresAt: in7Days,
        dataUsedMb: 1420,
        totalSpent: 3,
        currency: 'USD',
        createdAt: iso,
      },
    ],
    paymentConfigs: [
      {
        id: 'pcfg-demo-mpesa',
        tenantId: demoTenantId,
        provider: 'mpesa_daraja',
        enabled: false,
        environment: 'sandbox',
        currency: 'KES',
        encryptedCredentials: '',
        encryptedCallbackSecret: '',
        updatedAt: iso,
      },
      {
        id: 'pcfg-demo-paystack',
        tenantId: demoTenantId,
        provider: 'paystack',
        enabled: false,
        environment: 'sandbox',
        currency: 'NGN',
        encryptedCredentials: '',
        encryptedCallbackSecret: '',
        updatedAt: iso,
      },
      {
        id: 'pcfg-demo-flw',
        tenantId: demoTenantId,
        provider: 'flutterwave',
        enabled: false,
        environment: 'sandbox',
        currency: 'USD',
        encryptedCredentials: '',
        encryptedCallbackSecret: '',
        updatedAt: iso,
      },
      {
        id: 'pcfg-demo-manual',
        tenantId: demoTenantId,
        provider: 'manual',
        enabled: true,
        environment: 'sandbox',
        currency: 'USD',
        encryptedCredentials: '',
        encryptedCallbackSecret: '',
        updatedAt: iso,
      },
    ],
    transactions: [
      {
        id: 'tx-demo-01',
        tenantId: demoTenantId,
        customerId: 'cust-demo-01',
        customerName: 'Demo Subscriber A',
        packageId: 'pkg-demo-mo',
        packageName: 'Demo Monthly Bandwidth',
        provider: 'manual',
        currency: 'USD',
        amount: 25,
        idempotencyKey: 'SIM-IDEM-001',
        reference: 'SIM-TX-001',
        status: 'completed',
        mode: 'simulated',
        signatureVerified: true,
        createdAt: ago2Hours,
        updatedAt: ago2Hours,
      },
    ],
    sessions: [
      {
        id: 'ses-demo-01',
        tenantId: demoTenantId,
        routerId: rtrSim,
        customerId: 'cust-demo-01',
        customerLabel: 'Demo Subscriber A',
        packageId: 'pkg-demo-mo',
        packageName: 'Demo Monthly Bandwidth',
        type: 'paid',
        mode: 'simulated',
        macAddress: '02:00:00:00:00:01',
        deviceToken: 'DEV-SIM-01',
        startedAt: ago2Hours,
        expiresAt: in30Days,
        dataUsedMb: 420,
        dataCapMb: 0,
        status: 'active',
      },
      {
        id: 'ses-demo-02',
        tenantId: demoTenantId,
        routerId: rtrSim2,
        customerId: 'cust-demo-02',
        customerLabel: 'Demo Subscriber B',
        packageId: 'pkg-demo-day',
        packageName: 'Demo Daily Data (5 GB)',
        type: 'paid',
        mode: 'simulated',
        macAddress: '02:00:00:00:00:02',
        deviceToken: 'DEV-SIM-02',
        startedAt: ago2Hours,
        expiresAt: in7Days,
        dataUsedMb: 180,
        dataCapMb: 5120,
        status: 'active',
      },
    ],
    trials: [],
    tickets: [
      {
        id: 'tkt-demo-01',
        tenantId: demoTenantId,
        tenantName: 'Demo Wireless (Simulated)',
        subject: 'Sample onboarding ticket',
        message: 'Testing multi-tenant support desk isolation.',
        priority: 'normal',
        status: 'open',
        createdAt: iso,
      },
    ],
    auditLogs: [
      {
        id: 'saud-01',
        tenantId: null,
        actorEmail: 'system@fleitexlink.local',
        actorRole: 'system',
        action: 'saas.initialized',
        targetType: 'platform',
        summary: 'Multi-tenant SaaS engine initialized with clearly marked simulated demo tenant.',
        createdAt: iso,
      },
    ],
    globalSettings: {
      platformName: 'fleitexLink Cloud ISP',
      defaultTrialDays: 14,
      allowSelfRegistration: true,
      maintenanceMode: false,
      defaultCurrency: 'USD',
    },
  };
}

const SAAS_STORE_PATH = path.resolve(process.cwd(), '.fleitexlink-saas-store.json');

function loadSaasState(): SaasDatabaseState {
  try {
    if (fs.existsSync(SAAS_STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SAAS_STORE_PATH, 'utf8')) as Partial<SaasDatabaseState>;
      const base = createSeededSaasState();
      return { ...base, ...parsed };
    }
  } catch {
    // Fall back safely to seeded dev state
  }
  return createSeededSaasState();
}

let saasState: SaasDatabaseState = loadSaasState();
let persistPending = false;

function schedulePersist() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JSON-WAL persistence is forbidden in production. Use PostgreSQL repositories.');
  }
  if (persistPending) return;
  persistPending = true;
  setTimeout(() => {
    persistPending = false;
    try {
      const tmp = `${SAAS_STORE_PATH}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(saasState), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, SAAS_STORE_PATH);
    } catch {
      // Ignore write failures in read-only environments
    }
  }, 150);
}

let txMutex: Promise<unknown> = Promise.resolve();

export async function runSaasTransaction<T>(fn: (db: SaasDatabaseState) => T | Promise<T>): Promise<T> {
  const prev = txMutex;
  let release!: () => void;
  txMutex = new Promise<void>((resolve) => {
    release = resolve;
  });

  await prev;
  const snapshot = JSON.stringify(saasState);
  try {
    const out = await fn(saasState);
    schedulePersist();
    return out;
  } catch (err) {
    saasState = JSON.parse(snapshot) as SaasDatabaseState;
    throw err;
  } finally {
    release();
  }
}

export function getSaasStateReadonly(): Readonly<SaasDatabaseState> {
  return saasState;
}

// Reset state helper exclusively for automated tests
export function __resetSaasStateForTests(next?: SaasDatabaseState) {
  saasState = next || createSeededSaasState();
}

// Strict tenant authorization guard — NEVER rely on frontend filtering
export function assertTenantAccess(params: {
  actorRole: 'platform_owner' | 'admin' | 'customer';
  actorTenantId?: string;
  requestedTenantId: string;
}): { ok: boolean; error?: string } {
  if (!params.requestedTenantId) {
    return { ok: false, error: 'Missing tenant scope.' };
  }
  if (params.actorRole === 'platform_owner') {
    return { ok: true };
  }
  if (!params.actorTenantId || params.actorTenantId !== params.requestedTenantId) {
    return { ok: false, error: 'Forbidden: cross-tenant access denied.' };
  }
  return { ok: true };
}

export function sanitizeRouterForClient(r: ManagedRouter) {
  return {
    ...r,
    encryptedPassword: undefined,
    secretMasked: maskSecret(r.encryptedPassword),
  };
}

export function sanitizePaymentConfigForClient(c: TenantPaymentConfig) {
  return {
    id: c.id,
    tenantId: c.tenantId,
    provider: c.provider,
    enabled: c.enabled,
    environment: c.environment,
    currency: c.currency,
    configured: Boolean(c.encryptedCredentials) || c.provider === 'manual',
    secretMasked: maskSecret(c.encryptedCredentials),
    callbackSecretConfigured: Boolean(c.encryptedCallbackSecret),
    updatedAt: c.updatedAt,
  };
}

export function logSaasAudit(input: {
  tenantId: string | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId?: string;
  summary: string;
}) {
  saasState.auditLogs.unshift({
    id: makeSaasId('SAUD'),
    ...input,
    createdAt: new Date().toISOString(),
  });
  if (saasState.auditLogs.length > 500) saasState.auditLogs.length = 500;
  schedulePersist();
}

export function createEncryptedSecretEnvelope(raw: Record<string, unknown>): string {
  return encryptSecret(JSON.stringify(raw));
}

export function getTenantDashboardAnalytics(tenantId: string) {
  const db = getSaasStateReadonly();
  const customers = db.customers.filter((c) => c.tenantId === tenantId);
  const routers = db.routers.filter((r) => r.tenantId === tenantId && !r.revokedAt);
  const sessions = db.sessions.filter((s) => s.tenantId === tenantId);
  const txns = db.transactions.filter((t) => t.tenantId === tenantId);
  const locations = db.locations.filter((l) => l.tenantId === tenantId);

  const nowMs = Date.now();
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const startOfMonth = new Date();
  startOfMonth.setUTCDate(1);
  startOfMonth.setUTCHours(0, 0, 0, 0);

  const completed = txns.filter((t) => t.status === 'completed');
  const todayRevenue = completed
    .filter((t) => Date.parse(t.createdAt) >= startOfDay.getTime())
    .reduce((sum, t) => sum + t.amount, 0);
  const monthlyRevenue = completed
    .filter((t) => Date.parse(t.createdAt) >= startOfMonth.getTime())
    .reduce((sum, t) => sum + t.amount, 0);

  const onlineRouters = routers.filter((r) => r.status === 'online' || r.status === 'simulated_online').length;
  const offlineRouters = routers.filter((r) => r.status === 'offline').length;
  const activeSessions = sessions.filter((s) => s.status === 'active' && Date.parse(s.expiresAt) > nowMs).length;

  const topLocations = locations.map((loc) => {
    const locRouters = routers.filter((r) => r.locationId === loc.id);
    const locRouterIds = new Set(locRouters.map((r) => r.id));
    const locSessions = sessions.filter((s) => locRouterIds.has(s.routerId) && s.status === 'active').length;
    const dataUsedMb = sessions
      .filter((s) => locRouterIds.has(s.routerId))
      .reduce((sum, s) => sum + s.dataUsedMb, 0);
    return {
      locationId: loc.id,
      name: loc.name,
      city: loc.city,
      routersCount: locRouters.length,
      activeSessions: locSessions,
      dataUsedMb,
    };
  });

  return {
    totalCustomers: customers.length,
    activeCustomers: customers.filter((c) => c.status === 'active').length,
    expiredCustomers: customers.filter((c) => c.status === 'expired').length,
    activeSessions,
    registeredRouters: routers.length,
    onlineRouters,
    offlineRouters,
    todayRevenue,
    monthlyRevenue,
    pendingPayments: txns.filter((t) => t.status === 'pending').length,
    dataConsumptionMb: sessions.reduce((sum, s) => sum + s.dataUsedMb, 0),
    recentTransactions: txns.slice(0, 10),
    topLocations,
  };
}

export function getPlatformAnalytics() {
  const db = getSaasStateReadonly();
  const activeTenants = db.tenants.filter((t) => t.status === 'active' || t.status === 'trial').length;
  const totalRouters = db.routers.filter((r) => !r.revokedAt).length;
  const totalCustomers = db.customers.length;
  const totalSessions = db.sessions.filter((s) => s.status === 'active').length;
  const mrr = db.tenants
    .filter((t) => t.status === 'active')
    .reduce((sum, t) => {
      const plan = db.plans.find((p) => p.id === t.saasPlanId);
      return sum + (plan?.priceMonthly || 0);
    }, 0);

  return {
    totalTenants: db.tenants.length,
    activeTenants,
    pendingTenants: db.tenants.filter((t) => t.status === 'pending').length,
    suspendedTenants: db.tenants.filter((t) => t.status === 'suspended').length,
    totalRouters,
    simulatedRouters: db.routers.filter((r) => r.routerMode === 'simulated' && !r.revokedAt).length,
    physicalRouters: db.routers.filter((r) => r.routerMode === 'physical' && !r.revokedAt).length,
    totalCustomers,
    activeSessions: totalSessions,
    estimatedMrrUsd: mrr,
    openTickets: db.tickets.filter((t) => t.status !== 'resolved').length,
  };
}
