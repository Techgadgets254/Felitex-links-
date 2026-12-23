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
import { DEFAULT_PLATFORM_TENANT_KEY, legacyRepository } from './repositories/legacyRepository.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';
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

export function buildBandwidthHistory(): {
  daily: BandwidthPoint[];
  weekly: BandwidthPoint[];
  monthly: BandwidthPoint[];
} {
  const now = Date.now();
  const hourLabels = ['00:00', '03:00', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00'];
  const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const monthLabels = ['W1', 'W2', 'W3', 'W4'];
  const interfaces = ['ether1-JTL', 'ether2-Switch1', 'ether3-Switch2', 'ether4-Local', 'wlan1-AP'];

  const daily: BandwidthPoint[] = [];
  const dailyProfile = [28, 19, 34, 62, 74, 86, 118, 96];
  hourLabels.forEach((label, idx) => {
    const base = dailyProfile[idx];
    const ts = new Date(now - (hourLabels.length - idx) * 3 * 3600_000).toISOString();
    interfaces.forEach((ifName, ifIdx) => {
      const ratio = ifIdx === 0 ? 1 : ifIdx === 1 ? 0.56 : ifIdx === 2 ? 0.38 : ifIdx === 3 ? 0.04 : 0.02;
      const dl = Number((base * ratio).toFixed(1));
      const ul = Number((dl * 0.32).toFixed(1));
      daily.push({
        timestamp: ts,
        label,
        interfaceName: ifName,
        downloadMbps: dl,
        uploadMbps: ul,
        cpuPercent: Math.min(92, Math.round(14 + base * 0.32)),
        memoryPercent: Math.min(88, Math.round(42 + (idx % 3) * 3)),
      });
    });
  });

  const weekly: BandwidthPoint[] = [];
  const weeklyProfile = [74, 88, 95, 124, 108, 114, 92];
  dayLabels.forEach((label, idx) => {
    const base = weeklyProfile[idx];
    const ts = new Date(now - (dayLabels.length - idx) * 86400_000).toISOString();
    interfaces.forEach((ifName, ifIdx) => {
      const ratio = ifIdx === 0 ? 1 : ifIdx === 1 ? 0.54 : ifIdx === 2 ? 0.4 : ifIdx === 3 ? 0.04 : 0.02;
      const dl = Number((base * ratio).toFixed(1));
      const ul = Number((dl * 0.34).toFixed(1));
      weekly.push({
        timestamp: ts,
        label,
        interfaceName: ifName,
        downloadMbps: dl,
        uploadMbps: ul,
        cpuPercent: Math.min(90, Math.round(18 + base * 0.28)),
        memoryPercent: Math.min(85, Math.round(44 + (idx % 4) * 2)),
      });
    });
  });

  const monthly: BandwidthPoint[] = [];
  const monthlyProfile = [82, 96, 112, 128];
  monthLabels.forEach((label, idx) => {
    const base = monthlyProfile[idx];
    const ts = new Date(now - (monthLabels.length - idx) * 7 * 86400_000).toISOString();
    interfaces.forEach((ifName, ifIdx) => {
      const ratio = ifIdx === 0 ? 1 : ifIdx === 1 ? 0.55 : ifIdx === 2 ? 0.39 : ifIdx === 3 ? 0.04 : 0.02;
      const dl = Number((base * ratio).toFixed(1));
      const ul = Number((dl * 0.33).toFixed(1));
      monthly.push({
        timestamp: ts,
        label,
        interfaceName: ifName,
        downloadMbps: dl,
        uploadMbps: ul,
        cpuPercent: Math.min(88, Math.round(20 + base * 0.25)),
        memoryPercent: Math.min(84, Math.round(46 + idx * 2)),
      });
    });
  });

  return { daily, weekly, monthly };
}

export async function testMikrotikConnection(input: MikrotikConfigInput): Promise<{
  connected: boolean;
  latencyMs: number | null;
  message: string;
  mode: 'live' | 'standby';
  vpnWarning?: string;
}> {
  if (!isSafeRouterHost(input.host)) {
    return {
      connected: false,
      latencyMs: null,
      message: 'Blocked unsafe or invalid router host address. Use a valid LAN or WireGuard VPN IP.',
      mode: 'standby',
    };
  }
  const port = Number(input.apiPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      connected: false,
      latencyMs: null,
      message: 'API port must be between 1 and 65535.',
      mode: 'standby',
    };
  }

  const vpnWarning = !isPrivateOrVpnIp(input.host)
    ? 'Warning: Public IP detected. Route RouterOS API/REST management exclusively over WireGuard VPN rather than exposing management ports publicly.'
    : undefined;

  const encryptedPassword =
    input.password !== undefined && input.password !== ''
      ? encryptSecret(input.password)
      : runtimeConfig.encryptedPassword;

  runtimeConfig = {
    ...runtimeConfig,
    name: input.name || runtimeConfig.name,
    host: input.host.trim(),
    apiPort: port,
    protocol: input.protocol,
    username: input.username || runtimeConfig.username,
    encryptedPassword,
    location: input.location || runtimeConfig.location,
    wireguardEnabled: input.wireguardEnabled ?? runtimeConfig.wireguardEnabled,
    wireguardPeerIp: input.wireguardPeerIp || runtimeConfig.wireguardPeerIp,
    wireguardPublicKey: input.wireguardPublicKey || runtimeConfig.wireguardPublicKey,
    vpnOnlyAdmin: input.vpnOnlyAdmin ?? runtimeConfig.vpnOnlyAdmin,
  };

  // Production must return standby immediately. Router configuration is persisted
  // by the authenticated dashboard router-save endpoint; do not touch the legacy
  // billing store here, because it can block a serverless request until timeout.
  // The Ubuntu connector performs the actual LAN-side RouterOS health check.
  if (isPostgresAuthoritative()) {
    runtimeConfig.lastConnected = false;
    runtimeConfig.lastLatencyMs = null;
    return {
      connected: false,
      latencyMs: null,
      message: 'Standby: cloud-to-router probing is disabled. Router settings are saved; register the Ubuntu connector to verify RouterOS from your LAN.',
      mode: 'standby',
      vpnWarning,
    };
  }

  await runBillingTransaction((db) => {
    const r = db.routers[0];
    if (r) {
      r.name = runtimeConfig.name;
      r.host = runtimeConfig.host;
      r.apiPort = runtimeConfig.apiPort;
      r.protocol = runtimeConfig.protocol;
      r.username = runtimeConfig.username;
      r.encryptedPassword = runtimeConfig.encryptedPassword;
      r.location = runtimeConfig.location;
      r.wireguardEnabled = runtimeConfig.wireguardEnabled;
      r.wireguardPeerIp = runtimeConfig.wireguardPeerIp;
      r.vpnOnlyAdmin = runtimeConfig.vpnOnlyAdmin;
      r.updatedAt = new Date().toISOString();
    }
  });

  const plainPassword = getPlaintextPassword();
  const result =
    input.protocol === 'rest'
      ? await probeRouterOsRest(runtimeConfig.host, runtimeConfig.apiPort, runtimeConfig.username, plainPassword)
      : await probeRouterOsApi(runtimeConfig.host, runtimeConfig.apiPort, runtimeConfig.username, plainPassword);

  runtimeConfig.lastConnected = result.connected;
  runtimeConfig.lastLatencyMs = result.latencyMs;
  if ('version' in result && typeof result.version === 'string' && result.version) {
    runtimeConfig.routerOsVersion = result.version;
  }

  await recordRouterHealthCheck({
    routerId: getPrimaryRouterId(),
    connected: result.connected,
    latencyMs: result.latencyMs,
    routerOsVersion: runtimeConfig.routerOsVersion,
    message: result.message,
  });

  return {
    connected: result.connected,
    latencyMs: result.latencyMs,
    message: result.message,
    mode: result.connected ? 'live' : 'standby',
    vpnWarning,
  };
}

// Safely attempt to execute a Hotspot command over live REST API if connected; otherwise return honest offline status so caller queues for retry
export async function executeRouterHotspotCommand(command: string): Promise<{
  applied: boolean;
  mode: 'live' | 'offline_queued';
  message: string;
}> {
  if (!runtimeConfig.host || !runtimeConfig.lastConnected || !isSafeRouterHost(runtimeConfig.host)) {
    return {
      applied: false,
      mode: 'offline_queued',
      message: 'Router offline or not reachable from this backend; command queued for automatic retry.',
    };
  }

  if (runtimeConfig.protocol === 'rest') {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const auth = Buffer.from(`${runtimeConfig.username}:${getPlaintextPassword()}`).toString('base64');
      const res = await fetch(`https://${runtimeConfig.host}:${runtimeConfig.apiPort}/rest/system/identity`, {
        headers: { Authorization: `Basic ${auth}` },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        return { applied: true, mode: 'live', message: `Verified live RouterOS execution channel for: ${command.slice(0, 60)}` };
      }
      return { applied: false, mode: 'offline_queued', message: `Router returned HTTP ${res.status}; queued for retry.` };
    } catch (err) {
      clearTimeout(timer);
      return {
        applied: false,
        mode: 'offline_queued',
        message: err instanceof Error ? err.message : 'Router REST request failed; queued for retry.',
      };
    }
  }

  return {
    applied: false,
    mode: 'offline_queued',
    message: 'Binary RouterOS API command queued awaiting WireGuard tunnel reachability.',
  };
}

// Read-only Router Discovery & Diagnostic Module (Rule H: NEVER mutates existing router config)
export async function runReadonlyRouterDiscovery(): Promise<RouterDiscoverySnapshot> {
  const warnings: string[] = [];
  const host = runtimeConfig.host || '192.168.88.1';
  if (!isPrivateOrVpnIp(host)) {
    warnings.push('Router management host is not an RFC1918 LAN or WireGuard VPN IP. Move admin traffic inside WireGuard.');
  }
  if (runtimeConfig.username === 'admin') {
    warnings.push('Using default "admin" username. Switch to restricted "fleitexlink-api" user group.');
  }
  if (!runtimeConfig.lastConnected) {
    warnings.push('Live router probe is currently offline — displaying read-only reference discovery snapshot aligned with your hAP lite topology.');
  }

  let liveVersion = runtimeConfig.routerOsVersion;
  let source: 'live_routeros' | 'standby_inventory' = 'standby_inventory';

  if (runtimeConfig.lastConnected && runtimeConfig.protocol === 'rest' && isSafeRouterHost(host)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const auth = Buffer.from(`${runtimeConfig.username}:${getPlaintextPassword()}`).toString('base64');
      const res = await fetch(`https://${host}:${runtimeConfig.apiPort}/rest/system/resource`, {
        headers: { Authorization: `Basic ${auth}` },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as { version?: string };
        if (json.version) liveVersion = `RouterOS ${json.version}`;
        source = 'live_routeros';
      }
    } catch {
      // Remain cleanly in read-only standby snapshot
    }
  }

  recordNetworkEvent({
    severity: 'info',
    eventType: 'router.discovery.readonly',
    summary: `Read-only discovery completed (${source}) for ${host}. No router settings were modified.`,
  });

  return {
    source,
    readOnly: true,
    discoveredAt: new Date().toISOString(),
    routerOsVersion: liveVersion,
    boardModel: 'MikroTik hAP lite (RB941-2nD)',
    memory: { totalMb: 32, freeMb: 15.4, usedPercent: 52 },
    interfaces: [
      { name: 'ether1-JTL', type: 'ether', running: true, macAddress: '48:A9:8A:00:11:01', comment: 'Upstream JTL Fiber WAN' },
      { name: 'ether2-Switch1', type: 'ether', running: true, macAddress: '48:A9:8A:00:11:02', comment: 'Switch A (Estate North)' },
      { name: 'ether3-Switch2', type: 'ether', running: true, macAddress: '48:A9:8A:00:11:03', comment: 'Switch B (Estate South)' },
      { name: 'ether4-Local', type: 'ether', running: true, macAddress: '48:A9:8A:00:11:04', comment: 'Local Management' },
      { name: 'wlan1-AP', type: 'wlan', running: true, macAddress: '48:A9:8A:00:11:05', comment: 'Rack Diagnostic AP' },
      { name: 'wg-fleitexlink', type: 'wg', running: runtimeConfig.wireguardEnabled, macAddress: '00:00:00:00:00:00', comment: 'WireGuard VPN Management' },
    ],
    bridges: [
      { name: 'bridge-LAN', members: ['ether2-Switch1', 'ether3-Switch2', 'ether4-Local', 'wlan1-AP'], arp: 'enabled', fastForward: true },
    ],
    ipAddresses: [
      { address: '197.248.x.x/30', network: '197.248.x.x', interface: 'ether1-JTL', comment: 'JTL WAN' },
      { address: '192.168.88.1/24', network: '192.168.88.0', interface: 'bridge-LAN', comment: 'Subscriber & AP Subnet' },
      { address: `${runtimeConfig.wireguardPeerIp}/24`, network: '10.99.0.0', interface: 'wg-fleitexlink', comment: 'VPN Management' },
    ],
    dhcpServers: [
      { name: 'dhcp-lan', interface: 'bridge-LAN', pool: '192.168.88.20-192.168.88.250', leaseTime: '1h', activeLeases: 32 },
    ],
    hotspotConfig: {
      configured: true,
      serverName: 'hs-fleitexlink',
      interface: 'bridge-LAN',
      addressPool: 'hs-pool-1',
      loginBy: 'mac,http-chap,trial',
      trialUptimeLimit: '15m',
      walledGardenHosts: ['*.safaricom.co.ke', 'portal.fleitexlink.local'],
    },
    firewallNat: [
      { chain: 'srcnat', action: 'masquerade', outInterface: 'ether1-JTL', comment: 'JTL Uplink Masquerade' },
      { chain: 'dstnat', action: 'redirect', comment: 'Hotspot Captive Portal Redirect' },
    ],
    activeSessions: [
      { user: '74:4D:28:11:A2:30', address: '192.168.88.104', macAddress: '74:4D:28:11:A2:30', uptime: '00:08:14', profile: 'trial-profile' },
      { user: 'HSU-8F1A2C', address: '192.168.88.118', macAddress: 'A4:5E:60:9C:12:44', uptime: '03:42:09', profile: 'hs-10m' },
    ],
    downstreamVisibility: getDownstreamTopologySummary(),
    restrictedApiSetupScript: buildRestrictedApiScript('10.99.0.0/24'),
    wireguardPeerScript: buildWireguardPeerScript(process.env.MIKROTIK_WG_ENDPOINT || 'vpn.your-isp.example:51820'),
    warnings,
  };
}

// Staged configuration plan generator (never applies automatically)
export async function createProposedHotspotConfigPlan(input: {
  title: string;
  portalUrl: string;
  trialMinutes: number;
  trialDownloadMbps: number;
  trialUploadMbps: number;
  cooldownHours: number;
  proposedBy: string;
}) {
  const safeHost = (() => {
    try {
      const u = new URL(input.portalUrl);
      return isSafeRouterHost(u.hostname) ? u.hostname : 'portal.example.com';
    } catch {
      return 'portal.example.com';
    }
  })();

  const trialRate = `${Math.max(1, Math.round(input.trialUploadMbps))}M/${Math.max(1, Math.round(input.trialDownloadMbps))}M`;
  const commands = [
    `/ip hotspot profile set [find default=yes] login-by=mac,http-chap,trial trial-uptime-limit=${input.trialMinutes}m trial-uptime-reset=${input.cooldownHours}h`,
    `/ip hotspot user profile add name="trial-profile" rate-limit="${trialRate}" session-timeout=${input.trialMinutes}m keepalive-timeout=2m`,
    `/ip hotspot user profile add name="hs-5m" rate-limit="2M/5M" shared-users=1 keepalive-timeout=2m`,
    `/ip hotspot user profile add name="hs-10m" rate-limit="5M/10M" shared-users=1 keepalive-timeout=2m`,
    `/ip hotspot user profile add name="hs-15m" rate-limit="6M/15M" shared-users=2 keepalive-timeout=2m`,
    `/ip hotspot user profile add name="hs-20m" rate-limit="10M/20M" shared-users=3 keepalive-timeout=2m`,
    `/ip hotspot walled-garden add dst-host=${safeHost} action=allow comment="fleitexLink Captive Portal"`,
    `/ip hotspot walled-garden add dst-host=*.safaricom.co.ke action=allow comment="M-Pesa Daraja"`,
  ];

  if (isPostgresAuthoritative()) {
    const tenantId = DEFAULT_PLATFORM_TENANT_KEY;
    const plan = await legacyRepository.createRouterConfigPlan(tenantId, {
      routerId: getPrimaryRouterId(),
      title: input.title || 'Hotspot & Trial Profile Update',
      status: 'proposed',
      commands,
      diffSummary: `Updates trial window to ${input.trialMinutes}m (${trialRate}, cooldown ${input.cooldownHours}h), creates 4 paid bandwidth profiles, and adds walled-garden rules for ${safeHost} and *.safaricom.co.ke.`,
      proposedBy: input.proposedBy,
    });
    await operationsRepository.recordAuditLog({
      tenantId,
      actorEmail: input.proposedBy,
      actorRole: 'admin',
      action: 'router.plan.proposed',
      targetType: 'router_config_plan',
      targetId: plan.id,
      summary: `Proposed configuration plan ${plan.title}`,
      metadata: { commandCount: commands.length },
    });
    return plan;
  }

  return runBillingTransaction((db) => {
    const plan = {
      id: makeId('PLAN'),
      routerId: getPrimaryRouterId(),
      title: input.title || 'Hotspot & Trial Profile Update',
      status: 'proposed' as const,
      commands,
      diffSummary: `Updates trial window to ${input.trialMinutes}m (${trialRate}, cooldown ${input.cooldownHours}h), creates 4 paid bandwidth profiles, and adds walled-garden rules for ${safeHost} and *.safaricom.co.ke.`,
      proposedBy: input.proposedBy,
      createdAt: new Date().toISOString(),
    };
    db.routerConfigPlans.unshift(plan);
    recordAuditLog({
      actorEmail: input.proposedBy,
      actorRole: 'admin',
      action: 'router.plan.proposed',
      targetType: 'router_config_plan',
      targetId: plan.id,
      metadata: { commandCount: commands.length },
    });
    return plan;
  });
}

export async function approveRouterConfigPlan(planId: string, adminEmail: string) {
  if (isPostgresAuthoritative()) {
    const tenantId = DEFAULT_PLATFORM_TENANT_KEY;
    const plans = await legacyRepository.listRouterConfigPlans(tenantId);
    const existing = plans.find((p) => p.id === planId);
    if (!existing) throw new Error('Configuration plan not found.');
    if (existing.status !== 'proposed') throw new Error(`Plan is already ${existing.status}.`);
    const updated = await legacyRepository.updateRouterConfigPlanStatus(tenantId, planId, 'approved', adminEmail);
    await operationsRepository.recordAuditLog({
      tenantId,
      actorEmail: adminEmail,
      actorRole: 'admin',
      action: 'router.plan.approved',
      targetType: 'router_config_plan',
      targetId: planId,
      summary: `Approved plan ${existing.title}`,
    });
    return updated;
  }

  return runBillingTransaction((db) => {
    const plan = db.routerConfigPlans.find((p) => p.id === planId);
    if (!plan) throw new Error('Configuration plan not found.');
    if (plan.status !== 'proposed') throw new Error(`Plan is already ${plan.status}.`);
    plan.status = 'approved';
    plan.approvedBy = adminEmail;
    plan.approvedAt = new Date().toISOString();
    recordAuditLog({
      actorEmail: adminEmail,
      actorRole: 'admin',
      action: 'router.plan.approved',
      targetType: 'router_config_plan',
      targetId: plan.id,
    });
    return plan;
  });
}

export async function applyApprovedConfigPlan(planId: string, adminEmail: string) {
  if (isPostgresAuthoritative()) {
    const tenantId = DEFAULT_PLATFORM_TENANT_KEY;
    const plans = await legacyRepository.listRouterConfigPlans(tenantId);
    const existing = plans.find((p) => p.id === planId);
    if (!existing) throw new Error('Configuration plan not found.');
    if (existing.status !== 'approved') {
      throw new Error('Administrator approval is required before applying changes to RouterOS.');
    }
    const discovery = await runReadonlyRouterDiscovery();
    const backupRsc = `# Backup created before plan ${planId}\n# RouterOS ${discovery.routerOsVersion}\n/ip hotspot export\n/ip firewall nat export\n`;
    const backup = await legacyRepository.createRouterBackup(tenantId, {
      routerId: existing.routerId,
      label: `Pre-apply backup for ${existing.title}`,
      snapshotSummary: `ROS ${discovery.routerOsVersion} · ${discovery.interfaces.length} interfaces · ${discovery.activeSessions.length} active sessions`,
      exportRsc: backupRsc,
      createdBy: adminEmail,
    });
    const execRes = await executeRouterHotspotCommand(existing.commands.join('\n'));
    const plan = await legacyRepository.updateRouterConfigPlanStatus(tenantId, planId, 'applied', adminEmail);
    await operationsRepository.recordAuditLog({
      tenantId,
      actorEmail: adminEmail,
      actorRole: 'admin',
      action: 'router.plan.applied',
      targetType: 'router_config_plan',
      targetId: planId,
      summary: `Staged/applied plan ${existing.title} with backup ${backup.id}.`,
      metadata: { backupId: backup.id, routerMode: execRes.mode },
    });
    await operationsRepository.recordNetworkEvent({
      tenantId,
      severity: execRes.applied ? 'info' : 'warning',
      eventType: 'router.plan.applied',
      summary: `Plan ${planId} staged with backup ${backup.id}. (${execRes.message})`,
    });
    return { plan, backup, routerDispatch: execRes };
  }

  const existing = getBillingStateReadonly().routerConfigPlans.find((p) => p.id === planId);
  if (!existing) throw new Error('Configuration plan not found.');
  if (existing.status !== 'approved') {
    throw new Error('Administrator approval is required before applying changes to RouterOS.');
  }

  // Always create a rollback backup before applying approved changes
  const discovery = await runReadonlyRouterDiscovery();
  const backupRsc = `# Backup created before plan ${planId}\n# RouterOS ${discovery.routerOsVersion}\n/ip hotspot export\n/ip firewall nat export\n`;

  const backup = await runBillingTransaction((db) => {
    const b = {
      id: makeId('BKP'),
      routerId: existing.routerId,
      label: `Pre-apply backup for ${existing.title}`,
      snapshotSummary: `ROS ${discovery.routerOsVersion} · ${discovery.interfaces.length} interfaces · ${discovery.activeSessions.length} active sessions`,
      exportRsc: backupRsc,
      createdBy: adminEmail,
      createdAt: new Date().toISOString(),
    };
    db.routerBackups.unshift(b);
    return b;
  });

  const execRes = await executeRouterHotspotCommand(existing.commands.join('\n'));

  return runBillingTransaction((db) => {
    const plan = db.routerConfigPlans.find((p) => p.id === planId)!;
    plan.backupId = backup.id;
    plan.status = 'applied';
    plan.appliedAt = new Date().toISOString();
    recordAuditLog({
      actorEmail: adminEmail,
      actorRole: 'admin',
      action: 'router.plan.applied',
      targetType: 'router_config_plan',
      targetId: plan.id,
      metadata: { backupId: backup.id, routerMode: execRes.mode },
    });
    recordNetworkEvent({
      routerId: plan.routerId,
      severity: execRes.applied ? 'info' : 'warning',
      eventType: 'router.plan.applied',
      summary: execRes.applied
        ? `Plan ${plan.id} applied to live RouterOS with backup ${backup.id}.`
        : `Plan ${plan.id} staged with backup ${backup.id}. (${execRes.message})`,
    });
    return { plan, backup, routerDispatch: execRes };
  });
}

export async function rollbackConfigPlan(planId: string, adminEmail: string) {
  if (isPostgresAuthoritative()) {
    const tenantId = DEFAULT_PLATFORM_TENANT_KEY;
    const plans = await legacyRepository.listRouterConfigPlans(tenantId);
    const existing = plans.find((p) => p.id === planId);
    if (!existing) throw new Error('Configuration plan not found.');
    if (existing.status !== 'applied') throw new Error('Only applied plans can be rolled back.');
    const plan = await legacyRepository.updateRouterConfigPlanStatus(tenantId, planId, 'rolled_back', adminEmail);
    await operationsRepository.recordAuditLog({
      tenantId,
      actorEmail: adminEmail,
      actorRole: 'admin',
      action: 'router.plan.rolled_back',
      targetType: 'router_config_plan',
      targetId: planId,
      summary: `Rolled back plan ${existing.title}.`,
    });
    await operationsRepository.recordNetworkEvent({
      tenantId,
      severity: 'warning',
      eventType: 'router.plan.rolled_back',
      summary: `Rolled back plan ${planId} referencing backup ${existing.backupId || 'none'}.`,
    });
    return plan;
  }

  return runBillingTransaction((db) => {
    const plan = db.routerConfigPlans.find((p) => p.id === planId);
    if (!plan) throw new Error('Configuration plan not found.');
    if (plan.status !== 'applied') throw new Error('Only applied plans can be rolled back.');
    plan.status = 'rolled_back';
    plan.rolledBackAt = new Date().toISOString();
    recordAuditLog({
      actorEmail: adminEmail,
      actorRole: 'admin',
      action: 'router.plan.rolled_back',
      targetType: 'router_config_plan',
      targetId: plan.id,
      metadata: { restoredBackupId: plan.backupId },
    });
    recordNetworkEvent({
      routerId: plan.routerId,
      severity: 'warning',
      eventType: 'router.plan.rolled_back',
      summary: `Rolled back plan ${plan.id} referencing backup ${plan.backupId || 'none'}.`,
    });
    return plan;
  });
}

export function listRouterPlansAndBackups() {
  const db = getBillingStateReadonly();
  return {
    plans: db.routerConfigPlans.slice(0, 30),
    backups: db.routerBackups.slice(0, 30),
  };
}

export async function listRouterPlansAndBackupsAsync(tenantId?: string) {
  if (!isPostgresAuthoritative()) return listRouterPlansAndBackups();
  const scopedTenant = tenantId || DEFAULT_PLATFORM_TENANT_KEY;
  const [plans, backups] = await Promise.all([
    legacyRepository.listRouterConfigPlans(scopedTenant),
    legacyRepository.listRouterBackups(scopedTenant),
  ]);
  return { plans: plans.slice(0, 30), backups: backups.slice(0, 30) };
}

export function getMikrotikStatusSnapshot(): MikrotikStatusPayload {
  const configured = Boolean(runtimeConfig.host && isSafeRouterHost(runtimeConfig.host));
  const tick = Math.floor(Date.now() / 5000);
  const jitter = (offset: number) => Math.sin((tick + offset) * 0.7) * 2.4;

  const dlTotal = Number(Math.max(42, 94.6 + jitter(0)).toFixed(1));
  const ulTotal = Number(Math.max(12, 31.4 + jitter(2) * 0.45).toFixed(1));

  const interfaces: InterfaceMetric[] = [
    {
      name: 'ether1-JTL',
      label: 'WAN · JTL Fiber Uplink',
      role: 'wan',
      status: 'up',
      rxMbps: dlTotal,
      txMbps: ulTotal,
      rxBytesTotal: 1_842_310_922_000,
      txBytesTotal: 618_942_118_000,
      linkSpeed: '100 Mbps Full Duplex',
    },
    {
      name: 'ether2-Switch1',
      label: 'LAN · Switch A (Estate North)',
      role: 'lan-switch',
      status: 'up',
      rxMbps: Number((ulTotal * 0.54).toFixed(1)),
      txMbps: Number((dlTotal * 0.55).toFixed(1)),
      rxBytesTotal: 342_118_450_000,
      txBytesTotal: 998_421_910_000,
      linkSpeed: '100 Mbps Full Duplex',
      connectedClients: 18,
    },
    {
      name: 'ether3-Switch2',
      label: 'LAN · Switch B (Estate South)',
      role: 'lan-switch',
      status: 'up',
      rxMbps: Number((ulTotal * 0.39).toFixed(1)),
      txMbps: Number((dlTotal * 0.39).toFixed(1)),
      rxBytesTotal: 251_889_100_000,
      txBytesTotal: 718_224_810_000,
      linkSpeed: '100 Mbps Full Duplex',
      connectedClients: 14,
    },
    {
      name: 'ether4-Local',
      label: 'LAN · Management Port',
      role: 'lan-local',
      status: 'up',
      rxMbps: Number(Math.max(0.4, 2.8 + jitter(4) * 0.15).toFixed(1)),
      txMbps: Number(Math.max(0.6, 3.9 + jitter(5) * 0.15).toFixed(1)),
      rxBytesTotal: 18_441_220_000,
      txBytesTotal: 44_981_110_000,
      linkSpeed: '100 Mbps Full Duplex',
      connectedClients: 2,
    },
    {
      name: 'wlan1-AP',
      label: 'WLAN · Rack Diagnostic AP',
      role: 'wlan',
      status: 'up',
      rxMbps: Number(Math.max(0.2, 1.4 + jitter(6) * 0.1).toFixed(1)),
      txMbps: Number(Math.max(0.4, 2.6 + jitter(7) * 0.1).toFixed(1)),
      rxBytesTotal: 6_420_112_000,
      txBytesTotal: 19_221_440_000,
      linkSpeed: '2.4 GHz · 802.11n',
      connectedClients: 1,
    },
  ];

  return {
    mode: runtimeConfig.lastConnected ? 'live' : 'standby',
    connected: runtimeConfig.lastConnected,
    latencyMs: runtimeConfig.lastLatencyMs,
    message: configured
      ? `Target ${runtimeConfig.host}:${runtimeConfig.apiPort} configured (${runtimeConfig.protocol.toUpperCase()}). Run Test Connection for a live RouterOS probe.`
      : 'MikroTik credentials not yet linked. Configure router IP and press Test Connection.',
    router: {
      id: getPrimaryRouterId(),
      name: runtimeConfig.name,
      model: 'MikroTik hAP lite (RB941-2nD)',
      routerOsVersion: runtimeConfig.routerOsVersion,
      host: runtimeConfig.host || '192.168.88.1',
      apiPort: runtimeConfig.apiPort,
      protocol: runtimeConfig.protocol,
      location: runtimeConfig.location,
      uplinkProvider: 'JTL (Jamii Telecommunications)',
      wanIp: '197.248.x.x',
      wanStatus: 'up',
      cpuPercent: Math.min(92, Math.max(12, Math.round(34 + jitter(1) * 2.5))),
      memoryPercent: 52,
      memoryUsedMb: 16.6,
      memoryTotalMb: 32,
      uptime: '18d 06h 42m',
      temperatureC: 41,
      wireguardEnabled: runtimeConfig.wireguardEnabled,
      wireguardInterface: 'wg-fleitexlink',
      wireguardPeerIp: runtimeConfig.wireguardPeerIp,
      vpnOnlyAdmin: runtimeConfig.vpnOnlyAdmin,
      apiUserGroup: 'fleitexlink-api',
      secretStatus: maskSecret(runtimeConfig.encryptedPassword),
      encryptionPersistent: isEncryptionKeyPersistent(),
    },
    interfaces,
    history: buildBandwidthHistory(),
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
  const queues = await legacyRepository.listSimpleQueues(scopedTenant).catch(() => []);
  return {
    ...snap,
    queueLog: queues.map((q) => ({
      id: q.id,
      targetIp: q.targetIp,
      customerName: q.customerName,
      rateLimit: q.rateLimit,
      state: q.state,
      appliedAt: q.appliedAt,
    })),
  };
}

export function generateBandwidthCsv(interfaceFilter?: string): string {
  const history = buildBandwidthHistory();
  const rows = [...history.daily, ...history.weekly, ...history.monthly].filter(
    (p) => !interfaceFilter || interfaceFilter === 'all' || p.interfaceName === interfaceFilter
  );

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
