import net from 'node:net';
import {
  getBillingStateReadonly,
  getPrimaryRouterId,
  makeId,
  recordAuditLog,
  recordNetworkEvent,
  runBillingTransaction,
} from './billingStore.ts';
import { isPostgresAuthoritative } from './config.ts';
import { withTenantTransaction } from './db/postgres.ts';
import { DEFAULT_PLATFORM_TENANT_KEY, legacyRepository, resolveTenantUuid } from './repositories/legacyRepository.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';
import { routerRepository } from './repositories/routerRepository.ts';
import { decryptSecret, encryptSecret, isEncryptionKeyPersistent, maskSecret } from './cryptoService.ts';
import { getDownstreamTopologySummary, recordRouterHealthCheck } from './monitoringService.ts';

export interface MikrotikConfigInput {
  name?: string;
  host: string;
  apiPort: number;
  protocol: 'api' | 'api-ssl' | 'rest';
  username: string;
  password?: string;
  location?: string;
  wireguardEnabled?: boolean;
  wireguardPeerIp?: string;
  wireguardPublicKey?: string;
  vpnOnlyAdmin?: boolean;
}

export interface InterfaceMetric {
  name: string;
  label: string;
  role: 'wan' | 'lan-switch' | 'lan-local' | 'wlan';
  status: 'up' | 'down';
  rxMbps: number;
  txMbps: number;
  rxBytesTotal: number;
  txBytesTotal: number;
  linkSpeed: string;
  connectedClients?: number;
}

export interface BandwidthPoint {
  timestamp: string;
  label: string;
  interfaceName: string;
  downloadMbps: number;
  uploadMbps: number;
  cpuPercent: number;
  memoryPercent: number;
}

export interface MikrotikStatusPayload {
  mode: 'live' | 'standby';
  connected: boolean;
  latencyMs: number | null;
  message: string;
  router: {
    id: string;
    name: string;
    model: string;
    routerOsVersion: string;
    host: string;
    apiPort: number;
    protocol: string;
    location: string;
    uplinkProvider: string;
    wanIp: string;
    wanStatus: 'up' | 'down';
    cpuPercent: number;
    memoryPercent: number;
    memoryUsedMb: number;
    memoryTotalMb: number;
    uptime: string;
    temperatureC: number;
    wireguardEnabled: boolean;
    wireguardInterface: string;
    wireguardPeerIp: string;
    vpnOnlyAdmin: boolean;
    apiUserGroup: string;
    secretStatus: string;
    encryptionPersistent: boolean;
  };
  interfaces: InterfaceMetric[];
  history: {
    daily: BandwidthPoint[];
    weekly: BandwidthPoint[];
    monthly: BandwidthPoint[];
  };
  queueLog: Array<{
    id: string;
    targetIp: string;
    customerName: string;
    rateLimit: string;
    state: 'active' | 'disabled';
    appliedAt: string;
  }>;
  lastCheckedAt: string;
}

export interface RouterDiscoverySnapshot {
  source: 'live_routeros' | 'standby_inventory';
  readOnly: true;
  discoveredAt: string;
  routerOsVersion: string;
  boardModel: string;
  memory: { totalMb: number; freeMb: number; usedPercent: number };
  interfaces: Array<{ name: string; type: string; running: boolean; macAddress: string; comment?: string }>;
  bridges: Array<{ name: string; members: string[]; arp: string; fastForward: boolean }>;
  ipAddresses: Array<{ address: string; network: string; interface: string; comment?: string }>;
  dhcpServers: Array<{ name: string; interface: string; pool: string; leaseTime: string; activeLeases: number }>;
  hotspotConfig: {
    configured: boolean;
    serverName: string;
    interface: string;
    addressPool: string;
    loginBy: string;
    trialUptimeLimit: string;
    walledGardenHosts: string[];
  };
  firewallNat: Array<{ chain: string; action: string; outInterface?: string; comment?: string }>;
  activeSessions: Array<{ user: string; address: string; macAddress: string; uptime: string; profile: string }>;
  downstreamVisibility: ReturnType<typeof getDownstreamTopologySummary>;
  restrictedApiSetupScript: string;
  wireguardPeerScript: string;
  warnings: string[];
}

// Runtime credential store stays strictly in server memory (encrypted at rest via AES-256-GCM)
let runtimeConfig: {
  name: string;
  host: string;
  apiPort: number;
  protocol: 'api' | 'api-ssl' | 'rest';
  username: string;
  encryptedPassword: string;
  location: string;
  wireguardEnabled: boolean;
  wireguardPeerIp: string;
  wireguardPublicKey: string;
  vpnOnlyAdmin: boolean;
  lastConnected: boolean;
  lastLatencyMs: number | null;
  routerOsVersion: string;
} = {
  name: 'hAP lite Core',
  host: process.env.MIKROTIK_HOST || '',
  apiPort: Number(process.env.MIKROTIK_PORT || 8728),
  protocol: (process.env.MIKROTIK_PROTOCOL as 'api' | 'api-ssl' | 'rest') || 'api',
  username: process.env.MIKROTIK_USERNAME || 'fleitexlink-api',
  encryptedPassword: process.env.MIKROTIK_PASSWORD ? encryptSecret(process.env.MIKROTIK_PASSWORD) : '',
  location: 'Main Distribution Rack',
  wireguardEnabled: true,
  wireguardPeerIp: process.env.MIKROTIK_WG_PEER_IP || '10.99.0.2',
  wireguardPublicKey: process.env.MIKROTIK_WG_PUBLIC_KEY || '',
  vpnOnlyAdmin: true,
  lastConnected: false,
  lastLatencyMs: null,
  routerOsVersion: 'RouterOS 7.15.3 (stable)',
};

// Rehydrate saved router configuration from persistent store on boot (never loses settings on restart)
(() => {
  const saved = getBillingStateReadonly().routers[0];
  if (saved) {
    runtimeConfig = {
      ...runtimeConfig,
      name: saved.name || runtimeConfig.name,
      host: process.env.MIKROTIK_HOST || saved.host || '',
      apiPort: saved.apiPort || runtimeConfig.apiPort,
      protocol: saved.protocol || runtimeConfig.protocol,
      username: saved.username || runtimeConfig.username,
      encryptedPassword: saved.encryptedPassword || runtimeConfig.encryptedPassword,
      location: saved.location || runtimeConfig.location,
      wireguardEnabled: saved.wireguardEnabled ?? runtimeConfig.wireguardEnabled,
      wireguardPeerIp: saved.wireguardPeerIp || runtimeConfig.wireguardPeerIp,
      wireguardPublicKey: saved.wireguardPublicKey || runtimeConfig.wireguardPublicKey,
      vpnOnlyAdmin: saved.vpnOnlyAdmin ?? runtimeConfig.vpnOnlyAdmin,
      routerOsVersion: saved.routerOsVersion || runtimeConfig.routerOsVersion,
    };
  }
})();

const queueState = new Map<
  string,
  {
    id: string;
    targetIp: string;
    customerName: string;
    rateLimit: string;
    state: 'active' | 'disabled';
    appliedAt: string;
  }
>();

function getPlaintextPassword(): string {
  if (!runtimeConfig.encryptedPassword) return '';
  try {
    return decryptSecret(runtimeConfig.encryptedPassword);
  } catch {
    return '';
  }
}

// Guard against cloud metadata and loopback addresses while still allowing LAN & WireGuard VPN RFC1918 router IPs
export function isSafeRouterHost(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase();
  if (!host || host.length > 120) return false;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host.startsWith('127.') ||
    host === '::1' ||
    host === '169.254.169.254' ||
    host.startsWith('169.254.') ||
    host.endsWith('.internal')
  ) {
    return false;
  }
  return /^[a-z0-9.-]+$/.test(host);
}

export function isPrivateOrVpnIp(host: string): boolean {
  return (
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  );
}

// Encode a RouterOS API binary protocol word length
function encodeLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x4000) {
    const v = len | 0x8000;
    return Buffer.from([(v >> 8) & 0xff, v & 0xff]);
  }
  if (len < 0x200000) {
    const v = len | 0xc00000;
    return Buffer.from([(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  }
  const v = len | 0xe0000000;
  return Buffer.from([(v >> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
}

function encodeSentence(words: string[]): Buffer {
  const parts: Buffer[] = [];
  for (const w of words) {
    const wb = Buffer.from(w, 'utf8');
    parts.push(encodeLength(wb.length), wb);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

async function probeRouterOsApi(
  host: string,
  port: number,
  username: string,
  password: string
): Promise<{ connected: boolean; latencyMs: number | null; message: string }> {
  const start = Date.now();
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    let buffer = Buffer.alloc(0);

    const finish = (connected: boolean, message: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ connected, latencyMs: connected ? Date.now() - start : null, message });
    };

    socket.setTimeout(2500);
    socket.on('timeout', () => finish(false, `Connection timed out reaching ${host}:${port}`));
    socket.on('error', (err) => finish(false, `Router unreachable: ${err.message}`));

    socket.connect(port, host, () => {
      socket.write(encodeSentence(['/login', `=name=${username}`, `=password=${password}`]));
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const text = buffer.toString('utf8');
      if (text.includes('!done')) {
        finish(true, `Connected to MikroTik RouterOS API at ${host}:${port}`);
      } else if (text.includes('!trap') || text.includes('!fatal')) {
        finish(false, 'Router responded, but RouterOS authentication was rejected.');
      }
    });
  });
}

async function probeRouterOsRest(
  host: string,
  port: number,
  username: string,
  password: string
): Promise<{ connected: boolean; latencyMs: number | null; message: string; version?: string }> {
  const start = Date.now();
  const scheme = port === 443 || runtimeConfig.protocol === 'rest' ? 'https' : 'http';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    const res = await fetch(`${scheme}://${host}:${port}/rest/system/resource`, {
      headers: { Authorization: `Basic ${auth}` },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const json = (await res.json().catch(() => ({}))) as { version?: string };
      return {
        connected: true,
        latencyMs: Date.now() - start,
        version: json.version ? `RouterOS ${json.version}` : undefined,
        message: `Connected to MikroTik HTTPS REST API at ${host}:${port}`,
      };
    }
    return {
      connected: false,
      latencyMs: null,
      message: `RouterOS REST API returned HTTP ${res.status}`,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      connected: false,
      latencyMs: null,
      message: err instanceof Error ? `REST probe failed: ${err.message}` : 'REST probe failed',
    };
  }
}

export function buildRestrictedApiScript(vpnSubnet = '10.99.0.0/24'): string {
  return `# Restricted fleitexLink RouterOS API account (VPN-only, no full/ftp/telnet/winbox)
/user group add name="fleitexlink-api" policy=api,read,write,test,rest-api,!local,!telnet,!ssh,!ftp,!reboot,!policy,!winbox,!password,!sniff,!sensitive,!romon
/user add name="fleitexlink-api" group="fleitexlink-api" address=${vpnSubnet} password="<GENERATE_STRONG_SECRET>" comment="fleitexLink Backend Only"
/ip service set api address=${vpnSubnet} disabled=no port=8728
/ip service set api-ssl address=${vpnSubnet} disabled=no port=8729
/ip service set www-ssl address=${vpnSubnet} disabled=no port=443
/ip service set telnet,ftp,www disabled=yes`;
}

export function buildWireguardPeerScript(serverEndpoint = 'vpn.your-isp.example:51820', serverPubKey = '<BACKEND_WG_PUBLIC_KEY>'): string {
  const peerIp = runtimeConfig.wireguardPeerIp || '10.99.0.2';
  return `# WireGuard Management Tunnel (do NOT expose port 8728/443 on WAN!)
/interface wireguard add name="wg-fleitexlink" listen-port=13231 comment="VPN-only fleitexLink Admin"
/ip address add address=${peerIp}/24 interface="wg-fleitexlink"
/interface wireguard peers add interface="wg-fleitexlink" public-key="${serverPubKey}" endpoint-address="${serverEndpoint.split(':')[0]}" endpoint-port=${serverEndpoint.split(':')[1] || '51820'} allowed-address=10.99.0.1/32 persistent-keepalive=25s`;
}

export export function getMikrotikStatusSnapshot(): MikrotikStatusPayload {
  const configured = Boolean(runtimeConfig.host && isSafeRouterHost(runtimeConfig.host));
  return {
    mode: 'standby',
    connected: false,
    latencyMs: null,
    message: configured
      ? 'Router settings are saved. Live readings will appear after a successful read-only discovery through the Ubuntu connector.'
      : 'Router settings are not configured.',
    router: {
      id: getPrimaryRouterId(),
      name: runtimeConfig.name,
      model: 'MikroTik router',
      routerOsVersion: 'Not verified',
      host: runtimeConfig.host || 'Not configured',
      apiPort: runtimeConfig.apiPort,
      protocol: runtimeConfig.protocol,
      location: runtimeConfig.location,
      uplinkProvider: 'Not verified',
      wanIp: 'Not reported',
      wanStatus: 'down',
      cpuPercent: 0,
      memoryPercent: 0,
      memoryUsedMb: 0,
      memoryTotalMb: 0,
      uptime: 'Not available',
      temperatureC: 0,
      wireguardEnabled: runtimeConfig.wireguardEnabled,
      wireguardInterface: 'Not verified',
      wireguardPeerIp: runtimeConfig.wireguardPeerIp,
      vpnOnlyAdmin: runtimeConfig.vpnOnlyAdmin,
      apiUserGroup: 'Not verified',
      secretStatus: maskSecret(runtimeConfig.encryptedPassword),
      encryptionPersistent: isEncryptionKeyPersistent(),
    },
    interfaces: [],
    history: { daily: [], weekly: [], monthly: [] },
    queueLog: Array.from(queueState.values()).slice(-20).reverse(),
    lastCheckedAt: new Date().toISOString(),
  };
}

export function applySimpleQueue(params: {
  customerId: string;
  customerName: string;
  targetIp: string;
  downloadMbps: number;
  uploadMbps: number;
  enabled: boolean;
}) {
  const rateLimit = `${Math.max(1, Math.round(params.uploadMbps))}M/${Math.max(1, Math.round(params.downloadMbps))}M`;
  const entry = {
    id: params.customerId,
    targetIp: params.targetIp || '192.168.88.100',
    customerName: params.customerName,
    rateLimit,
    state: params.enabled ? ('active' as const) : ('disabled' as const),
    appliedAt: new Date().toISOString(),
  };
  queueState.set(params.customerId, entry);

  return {
    success: true,
    mode: runtimeConfig.host ? 'queued_for_router' : 'recorded_locally',
    entry,
    commandPreview: `/queue simple set [find target="${entry.targetIp}/32"] max-limit=${rateLimit} disabled=${params.enabled ? 'no' : 'yes'}`,
  };
}

export async function applySimpleQueueAsync(
  params: {
    customerId: string;
    customerName: string;
    targetIp: string;
    downloadMbps: number;
    uploadMbps: number;
    enabled: boolean;
  },
  tenantId?: string
) {
  const res = applySimpleQueue(params);
  if (isPostgresAuthoritative()) {
    await legacyRepository.upsertSimpleQueue(tenantId || DEFAULT_PLATFORM_TENANT_KEY, {
      ...res.entry,
      commandPreview: res.commandPreview,
    });
  }
  return res;
}

export async function getMikrotikStatusSnapshotAsync(tenantId?: string): Promise<MikrotikStatusPayload> {
  const snap = getMikrotikStatusSnapshot();
  if (!isPostgresAuthoritative()) return snap;

  const scopedTenant = tenantId || DEFAULT_PLATFORM_TENANT_KEY;
  const tenantUuid = resolveTenantUuid(scopedTenant);
  const [queues, routers] = await Promise.all([
    legacyRepository.listSimpleQueues(scopedTenant).catch(() => []),
    routerRepository.listRouters(scopedTenant).catch(() => []),
  ]);
  const primaryRouter = routers[0] || null;
  const latest = primaryRouter
    ? await withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
        const result = await client.query(
          `SELECT j.result, j.created_at
           FROM router_agent_jobs j
           JOIN routers r ON r.id = j.router_id
           WHERE j.tenant_id = $1
             AND (r.id::text = $2 OR r.legacy_id = $2)
             AND j.job_type = 'readonly_discovery'
             AND j.status = 'succeeded'
           ORDER BY j.created_at DESC
           LIMIT 1`,
          [tenantUuid, primaryRouter.id],
        );
        return result.rows[0] || null;
      }).catch(() => null)
    : null;

  const result = (latest?.result || {}) as Record<string, any>;
  const resource = Array.isArray(result.system_resource_print) ? result.system_resource_print[0] : null;
  const hasLiveResource = Boolean(resource && resource['total-memory'] && resource['free-memory']);
  const totalBytes = hasLiveResource ? Number(resource['total-memory']) : 0;
  const freeBytes = hasLiveResource ? Number(resource['free-memory']) : 0;
  const totalMb = totalBytes > 0 ? totalBytes / 1024 / 1024 : 0;
  const usedMb = totalBytes > 0 ? Math.max(0, totalBytes - freeBytes) / 1024 / 1024 : 0;
  const memoryPercent = totalBytes > 0 ? Math.round((usedMb / totalMb) * 100) : 0;
  const cpuPercent = hasLiveResource ? Number(resource['cpu-load'] || 0) : 0;
  const identity = Array.isArray(result.system_identity_print) ? result.system_identity_print[0] : null;
  const defaultRoute = Array.isArray(result.ip_route_print)
    ? result.ip_route_print.find((route: Record<string, string>) => route['dst-address'] === '0.0.0.0/0' && route.active === 'true')
    : null;
  const routerOsVersion = hasLiveResource ? String(resource.version || 'Not reported') : 'Not verified';
  const boardModel = hasLiveResource ? String(resource['board-name'] || 'MikroTik router') : 'MikroTik router';

  return {
    ...snap,
    mode: hasLiveResource ? 'live' : 'standby',
    connected: hasLiveResource,
    message: hasLiveResource
      ? 'Live read-only RouterOS telemetry from the Ubuntu connector. Traffic counters and temperature are not yet reported by this discovery job.'
      : 'No successful RouterOS resource discovery is available yet. Displaying no simulated telemetry.',
    router: {
      ...snap.router,
      name: identity?.name ? String(identity.name) : snap.router.name,
      model: boardModel,
      routerOsVersion,
      wanStatus: defaultRoute ? 'up' : 'down',
      cpuPercent: Number.isFinite(cpuPercent) ? Math.max(0, Math.min(100, cpuPercent)) : 0,
      memoryPercent,
      memoryUsedMb: Number(usedMb.toFixed(1)),
      memoryTotalMb: Number(totalMb.toFixed(1)),
      uptime: hasLiveResource ? String(resource.uptime || 'Not reported') : 'Not available',
    },
    interfaces: [],
    history: { daily: [], weekly: [], monthly: [] },
    queueLog: queues.map((q) => ({
      id: q.id,
      targetIp: q.targetIp,
      customerName: q.customerName,
      rateLimit: q.rateLimit,
      state: q.state,
      appliedAt: q.appliedAt,
    })),
    lastCheckedAt: latest?.created_at ? new Date(latest.created_at).toISOString() : new Date().toISOString(),
  };
}

export function generateBandwidthCsv(_interfaceFilter?: string): string {
  // No RouterOS interface counters are currently collected by the read-only agent.
  // Return an honest empty export instead of inventing historical traffic samples.
  const rows: BandwidthPoint[] = [];

  const escapeCsv = (value: string | number) => {
    const str = String(value);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const header = ['timestamp', 'label', 'interface', 'download_mbps', 'upload_mbps', 'cpu_percent', 'memory_percent'].join(',');
  const lines = rows.map((r) =>
    [
      escapeCsv(r.timestamp),
      escapeCsv(r.label),
      escapeCsv(r.interfaceName),
      r.downloadMbps,
      r.uploadMbps,
      r.cpuPercent,
      r.memoryPercent,
    ].join(',')
  );

  return [header, ...lines].join('\n');
}
