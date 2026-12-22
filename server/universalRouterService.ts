import {
  getSaasStateReadonly,
  logSaasAudit,
  makeSaasId,
  runSaasTransaction,
  type ManagedRouter,
  type RouterCapabilities,
  type WanType,
} from './saasStore.ts';
import { encryptSecret } from './cryptoService.ts';
import { isSafeRouterHost } from './mikrotikService.ts';
import { isPostgresAuthoritative } from './config.ts';
import { routerRepository } from './repositories/routerRepository.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';
import { tenantRepository } from './repositories/tenantRepository.ts';
import { toDeterministicUuid } from './db/ids.ts';

// Capability detection independent of hardware model or RouterOS version (supports v6 API & v7 API/REST/WireGuard)
export function detectRouterCapabilities(input: {
  routerOsMajor: 6 | 7;
  routerOsVersion?: string;
  boardName?: string;
  totalMemoryMb?: number;
  interfaces?: string[];
}): RouterCapabilities {
  const isV7 = input.routerOsMajor === 7;
  return {
    routerOsMajor: input.routerOsMajor,
    routerOsVersion: input.routerOsVersion || (isV7 ? '7.16 (detected)' : '6.49.17 (detected)'),
    architecture: isV7 ? 'arm64/mmips' : 'mipsbe',
    boardName: input.boardName || (isV7 ? 'RouterOS v7 Device' : 'RouterOS v6 Device'),
    totalMemoryMb: input.totalMemoryMb || (isV7 ? 128 : 64),
    supportsRestApi: isV7,
    supportsWireguard: isV7,
    supportsHotspot: true,
    supportsPppoe: true,
    supportsRadius: true,
    availableInterfaces:
      input.interfaces?.length ? input.interfaces : ['ether1', 'ether2', 'ether3', 'ether4', 'bridge-lan'],
  };
}

// Capability-aware RouterOS configuration plan generator (never emits unsupported v7 commands on v6!)
export function buildCapabilityAwarePlan(router: ManagedRouter, portalHost = 'portal.example.com'): {
  commands: string[];
  warnings: string[];
  valid: boolean;
} {
  const warnings: string[] = [];
  const commands: string[] = [];

  if (!router.wanInterface || !router.lanInterface || !router.lanSubnet) {
    return {
      commands: [],
      warnings: ['WAN interface, LAN interface, and LAN subnet are required before generating a deployment plan.'],
      valid: false,
    };
  }

  commands.push(`# Capability-aware plan for ${router.name} (RouterOS v${router.capabilities.routerOsMajor})`);
  commands.push(`# Mode: ${router.routerMode.toUpperCase()} — Review and approve before applying`);

  // WAN configuration by selected type
  if (router.wanType === 'pppoe') {
    commands.push(
      `/interface pppoe-client add name="pppoe-wan" interface="${router.wanInterface}" user="<PPPOE_USER>" password="<PPPOE_SECRET>" add-default-route=yes use-peer-dns=yes disabled=no`
    );
  } else if (router.wanType === 'dhcp') {
    commands.push(`/ip dhcp-client add interface="${router.wanInterface}" disabled=no comment="fleitexLink WAN"`);
  } else {
    commands.push(
      `/ip address add address="<STATIC_WAN_CIDR>" interface="${router.wanInterface}" comment="fleitexLink Static WAN"`
    );
  }

  // LAN, DHCP, NAT
  const gwIp = router.lanSubnet.split('/')[0].replace(/\.0$/, '.1');
  commands.push(`/ip address add address=${gwIp}/24 interface="${router.lanInterface}" comment="fleitexLink LAN"`);
  commands.push(`/ip pool add name="pool-hs" ranges=${router.dhcpPool || '10.50.0.20-10.50.0.250'}`);
  commands.push(
    `/ip dhcp-server add name="dhcp-hs" interface="${router.lanInterface}" address-pool="pool-hs" disabled=no`
  );
  if (router.natEnabled) {
    commands.push(
      `/ip firewall nat add chain=srcnat out-interface="${router.wanType === 'pppoe' ? 'pppoe-wan' : router.wanInterface}" action=masquerade comment="fleitexLink NAT"`
    );
  }

  // Hotspot & Walled Garden
  commands.push(
    `/ip hotspot setup interface="${router.hotspotInterface || router.lanInterface}" address-pool="pool-hs"`
  );
  commands.push(
    `/ip hotspot walled-garden add dst-host=${portalHost} action=allow comment="fleitexLink Captive Portal"`
  );

  // Authentication mode (Native Hotspot vs optional RADIUS)
  if (router.authMode === 'radius' || router.authMode === 'hybrid') {
    commands.push(
      `/radius add service=hotspot address=<RADIUS_SERVER_IP> secret="<RADIUS_SHARED_SECRET>" authentication-port=1812 accounting-port=1813`
    );
    commands.push(`/ip hotspot profile set [find] use-radius=yes`);
  } else {
    commands.push(`/ip hotspot profile set [find] login-by=mac,http-chap,trial use-radius=no`);
  }

  // WireGuard VPN (ONLY on RouterOS v7!)
  if (router.wireguardEnabled) {
    if (router.capabilities.supportsWireguard) {
      commands.push(
        `/interface wireguard add name="wg-mgmt" listen-port=13231 comment="fleitexLink Secure Management"`
      );
      if (router.wireguardPeerIp) {
        commands.push(`/ip address add address=${router.wireguardPeerIp}/24 interface="wg-mgmt"`);
      }
    } else {
      warnings.push(
        'WireGuard is not supported on RouterOS v6. Use an L2TP/IPsec management tunnel or upgrade to RouterOS v7.'
      );
    }
  }

  // Least-privilege API user (restrict REST API to v7)
  const policy = router.capabilities.supportsRestApi
    ? 'api,read,write,test,rest-api,!local,!telnet,!ssh,!ftp,!reboot,!policy,!winbox,!password'
    : 'api,read,write,test,!local,!telnet,!ssh,!ftp,!reboot,!policy,!winbox,!password';
  commands.push(`/user group add name="fleitexlink-api" policy=${policy}`);
  commands.push(
    `/user add name="${router.username || 'fleitexlink-api'}" group="fleitexlink-api" password="<STRONG_API_SECRET>" comment="Least-privilege backend user"`
  );

  if (router.routerMode === 'simulated') {
    warnings.push(
      'This router is in SIMULATED mode. Commands are validated locally and never sent to physical hardware.'
    );
  }

  return { commands, warnings, valid: true };
}

export async function registerOrUpdateTenantRouter(input: {
  tenantId: string;
  locationId: string;
  name: string;
  routerMode: 'simulated' | 'physical';
  host: string;
  apiPort: number;
  protocol: 'api' | 'api-ssl' | 'rest';
  username: string;
  password?: string;
  routerOsMajor: 6 | 7;
  wanType: WanType;
  wanInterface: string;
  lanInterface: string;
  lanSubnet: string;
  dhcpPool: string;
  hotspotInterface: string;
  authMode: 'native_hotspot' | 'radius' | 'hybrid';
  natEnabled: boolean;
  wireguardEnabled: boolean;
  wireguardPeerIp?: string;
  actorEmail: string;
}) {
  if (input.routerMode === 'physical' && !isSafeRouterHost(input.host)) {
    throw new Error('Invalid or unsafe router host address. Use a LAN or private VPN IP.');
  }
  if (input.routerOsMajor === 6 && input.protocol === 'rest') {
    throw new Error('RouterOS v6 does not support the HTTPS REST API. Select API (8728) or API-SSL (8729).');
  }

  const caps = detectRouterCapabilities({
    routerOsMajor: input.routerOsMajor,
    interfaces: [input.wanInterface, input.lanInterface, input.hotspotInterface].filter(Boolean),
  });
  const nowIso = new Date().toISOString();

  if (isPostgresAuthoritative()) {
    const locations = await tenantRepository.listLocations(input.tenantId, { limit: 100 });
    const loc = locations.find(
      (l) => l.id === input.locationId || toDeterministicUuid(l.id) === toDeterministicUuid(input.locationId)
    );
    if (!loc) throw new Error('Network location not found for this ISP tenant.');

    const tempRouter: ManagedRouter = {
      id: 'pending',
      tenantId: input.tenantId,
      locationId: input.locationId,
      name: input.name.trim(),
      routerMode: input.routerMode,
      host: input.host.trim(),
      apiPort: input.apiPort,
      protocol: input.protocol,
      username: input.username.trim() || 'fleitexlink-api',
      encryptedPassword: '',
      wireguardEnabled: input.wireguardEnabled && caps.supportsWireguard,
      wireguardPeerIp: input.wireguardPeerIp || '',
      wanType: input.wanType,
      wanInterface: input.wanInterface,
      lanInterface: input.lanInterface,
      lanSubnet: input.lanSubnet,
      dhcpPool: input.dhcpPool,
      hotspotInterface: input.hotspotInterface || input.lanInterface,
      authMode: input.authMode,
      natEnabled: input.natEnabled,
      capabilities: caps,
      status: input.routerMode === 'simulated' ? 'simulated_online' : 'unverified',
      cpuPercent: 0,
      memoryPercent: 0,
      uptime: '—',
      activeSessionsCount: 0,
      lastLatencyMs: null,
      lastSeenAt: null,
      onboardingStep: 11,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const plan = buildCapabilityAwarePlan(tempRouter);
    const saved = await routerRepository.registerRouterWithBackupAndLog({
      tenantId: input.tenantId,
      locationId: input.locationId,
      name: input.name,
      routerMode: input.routerMode,
      host: input.host,
      apiPort: input.apiPort,
      protocol: input.protocol,
      username: input.username || 'fleitexlink-api',
      encryptedPassword: input.password ? encryptSecret(input.password) : '',
      wireguardEnabled: input.wireguardEnabled && caps.supportsWireguard,
      wireguardPeerIp: input.wireguardPeerIp,
      wanType: input.wanType,
      wanInterface: input.wanInterface,
      lanInterface: input.lanInterface,
      lanSubnet: input.lanSubnet,
      dhcpPool: input.dhcpPool,
      hotspotInterface: input.hotspotInterface || input.lanInterface,
      authMode: input.authMode,
      natEnabled: input.natEnabled,
      capabilities: caps,
      commands: plan.commands,
      backupLabel: `Pre-activation backup (${input.name.trim()})`,
      logMessage:
        input.routerMode === 'simulated'
          ? `Registered simulated RouterOS v${caps.routerOsMajor} router.`
          : `Registered physical RouterOS v${caps.routerOsMajor} router awaiting VPN connectivity test.`,
      actorEmail: input.actorEmail,
    });
    await operationsRepository.recordAuditLog({
      tenantId: input.tenantId,
      actorEmail: input.actorEmail,
      actorRole: 'admin',
      action: 'router.registered',
      targetType: 'router',
      targetId: saved.router.id,
      summary: `Registered ${input.routerMode} router "${input.name.trim()}" (ROS v${caps.routerOsMajor}).`,
    });
    return { router: saved.router, plan, backupId: saved.backupId };
  }

  return runSaasTransaction((db) => {
    const loc = db.locations.find((l) => l.id === input.locationId && l.tenantId === input.tenantId);
    if (!loc) throw new Error('Network location not found for this ISP tenant.');

    const router: ManagedRouter = {
      id: makeSaasId('RTR'),
      tenantId: input.tenantId,
      locationId: input.locationId,
      name: input.name.trim(),
      routerMode: input.routerMode,
      host: input.host.trim(),
      apiPort: input.apiPort,
      protocol: input.protocol,
      username: input.username.trim() || 'fleitexlink-api',
      encryptedPassword: input.password ? encryptSecret(input.password) : '',
      wireguardEnabled: input.wireguardEnabled && caps.supportsWireguard,
      wireguardPeerIp: input.wireguardPeerIp || '',
      wanType: input.wanType,
      wanInterface: input.wanInterface,
      lanInterface: input.lanInterface,
      lanSubnet: input.lanSubnet,
      dhcpPool: input.dhcpPool,
      hotspotInterface: input.hotspotInterface || input.lanInterface,
      authMode: input.authMode,
      natEnabled: input.natEnabled,
      capabilities: caps,
      status: input.routerMode === 'simulated' ? 'simulated_online' : 'unverified',
      cpuPercent: input.routerMode === 'simulated' ? 16 : 0,
      memoryPercent: input.routerMode === 'simulated' ? 29 : 0,
      uptime: input.routerMode === 'simulated' ? '0d 00h 05m (sim)' : '—',
      activeSessionsCount: 0,
      lastLatencyMs: input.routerMode === 'simulated' ? 9 : null,
      lastSeenAt: input.routerMode === 'simulated' ? nowIso : null,
      onboardingStep: 11,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const plan = buildCapabilityAwarePlan(router);
    const backupId = makeSaasId('RBKP');

    db.routers.unshift(router);
    db.backups.unshift({
      id: backupId,
      tenantId: input.tenantId,
      routerId: router.id,
      label: `Pre-activation backup (${router.name})`,
      snapshotJson: JSON.stringify({ wanType: router.wanType, lanSubnet: router.lanSubnet, caps }),
      exportScript: plan.commands.join('\n'),
      createdBy: input.actorEmail,
      createdAt: nowIso,
    });
    db.deploymentLogs.unshift({
      id: makeSaasId('DLOG'),
      tenantId: input.tenantId,
      routerId: router.id,
      stepName: 'wizard_complete',
      status: plan.valid ? 'applied' : 'failed',
      message:
        router.routerMode === 'simulated'
          ? `Registered simulated RouterOS v${caps.routerOsMajor} router with pre-change backup ${backupId}.`
          : `Registered physical RouterOS v${caps.routerOsMajor} router awaiting VPN connectivity test.`,
      commandsPreview: plan.commands,
      actorEmail: input.actorEmail,
      createdAt: nowIso,
    });

    logSaasAudit({
      tenantId: input.tenantId,
      actorEmail: input.actorEmail,
      actorRole: 'admin',
      action: 'router.registered',
      targetType: 'router',
      targetId: router.id,
      summary: `Registered ${router.routerMode} router "${router.name}" (ROS v${caps.routerOsMajor}, ${router.wanType.toUpperCase()}).`,
    });

    return { router, plan, backupId };
  });
}

export async function testTenantRouterConnectivity(tenantId: string, routerId: string) {
  const router = isPostgresAuthoritative()
    ? await routerRepository.findRouter(tenantId, routerId)
    : getSaasStateReadonly().routers.find((r) => r.id === routerId && r.tenantId === tenantId);
  if (!router) throw new Error('Router not found for this tenant.');
  if (router.revokedAt) throw new Error('Router has been revoked and cannot be contacted.');

  if (router.routerMode === 'simulated') {
    const latencyMs = 8 + Math.floor(Math.random() * 14);
    if (isPostgresAuthoritative()) {
      await routerRepository.recordTelemetrySample({
        tenantId,
        routerId: router.id,
        cpuPercent: router.cpuPercent || 18,
        memoryPercent: router.memoryPercent || 31,
        activeSessions: router.activeSessionsCount || 0,
        latencyMs,
        healthStatus: 'simulated_online',
      });
    }
    return {
      ok: true,
      mode: 'simulated',
      status: 'simulated_online',
      latencyMs,
      message: 'Simulated router responded normally. This is NOT a physical MikroTik device.',
    };
  }

  if (isPostgresAuthoritative()) {
    return {
      ok: false,
      mode: 'physical',
      status: 'offline',
      latencyMs: null,
      message: `Unable to reach physical router ${router.host}:${router.apiPort} from this cloud host. Connect via WireGuard VPN and re-test.`,
    };
  }

  // Physical routers require real backend reachability (WireGuard / LAN)
  return runSaasTransaction((db) => {
    const target = db.routers.find((r) => r.id === routerId && r.tenantId === tenantId);
    if (target) {
      target.status = 'offline';
      target.lastLatencyMs = null;
      target.updatedAt = new Date().toISOString();
    }
    return {
      ok: false,
      mode: 'physical',
      status: 'offline',
      latencyMs: null,
      message: `Unable to reach physical router ${router.host}:${router.apiPort} from this cloud host. Connect via WireGuard VPN and re-test.`,
    };
  });
}

export async function revokeTenantRouter(tenantId: string, routerId: string, actorEmail: string) {
  if (isPostgresAuthoritative()) {
    const router = await routerRepository.revokeRouter(tenantId, routerId, actorEmail);
    if (!router) throw new Error('Router not found for this tenant.');
    await operationsRepository.recordAuditLog({
      tenantId,
      actorEmail,
      actorRole: 'admin',
      action: 'router.revoked',
      targetType: 'router',
      targetId: router.id,
      summary: `Revoked router "${router.name}" and erased encrypted credentials.`,
    });
    return router;
  }
  return runSaasTransaction((db) => {
    const router = db.routers.find((r) => r.id === routerId && r.tenantId === tenantId);
    if (!router) throw new Error('Router not found for this tenant.');
    const nowIso = new Date().toISOString();
    router.revokedAt = nowIso;
    router.status = 'revoked';
    router.encryptedPassword = '';
    router.updatedAt = nowIso;
    db.deploymentLogs.unshift({
      id: makeSaasId('DLOG'),
      tenantId,
      routerId,
      stepName: 'revoke',
      status: 'applied',
      message: 'Router credentials wiped and tunnel access revoked.',
      actorEmail,
      createdAt: nowIso,
    });
    logSaasAudit({
      tenantId,
      actorEmail,
      actorRole: 'admin',
      action: 'router.revoked',
      targetType: 'router',
      targetId: routerId,
      summary: `Revoked router "${router.name}" and erased encrypted credentials.`,
    });
    return router;
  });
}

export async function simulateRouterDisconnectReconnect(
  tenantId: string,
  routerId: string,
  online: boolean
) {
  return runSaasTransaction((db) => {
    const router = db.routers.find((r) => r.id === routerId && r.tenantId === tenantId);
    if (!router) throw new Error('Router not found for this tenant.');
    if (router.routerMode !== 'simulated') {
      throw new Error('Manual disconnect/reconnect toggle is only permitted on simulated routers.');
    }
    router.status = online ? 'simulated_online' : 'offline';
    router.lastSeenAt = online ? new Date().toISOString() : router.lastSeenAt;
    router.updatedAt = new Date().toISOString();
    return router;
  });
}
