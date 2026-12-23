import crypto from 'node:crypto';
import { isValidKenyanPhone, initiateMpesaStkPush, normalizeKenyanPhone } from './mpesaService.ts';
import { executeRouterHotspotCommand, isSafeRouterHost } from './mikrotikService.ts';
import {
  getBillingStateReadonly,
  getPrimaryRouterId,
  makeId,
  recordAuditLog,
  recordNetworkEvent,
  runBillingTransaction,
} from './billingStore.ts';
import { enqueueRouterOperation } from './activationQueueService.ts';
import { hashIdentifier } from './cryptoService.ts';
import { queueNotification } from './notificationService.ts';
import { isPostgresAuthoritative } from './config.ts';
import { DEFAULT_PLATFORM_TENANT_KEY, legacyRepository } from './repositories/legacyRepository.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';

export type HotspotCycle = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';

export interface HotspotConfig {
  enabled: boolean;
  trialDurationMinutes: number;
  trialDownloadMbps: number;
  trialUploadMbps: number;
  cooldownHours: number; // 0 = permanently one trial per device
  requirePhoneVerification: boolean;
  maxConcurrentTrials: number;
  renewalPolicy: 'extend_remaining' | 'replace_reset';
  retainValidityOnDisconnect: boolean;
  macRandomizationPolicy: 'flag_only' | 'require_phone_if_random';
  businessName: string;
  welcomeHeadline: string;
  welcomeSubtext: string;
  updatedAt: string;
}

export interface HotspotPackageItem {
  id: string;
  name: string;
  priceKes: number;
  downloadMbps: number;
  uploadMbps: number;
  billingCycle: HotspotCycle;
  durationMinutes: number;
  durationLabel: string;
  dataAllowanceGb: number; // 0 = unlimited
  description: string;
  available: boolean;
  mikrotikProfileName?: string;
}

export interface HotspotSession {
  id: string;
  type: 'trial' | 'paid';
  routerId: string;
  hotspotUsername: string;
  macAddress: string;
  deviceId: string;
  ipAddress: string;
  phone?: string;
  packageId?: string;
  packageName: string;
  subscriptionId?: string;
  downloadMbps: number;
  uploadMbps: number;
  startedAt: number;
  expiresAt: number;
  status: 'pending_router' | 'active' | 'expired' | 'terminated';
  routerCommand: string;
  activationQueueId?: string;
  terminatedReason?: string;
}

export interface HotspotCheckout {
  checkoutRequestId: string;
  merchantRequestId: string;
  idempotencyKey: string;
  paymentId: string;
  mode: 'live' | 'sandbox_unconfigured';
  status: 'pending' | 'completed' | 'failed';
  phone: string;
  macAddress: string;
  deviceId: string;
  ipAddress: string;
  packageId: string;
  packageName: string;
  amountKes: number;
  mpesaReceiptNumber?: string;
  message: string;
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
}

let hotspotConfig: HotspotConfig = {
  enabled: true,
  trialDurationMinutes: 15,
  trialDownloadMbps: 5,
  trialUploadMbps: 2,
  cooldownHours: 24,
  requirePhoneVerification: false,
  maxConcurrentTrials: 50,
  renewalPolicy: 'extend_remaining',
  retainValidityOnDisconnect: true,
  macRandomizationPolicy: 'flag_only',
  businessName: 'fleitexLink Wi-Fi',
  welcomeHeadline: 'Welcome! Enjoy 15 minutes of free internet.',
  welcomeSubtext: 'One complimentary high-speed trial session per device. No payment details required to get started.',
  updatedAt: new Date().toISOString(),
};

let hotspotPackages: HotspotPackageItem[] = [
  {
    id: 'hs-1hr',
    name: 'Quick Browse',
    priceKes: 20,
    downloadMbps: 5,
    uploadMbps: 2,
    billingCycle: 'hourly',
    durationMinutes: 60,
    durationLabel: '1 Hour',
    dataAllowanceGb: 0,
    description: 'Ideal for quick messages, emails, and short browsing sessions.',
    available: true,
    mikrotikProfileName: 'hs-5m',
  },
  {
    id: 'hs-3hr',
    name: 'Stream Pass',
    priceKes: 45,
    downloadMbps: 10,
    uploadMbps: 4,
    billingCycle: 'hourly',
    durationMinutes: 180,
    durationLabel: '3 Hours',
    dataAllowanceGb: 0,
    description: 'Smooth video streaming and video calls for three straight hours.',
    available: true,
    mikrotikProfileName: 'hs-10m',
  },
  {
    id: 'hs-24hr',
    name: 'Full Day Unlimited',
    priceKes: 100,
    downloadMbps: 10,
    uploadMbps: 5,
    billingCycle: 'daily',
    durationMinutes: 1440,
    durationLabel: '24 Hours',
    dataAllowanceGb: 0,
    description: 'Stay connected all day with unlimited high-speed Wi-Fi access.',
    available: true,
    mikrotikProfileName: 'hs-10m',
  },
  {
    id: 'hs-7d',
    name: 'Weekly Freedom',
    priceKes: 450,
    downloadMbps: 15,
    uploadMbps: 6,
    billingCycle: 'weekly',
    durationMinutes: 10080,
    durationLabel: '7 Days',
    dataAllowanceGb: 0,
    description: 'One week of fast, uninterrupted browsing and HD streaming.',
    available: true,
    mikrotikProfileName: 'hs-15m',
  },
  {
    id: 'hs-30d',
    name: 'Monthly Home',
    priceKes: 1800,
    downloadMbps: 20,
    uploadMbps: 10,
    billingCycle: 'monthly',
    durationMinutes: 43200,
    durationLabel: '30 Days',
    dataAllowanceGb: 0,
    description: 'Best value unlimited monthly Wi-Fi on our JTL fiber backbone.',
    available: true,
    mikrotikProfileName: 'hs-20m',
  },
];

const sessions = new Map<string, HotspotSession>();
const checkouts = new Map<string, HotspotCheckout>();

function hydrateHotspotSnapshots() {
  const db = getBillingStateReadonly();
  if (db.hotspotConfigSnapshot && typeof db.hotspotConfigSnapshot === 'object') {
    hotspotConfig = { ...hotspotConfig, ...(db.hotspotConfigSnapshot as Partial<HotspotConfig>) };
  }
  if (Array.isArray(db.hotspotPackagesSnapshot) && db.hotspotPackagesSnapshot.length > 0) {
    hotspotPackages = db.hotspotPackagesSnapshot as unknown as HotspotPackageItem[];
  }
  if (Array.isArray(db.hotspotSessionsSnapshot)) {
    for (const raw of db.hotspotSessionsSnapshot) {
      const s = raw as unknown as HotspotSession;
      if (s?.id) sessions.set(s.id, s);
    }
  }
  if (Array.isArray(db.pendingCheckoutsSnapshot)) {
    for (const raw of db.pendingCheckoutsSnapshot) {
      const c = raw as unknown as HotspotCheckout;
      if (c?.checkoutRequestId) checkouts.set(c.checkoutRequestId, c);
    }
  }
}

function persistHotspotSnapshots() {
  void runBillingTransaction((db) => {
    db.hotspotConfigSnapshot = hotspotConfig as unknown as Record<string, unknown>;
    db.hotspotPackagesSnapshot = hotspotPackages as unknown as Array<Record<string, unknown>>;
    db.hotspotSessionsSnapshot = Array.from(sessions.values()).slice(-300) as unknown as Array<Record<string, unknown>>;
    db.pendingCheckoutsSnapshot = Array.from(checkouts.values()).slice(-300) as unknown as Array<Record<string, unknown>>;
  }).catch(() => undefined);
}

hydrateHotspotSnapshots();

export function normalizeMac(raw?: string): string {
  const cleaned = (raw || '').trim().toUpperCase().replace(/[^0-9A-F]/g, '');
  if (cleaned.length !== 12) return '';
  return cleaned.match(/.{1,2}/g)!.join(':');
}

// IEEE 802 locally-administered bit check (bit 1 of first octet = 1 indicates likely randomized MAC)
export function isRandomizedMac(mac: string): boolean {
  const firstOctet = parseInt(mac.slice(0, 2), 16);
  if (Number.isNaN(firstOctet)) return false;
  return (firstOctet & 0x02) === 0x02;
}

function buildDeviceKey(macAddress: string, deviceId?: string): {
  mac: string;
  deviceKey: string;
  randomized: boolean;
  reidentifyHash: string;
} {
  const mac = normalizeMac(macAddress);
  const safeDevice = (deviceId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  if (mac) {
    const devKey = safeDevice || `MAC-${mac.replace(/:/g, '')}`;
    return {
      mac,
      deviceKey: devKey,
      randomized: isRandomizedMac(mac),
      reidentifyHash: hashIdentifier(`${devKey}|${mac}`),
    };
  }
  const fallbackKey = safeDevice || `DEV-${hashIdentifier(macAddress || 'guest').slice(0, 12).toUpperCase()}`;
  const pseudoMac = fallbackKey
    .replace(/[^0-9A-F]/gi, 'A')
    .padEnd(12, '0')
    .slice(0, 12)
    .toUpperCase()
    .match(/.{1,2}/g)!
    .join(':');
  return {
    mac: pseudoMac,
    deviceKey: fallbackKey,
    randomized: true,
    reidentifyHash: hashIdentifier(fallbackKey),
  };
}

function pruneExpiredSessions() {
  const now = Date.now();
  for (const s of sessions.values()) {
    if ((s.status === 'active' || s.status === 'pending_router') && now >= s.expiresAt) {
      s.status = 'expired';
      s.terminatedReason = 'Session duration elapsed — terminated automatically by backend/MikroTik policy.';
      const db = getBillingStateReadonly();
      const trial = db.trialHistory.find((t) => t.deviceMac === s.macAddress && t.trialStatus === 'active');
      if (trial) trial.trialStatus = 'expired';
    }
  }
}

export function getHotspotConfig(): HotspotConfig {
  return { ...hotspotConfig };
}

export function updateHotspotConfig(patch: Partial<HotspotConfig>): HotspotConfig {
  const duration =
    patch.trialDurationMinutes !== undefined
      ? Math.max(1, Math.min(180, Math.round(Number(patch.trialDurationMinutes))))
      : hotspotConfig.trialDurationMinutes;

  hotspotConfig = {
    ...hotspotConfig,
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : hotspotConfig.enabled,
    trialDurationMinutes: duration,
    trialDownloadMbps:
      patch.trialDownloadMbps !== undefined
        ? Math.max(1, Math.min(500, Number(patch.trialDownloadMbps)))
        : hotspotConfig.trialDownloadMbps,
    trialUploadMbps:
      patch.trialUploadMbps !== undefined
        ? Math.max(1, Math.min(500, Number(patch.trialUploadMbps)))
        : hotspotConfig.trialUploadMbps,
    cooldownHours:
      patch.cooldownHours !== undefined
        ? Math.max(0, Math.min(8760, Math.round(Number(patch.cooldownHours))))
        : hotspotConfig.cooldownHours,
    requirePhoneVerification:
      patch.requirePhoneVerification !== undefined
        ? Boolean(patch.requirePhoneVerification)
        : hotspotConfig.requirePhoneVerification,
    maxConcurrentTrials:
      patch.maxConcurrentTrials !== undefined
        ? Math.max(1, Math.min(5000, Math.round(Number(patch.maxConcurrentTrials))))
        : hotspotConfig.maxConcurrentTrials,
    renewalPolicy: patch.renewalPolicy ?? hotspotConfig.renewalPolicy,
    retainValidityOnDisconnect:
      patch.retainValidityOnDisconnect !== undefined
        ? Boolean(patch.retainValidityOnDisconnect)
        : hotspotConfig.retainValidityOnDisconnect,
    macRandomizationPolicy: patch.macRandomizationPolicy ?? hotspotConfig.macRandomizationPolicy,
    businessName: (patch.businessName ?? hotspotConfig.businessName).trim().slice(0, 80) || 'fleitexLink Wi-Fi',
    welcomeHeadline:
      patch.welcomeHeadline !== undefined
        ? patch.welcomeHeadline.trim().slice(0, 140)
        : `Welcome! Enjoy ${duration} minutes of free internet.`,
    welcomeSubtext:
      patch.welcomeSubtext !== undefined
        ? patch.welcomeSubtext.trim().slice(0, 260)
        : hotspotConfig.welcomeSubtext,
    updatedAt: new Date().toISOString(),
  };

  persistHotspotSnapshots();
  return getHotspotConfig();
}

export function listHotspotPackages(includeUnavailable = false): HotspotPackageItem[] {
  return includeUnavailable ? [...hotspotPackages] : hotspotPackages.filter((p) => p.available);
}

export function syncHotspotPackagesFromAdmin(items: HotspotPackageItem[]) {
  if (!Array.isArray(items) || items.length === 0) return;
  hotspotPackages = items.map((item) => ({
    ...item,
    priceKes: Math.max(0, Number(item.priceKes || 0)),
    downloadMbps: Math.max(1, Number(item.downloadMbps || 5)),
    uploadMbps: Math.max(1, Number(item.uploadMbps || 2)),
    durationMinutes: Math.max(1, Number(item.durationMinutes || 60)),
    dataAllowanceGb: Math.max(0, Number(item.dataAllowanceGb || 0)),
    mikrotikProfileName: item.mikrotikProfileName || `hs-${Math.max(1, Math.round(item.downloadMbps))}m`,
  }));
  persistHotspotSnapshots();
}

// Reconnect auto-restore: find any valid paid subscription still within expiry window
export function findRestorablePaidSession(input: { macAddress?: string; deviceId?: string }): HotspotSession | null {
  pruneExpiredSessions();
  const { mac, deviceKey } = buildDeviceKey(input.macAddress || '', input.deviceId);
  const now = Date.now();

  for (const s of sessions.values()) {
    if (
      s.type === 'paid' &&
      (s.status === 'active' || s.status === 'pending_router') &&
      s.expiresAt > now &&
      (s.macAddress === mac || s.deviceId === deviceKey)
    ) {
      return s;
    }
  }

  // Also check durable subscriptions store so server restarts never lose paid access
  if (hotspotConfig.retainValidityOnDisconnect) {
    const sub = getBillingStateReadonly().subscriptions.find(
      (item) =>
        item.status === 'active' &&
        Date.parse(item.expiresAt) > now &&
        (item.deviceMac === mac || item.deviceIdentifier === deviceKey)
    );
    if (sub) {
      const pkg = hotspotPackages.find((p) => p.id === sub.packageId);
      const restored: HotspotSession = {
        id: makeId('HS-RESTORE'),
        type: 'paid',
        routerId: sub.routerId,
        hotspotUsername: sub.hotspotUsername,
        macAddress: mac,
        deviceId: deviceKey,
        ipAddress: '10.5.50.101',
        phone: sub.phone,
        packageId: sub.packageId,
        packageName: sub.packageName,
        subscriptionId: sub.id,
        downloadMbps: pkg?.downloadMbps || 10,
        uploadMbps: pkg?.uploadMbps || 5,
        startedAt: Date.parse(sub.startsAt),
        expiresAt: Date.parse(sub.expiresAt),
        status: 'active',
        routerCommand: `/ip hotspot user enable [find name="${sub.hotspotUsername}"]`,
      };
      sessions.set(restored.id, restored);
      recordNetworkEvent({
        routerId: sub.routerId,
        severity: 'info',
        eventType: 'session.restored_on_reconnect',
        summary: `Restored valid paid subscription ${sub.id} for reconnecting device ${mac}.`,
      });
      return restored;
    }
  }

  return null;
}

export function checkTrialEligibility(input: { macAddress?: string; deviceId?: string; phone?: string }): {
  eligible: boolean;
  reason?: string;
  retryAfterMinutes?: number;
  macRandomizedWarning?: boolean;
  activeSession?: HotspotSession;
} {
  pruneExpiredSessions();

  // First check for any active paid/restorable session on reconnect
  const restorable = findRestorablePaidSession(input);
  if (restorable) {
    return { eligible: true, activeSession: restorable };
  }

  if (!hotspotConfig.enabled) {
    return { eligible: false, reason: 'Free trials are currently paused by the administrator.' };
  }

  const { mac, deviceKey, randomized, reidentifyHash } = buildDeviceKey(input.macAddress || '', input.deviceId);
  const phoneNorm = input.phone ? normalizeKenyanPhone(input.phone) : null;

  for (const s of sessions.values()) {
    if ((s.status === 'active' || s.status === 'pending_router') && (s.macAddress === mac || s.deviceId === deviceKey)) {
      return { eligible: true, activeSession: s, macRandomizedWarning: randomized };
    }
  }

  const activeTrials = Array.from(sessions.values()).filter((s) => s.type === 'trial' && s.status === 'active').length;
  if (activeTrials >= hotspotConfig.maxConcurrentTrials) {
    return { eligible: false, reason: 'Free trial capacity is temporarily full. Choose a package to connect immediately.' };
  }

  const now = Date.now();
  const cooldownMs = hotspotConfig.cooldownHours === 0 ? Infinity : hotspotConfig.cooldownHours * 3600_000;
  const trialHistory = getBillingStateReadonly().trialHistory;

  const matching = trialHistory.filter(
    (row) =>
      row.deviceMac === mac ||
      row.deviceIdentifier === deviceKey ||
      row.reidentifyHash === reidentifyHash ||
      (phoneNorm && row.verifiedPhone === phoneNorm)
  );

  if (matching.length > 0) {
    const mostRecent = matching.sort((a, b) => Date.parse(b.trialStartedAt) - Date.parse(a.trialStartedAt))[0];
    const startedMs = Date.parse(mostRecent.trialStartedAt);
    if (cooldownMs === Infinity) {
      return {
        eligible: false,
        reason: 'This device has already used its complimentary Wi-Fi trial.',
        macRandomizedWarning: randomized,
      };
    }
    const elapsed = now - startedMs;
    if (elapsed < cooldownMs) {
      return {
        eligible: false,
        reason: 'This device already used its free trial recently. Choose a package to continue browsing.',
        retryAfterMinutes: Math.ceil((cooldownMs - elapsed) / 60000),
        macRandomizedWarning: randomized,
      };
    }
  }

  if (randomized && hotspotConfig.macRandomizationPolicy === 'require_phone_if_random' && !phoneNorm) {
    return {
      eligible: true,
      macRandomizedWarning: true,
      reason: 'Randomized MAC detected — verify your phone number to activate your free trial.',
    };
  }

  return { eligible: true, macRandomizedWarning: randomized };
}

export function startHotspotTrial(input: {
  macAddress?: string;
  deviceId?: string;
  ipAddress?: string;
  phone?: string;
}): { ok: boolean; status: number; error?: string; session?: HotspotSession; remainingSeconds?: number } {
  pruneExpiredSessions();

  const { mac, deviceKey, randomized, reidentifyHash } = buildDeviceKey(input.macAddress || '', input.deviceId);
  const needsPhone =
    hotspotConfig.requirePhoneVerification ||
    (randomized && hotspotConfig.macRandomizationPolicy === 'require_phone_if_random');

  if (needsPhone && (!input.phone || !isValidKenyanPhone(input.phone))) {
    return {
      ok: false,
      status: 400,
      error: 'Enter a valid Kenyan phone number (07/01/+254/254) to verify your free trial.',
    };
  }

  const eligibility = checkTrialEligibility(input);
  if (eligibility.activeSession) {
    const remainingSeconds = Math.max(0, Math.floor((eligibility.activeSession.expiresAt - Date.now()) / 1000));
    return { ok: true, status: 200, session: eligibility.activeSession, remainingSeconds };
  }
  if (!eligibility.eligible) {
    return { ok: false, status: 409, error: eligibility.reason || 'Device is not eligible for another free trial.' };
  }

  const ip = (input.ipAddress || '10.5.50.101').replace(/[^0-9a-fA-F.:]/g, '').slice(0, 45) || '10.5.50.101';
  const phoneNorm = input.phone ? normalizeKenyanPhone(input.phone) || undefined : undefined;
  const now = Date.now();
  const durationMin = hotspotConfig.trialDurationMinutes;
  const expiresAt = now + durationMin * 60_000;
  const sessionId = makeId('HS-TRIAL');
  const routerId = getPrimaryRouterId();
  const hotspotUsername = `TR-${mac.replace(/:/g, '').slice(-6)}`;
  const rateLimit = `${Math.round(hotspotConfig.trialUploadMbps)}M/${Math.round(hotspotConfig.trialDownloadMbps)}M`;
  const routerCommand = `/ip hotspot user add name="${hotspotUsername}" mac-address="${mac}" profile="trial-profile" limit-uptime="${durationMin}m" rate-limit="${rateLimit}"`;

  const session: HotspotSession = {
    id: sessionId,
    type: 'trial',
    routerId,
    hotspotUsername,
    macAddress: mac,
    deviceId: deviceKey,
    ipAddress: ip,
    phone: phoneNorm,
    packageName: `Free ${durationMin}-Min Trial`,
    downloadMbps: hotspotConfig.trialDownloadMbps,
    uploadMbps: hotspotConfig.trialUploadMbps,
    startedAt: now,
    expiresAt,
    status: 'active',
    routerCommand,
  };

  sessions.set(sessionId, session);
  persistHotspotSnapshots();

  // Persist permanent trial history record
  void runBillingTransaction((db) => {
    db.trialHistory.unshift({
      id: makeId('TRL'),
      routerId,
      deviceMac: mac,
      deviceIdentifier: deviceKey,
      verifiedPhone: phoneNorm,
      macRandomizedFlag: randomized,
      firstConnectionAt: new Date(now).toISOString(),
      trialStartedAt: new Date(now).toISOString(),
      trialExpiresAt: new Date(expiresAt).toISOString(),
      trialStatus: 'active',
      reidentifyHash,
    });
    if (db.trialHistory.length > 1000) db.trialHistory.length = 1000;
  });

  return {
    ok: true,
    status: 200,
    session,
    remainingSeconds: Math.max(0, Math.floor((expiresAt - now) / 1000)),
  };
}

export function getHotspotSessionStatus(sessionId: string): {
  session: HotspotSession | null;
  remainingSeconds: number;
  serverTime: number;
} {
  pruneExpiredSessions();
  const session = sessions.get(sessionId) || null;
  if (!session) return { session: null, remainingSeconds: 0, serverTime: Date.now() };
  const remainingSeconds =
    session.status === 'active' || session.status === 'pending_router'
      ? Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000))
      : 0;
  return { session, remainingSeconds, serverTime: Date.now() };
}

export function terminateHotspotSession(sessionId: string, reason = 'Terminated by administrator.'): HotspotSession | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  session.status = 'terminated';
  session.expiresAt = Math.min(session.expiresAt, Date.now());
  session.terminatedReason = reason;
  void runBillingTransaction((db) => {
    const t = db.trialHistory.find((r) => r.deviceMac === session.macAddress && r.trialStatus === 'active');
    if (t) t.trialStatus = 'terminated';
  });
  return session;
}

export function listHotspotSessions(): Array<HotspotSession & { remainingSeconds: number }> {
  pruneExpiredSessions();
  const now = Date.now();
  return Array.from(sessions.values())
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, 100)
    .map((s) => ({
      ...s,
      remainingSeconds:
        s.status === 'active' || s.status === 'pending_router'
          ? Math.max(0, Math.floor((s.expiresAt - now) / 1000))
          : 0,
    }));
}

export function listTrialHistory(limit = 100) {
  return getBillingStateReadonly().trialHistory.slice(0, Math.min(500, limit));
}

export async function initiateHotspotCheckout(input: {
  packageId: string;
  phone: string;
  macAddress?: string;
  deviceId?: string;
  ipAddress?: string;
}): Promise<HotspotCheckout> {
  const pkg = hotspotPackages.find((p) => p.id === input.packageId && p.available);
  if (!pkg) throw new Error('Selected package is unavailable.');

  const phoneNorm = normalizeKenyanPhone(input.phone);
  if (!phoneNorm) {
    throw new Error('Enter a valid Safaricom M-Pesa phone number (07/01/+254/254).');
  }
  const { mac, deviceKey } = buildDeviceKey(input.macAddress || '', input.deviceId);
  const ip = (input.ipAddress || '10.5.50.101').replace(/[^0-9a-fA-F.:]/g, '').slice(0, 45) || '10.5.50.101';

  const stk = await initiateMpesaStkPush({
    phone: phoneNorm,
    amountKes: pkg.priceKes,
    accountNumber: `HS-${pkg.durationLabel.replace(/\s+/g, '').slice(0, 8).toUpperCase()}`,
    description: pkg.name,
  });

  const now = Date.now();
  const idempotencyKey = `IDEM-${hashIdentifier(`${stk.checkoutRequestId}|${phoneNorm}|${pkg.id}`).slice(0, 20).toUpperCase()}`;

  const payment = await runBillingTransaction((db) => {
    const inv = {
      id: makeId('INV'),
      invoiceNumber: `SL-${String(Date.now()).slice(-6)}`,
      packageId: pkg.id,
      packageName: pkg.name,
      amountKes: pkg.priceKes,
      currency: 'KES' as const,
      status: 'unpaid' as const,
      createdAt: new Date(now).toISOString(),
    };
    db.invoices.unshift(inv);

    const pay = {
      id: makeId('PAY'),
      invoiceId: inv.id,
      packageId: pkg.id,
      packageName: pkg.name,
      idempotencyKey,
      checkoutRequestId: stk.checkoutRequestId,
      merchantRequestId: stk.merchantRequestId,
      phoneNormalized: phoneNorm,
      deviceMac: mac,
      deviceIdentifier: deviceKey,
      amountKes: pkg.priceKes,
      status: 'pending' as const,
      mode: stk.mode,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    };
    db.payments.unshift(pay);
    return pay;
  });

  const checkout: HotspotCheckout = {
    checkoutRequestId: stk.checkoutRequestId,
    merchantRequestId: stk.merchantRequestId,
    idempotencyKey,
    paymentId: payment.id,
    mode: stk.mode,
    status: 'pending',
    phone: phoneNorm,
    macAddress: mac,
    deviceId: deviceKey,
    ipAddress: ip,
    packageId: pkg.id,
    packageName: pkg.name,
    amountKes: pkg.priceKes,
    message: stk.customerMessage,
    createdAt: now,
    updatedAt: now,
  };

  checkouts.set(checkout.checkoutRequestId, checkout);
  persistHotspotSnapshots();
  return checkout;
}

export function getHotspotCheckout(checkoutRequestId: string): {
  checkout: HotspotCheckout | null;
  session: HotspotSession | null;
  remainingSeconds: number;
} {
  pruneExpiredSessions();
  const checkout = checkouts.get(checkoutRequestId) || null;
  if (!checkout) return { checkout: null, session: null, remainingSeconds: 0 };
  const session = checkout.sessionId ? sessions.get(checkout.sessionId) || null : null;
  const remainingSeconds =
    session && (session.status === 'active' || session.status === 'pending_router')
      ? Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000))
      : 0;
  return { checkout, session, remainingSeconds };
}

// Atomic transactional paid activation with duplicate-callback protection, renewal policy, & offline retry queue
export async function completeHotspotCheckoutById(
  checkoutRequestId: string,
  receiptRef = '',
  signatureValid = false
): Promise<{
  checkout: HotspotCheckout | null;
  session: HotspotSession | null;
  duplicateIgnored?: boolean;
  queuedForRetry?: boolean;
}> {
  const checkout = checkouts.get(checkoutRequestId);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  // Log callback immutably & guard duplicate processing inside transaction
  const txGuard = await runBillingTransaction((db) => {
    const payment = db.payments.find((p) => p.checkoutRequestId === checkoutRequestId);
    const isDuplicate = Boolean(
      payment && (payment.status === 'completed' || (receiptRef && db.payments.some((p) => p.mpesaReceiptNumber === receiptRef && p.id !== payment.id)))
    );

    db.paymentCallbacks.unshift({
      id: makeId('CBK'),
      paymentId: payment?.id,
      checkoutRequestId,
      mpesaReceiptNumber: receiptRef,
      resultCode: 0,
      resultDesc: isDuplicate ? 'Duplicate callback ignored safely' : 'Success',
      signatureValid,
      isDuplicate,
      receivedAt: nowIso,
    });
    if (db.paymentCallbacks.length > 500) db.paymentCallbacks.length = 500;

    return { payment, isDuplicate };
  });

  if (!signatureValid) {
    return { checkout: checkout || null, session: null, duplicateIgnored: false };
  }
  if (!checkout) return { checkout: null, session: null, duplicateIgnored: txGuard.isDuplicate };
  if (txGuard.isDuplicate || (checkout.status === 'completed' && checkout.sessionId)) {
    return {
      checkout,
      session: checkout.sessionId ? sessions.get(checkout.sessionId) || null : null,
      duplicateIgnored: true,
    };
  }

  const pkg = hotspotPackages.find((p) => p.id === checkout.packageId) || hotspotPackages[0];
  const durationMs = (pkg?.durationMinutes || 60) * 60_000;
  const routerId = getPrimaryRouterId();

  // Check renewal policy: extend remaining validity if device already has an active paid session
  const existingPaid = findRestorablePaidSession({
    macAddress: checkout.macAddress,
    deviceId: checkout.deviceId,
  });
  const isRenewal = Boolean(existingPaid);
  const baseStartMs =
    existingPaid && hotspotConfig.renewalPolicy === 'extend_remaining' && existingPaid.expiresAt > now
      ? existingPaid.expiresAt
      : now;
  const expiresAt = baseStartMs + durationMs;

  const hotspotUsername = existingPaid?.hotspotUsername || `HSU-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const profileName = pkg?.mikrotikProfileName || `hs-${Math.round(pkg?.downloadMbps || 10)}m`;
  const rateLimit = `${Math.round(pkg?.uploadMbps || 5)}M/${Math.round(pkg?.downloadMbps || 10)}M`;
  const totalLimitMin = Math.max(1, Math.round((expiresAt - now) / 60_000));
  const routerCommand = isRenewal
    ? `/ip hotspot user set [find name="${hotspotUsername}"] profile="${profileName}" limit-uptime="${totalLimitMin}m" comment="M-Pesa:${receiptRef}"`
    : `/ip hotspot user add name="${hotspotUsername}" mac-address="${checkout.macAddress}" profile="${profileName}" limit-uptime="${totalLimitMin}m" rate-limit="${rateLimit}" comment="M-Pesa:${receiptRef}"`;

  // Attempt router activation; if router is offline, NEVER lose the paid customer — queue reliably for retry!
  const dispatch = await executeRouterHotspotCommand(routerCommand);
  const sessionId = existingPaid?.id || makeId('HS-PAID');

  let queueItemId: string | undefined;
  if (!dispatch.applied) {
    const q = await enqueueRouterOperation({
      routerId,
      paymentId: checkout.paymentId,
      sessionId,
      operation: isRenewal ? 'renew_paid' : 'activate_paid',
      deviceMac: checkout.macAddress,
      hotspotUsername,
      command: routerCommand,
      lastError: dispatch.message,
    });
    queueItemId = q.id;
  }

  const session: HotspotSession = {
    id: sessionId,
    type: 'paid',
    routerId,
    hotspotUsername,
    macAddress: checkout.macAddress,
    deviceId: checkout.deviceId,
    ipAddress: checkout.ipAddress,
    phone: checkout.phone,
    packageId: checkout.packageId,
    packageName: checkout.packageName,
    downloadMbps: pkg?.downloadMbps || 10,
    uploadMbps: pkg?.uploadMbps || 5,
    startedAt: existingPaid?.startedAt || now,
    expiresAt,
    status: dispatch.applied ? 'active' : 'pending_router',
    routerCommand,
    activationQueueId: queueItemId,
  };

  // Atomic commit across payments, invoices, subscriptions, and audit log
  await runBillingTransaction((db) => {
    const payment = db.payments.find((p) => p.checkoutRequestId === checkoutRequestId);
    if (payment) {
      payment.status = 'completed';
      payment.mpesaReceiptNumber = receiptRef;
      payment.updatedAt = nowIso;
      const inv = db.invoices.find((i) => i.id === payment.invoiceId);
      if (inv) {
        inv.status = 'paid';
        inv.paidAt = nowIso;
      }
    }

    const sub = db.subscriptions.find((s) => s.hotspotUsername === hotspotUsername);
    if (sub) {
      sub.expiresAt = new Date(expiresAt).toISOString();
      sub.packageId = checkout.packageId;
      sub.packageName = checkout.packageName;
      sub.status = 'active';
      sub.updatedAt = nowIso;
      session.subscriptionId = sub.id;
    } else {
      const subId = makeId('SUB');
      session.subscriptionId = subId;
      db.subscriptions.unshift({
        id: subId,
        packageId: checkout.packageId,
        packageName: checkout.packageName,
        routerId,
        deviceMac: checkout.macAddress,
        deviceIdentifier: checkout.deviceId,
        hotspotUsername,
        phone: checkout.phone,
        startsAt: nowIso,
        expiresAt: new Date(expiresAt).toISOString(),
        renewalPolicy: hotspotConfig.renewalPolicy,
        retainOnDisconnect: hotspotConfig.retainValidityOnDisconnect,
        status: 'active',
        updatedAt: nowIso,
      });
    }

    recordAuditLog({
      actorEmail: 'mpesa-callback@system',
      actorRole: 'system',
      action: isRenewal ? 'hotspot.subscription.renewed' : 'hotspot.subscription.activated',
      targetType: 'payment',
      targetId: payment?.id || checkoutRequestId,
      metadata: {
        receiptRef,
        mac: checkout.macAddress,
        hotspotUsername,
        queuedForRetry: !dispatch.applied,
      },
    });
  });

  sessions.set(sessionId, session);
  checkout.status = 'completed';
  checkout.sessionId = sessionId;
  checkout.mpesaReceiptNumber = receiptRef;
  checkout.message = dispatch.applied
    ? `Payment confirmed (${receiptRef}). Internet access activated automatically on MikroTik.`
    : `Payment confirmed (${receiptRef}). Your access is saved and queued for automatic router sync once reachable.`;
  checkout.updatedAt = now;
  checkouts.set(checkoutRequestId, checkout);
  persistHotspotSnapshots();

  queueNotification({
    channel: 'sms',
    recipient: checkout.phone,
    subject: 'Wi-Fi Access Activated',
    message: `fleitexLink: ${receiptRef} confirmed for ${checkout.packageName}. Valid until ${new Date(expiresAt).toLocaleString()}.`,
  });

  return { checkout, session, queuedForRetry: !dispatch.applied };
}

export function failHotspotCheckoutById(checkoutRequestId: string, reason: string, signatureValid = true) {
  const checkout = checkouts.get(checkoutRequestId);
  const nowIso = new Date().toISOString();

  void runBillingTransaction((db) => {
    const payment = db.payments.find((p) => p.checkoutRequestId === checkoutRequestId);
    if (payment && payment.status !== 'completed') {
      payment.status = 'failed';
      payment.failureReason = reason;
      payment.updatedAt = nowIso;
    }
    db.paymentCallbacks.unshift({
      id: makeId('CBK'),
      paymentId: payment?.id,
      checkoutRequestId,
      resultCode: 1,
      resultDesc: reason,
      signatureValid,
      isDuplicate: false,
      receivedAt: nowIso,
    });
  });

  if (!checkout || checkout.status === 'completed') return;
  checkout.status = 'failed';
  checkout.message = reason;
  checkout.updatedAt = Date.now();
  checkouts.set(checkoutRequestId, checkout);
  persistHotspotSnapshots();
}

export function buildMikrotikHotspotScript(portalUrl: string): string {
  const safeHost = (() => {
    try {
      const u = new URL(portalUrl);
      return isSafeRouterHost(u.hostname) ? u.hostname : 'portal.example.com';
    } catch {
      return 'portal.example.com';
    }
  })();

  const trialRate = `${Math.round(hotspotConfig.trialUploadMbps)}M/${Math.round(hotspotConfig.trialDownloadMbps)}M`;
  return `# fleitexLink MikroTik hAP lite Hotspot Setup
/ip hotspot profile set [find default=yes] login-by=mac,http-chap,trial trial-uptime-limit=${hotspotConfig.trialDurationMinutes}m trial-uptime-reset=${hotspotConfig.cooldownHours}h
/ip hotspot user profile add name="trial-profile" rate-limit="${trialRate}" session-timeout=${hotspotConfig.trialDurationMinutes}m keepalive-timeout=2m
/ip hotspot walled-garden add dst-host=${safeHost} action=allow comment="fleitexLink Captive Portal"
/ip hotspot walled-garden add dst-host=*.safaricom.co.ke action=allow comment="M-Pesa Daraja"`;
}

// --- PostgreSQL-authoritative async Hotspot operations (Phase 2B) ---

export async function getHotspotConfigAsync(tenantId = DEFAULT_PLATFORM_TENANT_KEY): Promise<HotspotConfig> {
  if (!isPostgresAuthoritative()) return getHotspotConfig();
  const cfg = await operationsRepository.getHotspotConfig(tenantId);
  if (!cfg) return getHotspotConfig();
  return {
    enabled: cfg.enabled,
    trialDurationMinutes: cfg.trialDurationMinutes,
    trialDownloadMbps: cfg.trialDownloadMbps,
    trialUploadMbps: cfg.trialUploadMbps,
    cooldownHours: cfg.cooldownHours,
    requirePhoneVerification: cfg.requirePhoneVerification,
    maxConcurrentTrials: cfg.maxConcurrentTrials,
    renewalPolicy: cfg.renewalPolicy,
    retainValidityOnDisconnect: cfg.retainValidityOnDisconnect,
    macRandomizationPolicy: cfg.macRandomizationPolicy,
    businessName: cfg.businessName,
    welcomeHeadline: cfg.welcomeHeadline,
    welcomeSubtext: cfg.welcomeSubtext,
    updatedAt: cfg.updatedAt,
  };
}

export async function updateHotspotConfigAsync(
  patch: Partial<HotspotConfig>,
  tenantId = DEFAULT_PLATFORM_TENANT_KEY
): Promise<HotspotConfig> {
  if (!isPostgresAuthoritative()) return updateHotspotConfig(patch);
  const current = await getHotspotConfigAsync(tenantId);
  const next = {
    enabled: patch.enabled ?? current.enabled,
    trialDurationMinutes: patch.trialDurationMinutes ?? current.trialDurationMinutes,
    trialDownloadMbps: patch.trialDownloadMbps ?? current.trialDownloadMbps,
    trialUploadMbps: patch.trialUploadMbps ?? current.trialUploadMbps,
    cooldownHours: patch.cooldownHours ?? current.cooldownHours,
    requirePhoneVerification: patch.requirePhoneVerification ?? current.requirePhoneVerification,
    maxConcurrentTrials: patch.maxConcurrentTrials ?? current.maxConcurrentTrials,
    renewalPolicy: patch.renewalPolicy ?? current.renewalPolicy,
    retainValidityOnDisconnect: patch.retainValidityOnDisconnect ?? current.retainValidityOnDisconnect,
    macRandomizationPolicy: patch.macRandomizationPolicy ?? current.macRandomizationPolicy,
    businessName: patch.businessName ?? current.businessName,
    welcomeHeadline: patch.welcomeHeadline ?? current.welcomeHeadline,
    welcomeSubtext: patch.welcomeSubtext ?? current.welcomeSubtext,
  };
  const saved = await operationsRepository.upsertHotspotConfig(tenantId, next);
  return { ...next, updatedAt: saved.updatedAt };
}

export async function listHotspotPackagesAsync(
  includeUnavailable = false,
  tenantId = DEFAULT_PLATFORM_TENANT_KEY
): Promise<HotspotPackageItem[]> {
  if (!isPostgresAuthoritative()) return listHotspotPackages(includeUnavailable);
  const rows = await legacyRepository.listPackages(tenantId, !includeUnavailable);
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    priceKes: p.priceKes,
    downloadMbps: p.downloadMbps,
    uploadMbps: p.uploadMbps,
    billingCycle: p.billingCycle,
    durationMinutes: p.durationMinutes,
    durationLabel: p.durationLabel,
    dataAllowanceGb: p.dataAllowanceGb,
    description: p.description,
    available: p.available,
  }));
}

export async function syncHotspotPackagesFromAdminAsync(
  items: HotspotPackageItem[],
  tenantId = DEFAULT_PLATFORM_TENANT_KEY,
  ownerId = 'admin'
): Promise<number> {
  if (!isPostgresAuthoritative()) {
    syncHotspotPackagesFromAdmin(items);
    return items.length;
  }
  return legacyRepository.syncPackages(tenantId, ownerId, items);
}

export async function listHotspotSessionsAsync(
  tenantId = DEFAULT_PLATFORM_TENANT_KEY
): Promise<Array<HotspotSession & { remainingSeconds: number }>> {
  if (!isPostgresAuthoritative()) return listHotspotSessions();
  const now = Date.now();
  const rows = await operationsRepository.listSessions(tenantId, { limit: 120 });
  return rows.map((r) => {
    const startedAt = new Date(r.startedAt).getTime();
    const expiresAt = new Date(r.expiresAt).getTime();
    const remainingSeconds = Math.max(0, Math.floor((expiresAt - now) / 1000));
    const status = r.status === 'active' && remainingSeconds <= 0 ? 'expired' : r.status;
    return {
      id: r.id,
      type: r.sessionType,
      routerId: r.routerId || getPrimaryRouterId(),
      hotspotUsername: r.hotspotUsername,
      macAddress: r.macAddress,
      deviceId: r.deviceIdentifier,
      ipAddress: r.ipAddress || '',
      phone: r.phone || undefined,
      packageId: r.packageId || undefined,
      packageName: r.packageName,
      downloadMbps: r.downloadMbps,
      uploadMbps: r.uploadMbps,
      startedAt,
      expiresAt,
      status: status === 'disconnected_retained' ? 'expired' : status,
      routerCommand: r.routerCommand || '',
      terminatedReason: r.terminatedReason || undefined,
      remainingSeconds,
    };
  });
}

export async function getHotspotSessionStatusAsync(
  sessionId: string,
  tenantId = DEFAULT_PLATFORM_TENANT_KEY
): Promise<{ session: HotspotSession | null; remainingSeconds: number; serverTime: number; active: boolean }> {
  if (!isPostgresAuthoritative()) {
    const sync = getHotspotSessionStatus(sessionId);
    return {
      ...sync,
      active: Boolean(sync.session && sync.session.status === 'active' && sync.remainingSeconds > 0),
    };
  }
  const all = await listHotspotSessionsAsync(tenantId);
  const found = all.find((s) => s.id === sessionId) || null;
  if (!found) return { session: null, remainingSeconds: 0, serverTime: Date.now(), active: false };
  return {
    session: found,
    remainingSeconds: found.remainingSeconds,
    serverTime: Date.now(),
    active: found.status === 'active' && found.remainingSeconds > 0,
  };
}

export async function listTrialHistoryAsync(limit = 100, tenantId = DEFAULT_PLATFORM_TENANT_KEY) {
  if (!isPostgresAuthoritative()) return listTrialHistory(limit);
  return operationsRepository.listTrials(tenantId, limit);
}

export async function checkTrialEligibilityAsync(input: {
  tenantId?: string;
  macAddress?: string;
  deviceId?: string;
  phone?: string;
}): Promise<{
  eligible: boolean;
  reason?: string;
  retryAfterMinutes?: number;
  macRandomizedWarning?: boolean;
  activeSession?: HotspotSession;
}> {
  if (!isPostgresAuthoritative()) return checkTrialEligibility(input);

  const tenantId = input.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
  const cfg = await getHotspotConfigAsync(tenantId);
  const mac = normalizeMac(input.macAddress);
  const macRandomized = isRandomizedMac(mac);
  const deviceId = (input.deviceId ||
    `dev-${crypto.createHash('sha256').update(mac).digest('hex').slice(0, 10)}`).slice(0, 64);
  const phoneNormalized = input.phone ? normalizeKenyanPhone(input.phone) : null;
  const now = Date.now();

  // Check durable PostgreSQL sessions first, so a reconnect can resume existing access.
  const activeSessions = (await listHotspotSessionsAsync(tenantId)).filter(
    (session) =>
      (session.status === 'active' || session.status === 'pending_router') &&
      session.expiresAt > now &&
      (session.macAddress === mac || session.deviceId === deviceId)
  );
  const paidSession = activeSessions.find((session) => session.type === 'paid');
  if (paidSession) return { eligible: true, activeSession: paidSession };

  if (!cfg.enabled) {
    return { eligible: false, reason: 'Free trials are currently paused by the administrator.' };
  }

  const existingSession = activeSessions[0];
  if (existingSession) {
    return {
      eligible: true,
      activeSession: existingSession,
      macRandomizedWarning: macRandomized,
    };
  }

  const activeTrials = (await listHotspotSessionsAsync(tenantId)).filter(
    (session) => session.type === 'trial' && session.status === 'active' && session.expiresAt > now
  ).length;
  if (activeTrials >= cfg.maxConcurrentTrials) {
    return {
      eligible: false,
      reason: 'Free trial capacity is temporarily full. Choose a package to connect immediately.',
    };
  }

  const reidentifyHash = hashIdentifier(`${mac}:${deviceId}:${phoneNormalized || ''}`);
  const trialHistory = await operationsRepository.listTrials(tenantId, 500);
  const matching = trialHistory.filter(
    (row) =>
      row.deviceMac.toUpperCase() === mac ||
      row.deviceIdentifier === deviceId ||
      row.reidentifyHash === reidentifyHash ||
      Boolean(phoneNormalized && row.verifiedPhone === phoneNormalized)
  );

  if (matching.length > 0) {
    // listTrials is ordered newest-first by trial_started_at.
    const mostRecent = matching[0];
    const startedMs = Date.parse(mostRecent.trialStartedAt);
    const cooldownMs = cfg.cooldownHours * 60 * 60 * 1000;
    if (cfg.cooldownHours === 0) {
      return {
        eligible: false,
        reason: 'This device has already used its complimentary Wi-Fi trial.',
        macRandomizedWarning: macRandomized,
      };
    }
    const elapsed = now - startedMs;
    if (elapsed < cooldownMs) {
      return {
        eligible: false,
        reason: 'This device already used its free trial recently. Choose a package to continue browsing.',
        retryAfterMinutes: Math.ceil((cooldownMs - elapsed) / 60000),
        macRandomizedWarning: macRandomized,
      };
    }
  }

  if (macRandomized && cfg.macRandomizationPolicy === 'require_phone_if_random' && !phoneNormalized) {
    return {
      eligible: true,
      macRandomizedWarning: true,
      reason: 'Randomized MAC detected — verify your phone number to activate your free trial.',
    };
  }

  return { eligible: true, macRandomizedWarning: macRandomized };
}

export async function startHotspotTrialAsync(input: {
  tenantId?: string;
  macAddress?: string;
  deviceId?: string;
  ipAddress?: string;
  phone?: string;
}) {
  if (!isPostgresAuthoritative()) return startHotspotTrial(input);
  // Free-trial activation is disabled until the physical router write path is verified.
  // Never create a database session that is not backed by an actual RouterOS account.
  return {
    ok: false as const,
    status: 503,
    error: 'Free trial is temporarily unavailable while router activation is being configured.',
  };
  const tenantId = input.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
  const cfg = await getHotspotConfigAsync(tenantId);
  if (!cfg.enabled) {
    return { ok: false as const, status: 403, error: 'Free trial Wi-Fi is currently disabled by the administrator.' };
  }
  const mac = normalizeMac(input.macAddress);
  const macRandomized = isRandomizedMac(mac);
  const deviceId = (input.deviceId || `dev-${crypto.createHash('sha256').update(mac).digest('hex').slice(0, 10)}`).slice(0, 64);
  const phoneNormalized = input.phone ? normalizeKenyanPhone(input.phone) : null;
  if ((cfg.requirePhoneVerification || (cfg.macRandomizationPolicy === 'require_phone_if_random' && macRandomized)) && !phoneNormalized) {
    return { ok: false as const, status: 400, error: 'Please provide a valid phone number to start your free trial.' };
  }

  const eligibility = await checkTrialEligibilityAsync({
    tenantId,
    macAddress: mac,
    deviceId,
    phone: phoneNormalized || undefined,
  });
  if (eligibility.activeSession) {
    const remainingSeconds = Math.max(
      0,
      Math.floor((eligibility.activeSession.expiresAt - Date.now()) / 1000)
    );
    return {
      ok: true as const,
      session: eligibility.activeSession,
      remainingSeconds,
      reused: true,
    };
  }
  if (!eligibility.eligible) {
    return {
      ok: false as const,
      status: 429,
      error: eligibility.reason || 'This device is not eligible for another free trial.',
    };
  }

  const reidHash = hashIdentifier(`${mac}:${deviceId}:${phoneNormalized || ''}`);
  const now = Date.now();

  const durationMs = cfg.trialDurationMinutes * 60_000;
  const startedIso = new Date(now).toISOString();
  const expiresIso = new Date(now + durationMs).toISOString();
  const hsUser = `TRIAL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

  await operationsRepository.recordTrial({
    tenantId,
    routerId: null,
    deviceMac: mac,
    deviceIdentifier: deviceId,
    verifiedPhone: phoneNormalized,
    macRandomizedFlag: macRandomized,
    firstConnectionAt: startedIso,
    trialStartedAt: startedIso,
    trialExpiresAt: expiresIso,
    trialStatus: 'active',
    reidentifyHash: reidHash,
  });

  const sessionId = await operationsRepository.createSession({
    id: crypto.randomUUID(),
    tenantId,
    routerId: null,
    customerId: null,
    customerLabel: phoneNormalized || mac,
    packageId: null,
    packageName: `Free ${cfg.trialDurationMinutes}-Minute Trial`,
    sessionType: 'trial',
    mode: 'simulated',
    hotspotUsername: hsUser,
    macAddress: mac,
    deviceIdentifier: deviceId,
    ipAddress: input.ipAddress || null,
    phone: phoneNormalized,
    downloadMbps: cfg.trialDownloadMbps,
    uploadMbps: cfg.trialUploadMbps,
    dataUsedMb: 0,
    dataCapMb: 0,
    startedAt: startedIso,
    expiresAt: expiresIso,
    status: 'active',
    routerCommand: `/ip hotspot user add name="${hsUser}" limit-uptime=${cfg.trialDurationMinutes}m profile="trial-profile" mac-address=${mac}`,
  });

  return {
    ok: true as const,
    session: {
      id: sessionId,
      type: 'trial' as const,
      routerId: getPrimaryRouterId(),
      hotspotUsername: hsUser,
      macAddress: mac,
      deviceId,
      ipAddress: input.ipAddress || '',
      phone: phoneNormalized || undefined,
      packageName: `Free ${cfg.trialDurationMinutes}-Minute Trial`,
      downloadMbps: cfg.trialDownloadMbps,
      uploadMbps: cfg.trialUploadMbps,
      startedAt: now,
      expiresAt: now + durationMs,
      status: 'active' as const,
      routerCommand: `/ip hotspot user add name="${hsUser}" limit-uptime=${cfg.trialDurationMinutes}m profile="trial-profile" mac-address=${mac}`,
    },
    remainingSeconds: Math.floor(durationMs / 1000),
    reused: false,
  };
}

export async function terminateHotspotSessionAsync(
  sessionId: string,
  reason = 'Terminated by administrator.',
  tenantId = DEFAULT_PLATFORM_TENANT_KEY
) {
  if (!isPostgresAuthoritative()) return terminateHotspotSession(sessionId, reason);
  return legacyRepository.terminateHotspotSession(tenantId, sessionId, reason);
}

export async function initiateHotspotCheckoutAsync(input: {
  tenantId?: string;
  packageId: string;
  phone: string;
  macAddress?: string;
  deviceId?: string;
  ipAddress?: string;
}) {
  if (!isPostgresAuthoritative()) return initiateHotspotCheckout(input);
  const tenantId = input.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
  const normalizedPhone = normalizeKenyanPhone(input.phone);
  if (!normalizedPhone || !isValidKenyanPhone(normalizedPhone)) {
    throw new Error('Enter a valid Kenyan phone number (07XX, 01XX, or 2547XX).');
  }
  const pkgs = await listHotspotPackagesAsync(false, tenantId);
  const pkg = pkgs.find((p) => p.id === input.packageId);
  if (!pkg) throw new Error('Selected internet package was not found or is unavailable.');

  const mac = normalizeMac(input.macAddress);
  const deviceId = (input.deviceId || `dev-${crypto.createHash('sha256').update(mac).digest('hex').slice(0, 10)}`).slice(0, 64);

  const stk = await initiateMpesaStkPush({
    phone: normalizedPhone,
    amountKes: pkg.priceKes,
    accountNumber: `WIFI-${pkg.id.slice(0, 10)}`,
    description: pkg.name.slice(0, 20),
  });

  const saved = await legacyRepository.createPendingCheckout(tenantId, {
    checkoutRequestId: stk.checkoutRequestId,
    merchantRequestId: stk.merchantRequestId,
    packageId: pkg.id,
    packageName: pkg.name,
    amountKes: pkg.priceKes,
    phoneNormalized: normalizedPhone,
    macAddress: mac,
    deviceIdentifier: deviceId,
    ipAddress: input.ipAddress || '',
    mode: stk.mode,
  });

  return {
    checkoutRequestId: saved.checkoutRequestId,
    merchantRequestId: saved.merchantRequestId,
    idempotencyKey: `chk:${saved.checkoutRequestId}`,
    paymentId: saved.id,
    mode: saved.mode,
    status: saved.status,
    phone: saved.phoneNormalized,
    macAddress: saved.macAddress,
    deviceId: saved.deviceIdentifier,
    ipAddress: saved.ipAddress,
    packageId: saved.packageId,
    packageName: saved.packageName,
    amountKes: saved.amountKes,
    message: stk.customerMessage,
    createdAt: new Date(saved.createdAt).getTime(),
    updatedAt: new Date(saved.updatedAt).getTime(),
  };
}

export async function getHotspotCheckoutAsync(
  checkoutRequestId: string,
  tenantId = DEFAULT_PLATFORM_TENANT_KEY
): Promise<{ checkout: HotspotCheckout | null; session: HotspotSession | null; remainingSeconds: number }> {
  if (!isPostgresAuthoritative()) return getHotspotCheckout(checkoutRequestId);
  const row = await legacyRepository.getPendingCheckout(tenantId, checkoutRequestId);
  if (!row) return { checkout: null, session: null, remainingSeconds: 0 };
  const mapped: HotspotCheckout = {
    checkoutRequestId: row.checkoutRequestId,
    merchantRequestId: row.merchantRequestId,
    idempotencyKey: `chk:${row.checkoutRequestId}`,
    paymentId: row.id,
    mode: row.mode,
    status: row.status,
    phone: row.phoneNormalized,
    macAddress: row.macAddress,
    deviceId: row.deviceIdentifier,
    ipAddress: row.ipAddress,
    packageId: row.packageId,
    packageName: row.packageName,
    amountKes: row.amountKes,
    mpesaReceiptNumber: row.mpesaReceipt,
    message: row.status === 'completed' ? 'Payment verified and Wi-Fi session activated.' : row.failureReason || 'Awaiting payment confirmation.',
    sessionId: row.sessionId,
    createdAt: new Date(row.createdAt).getTime(),
    updatedAt: new Date(row.updatedAt).getTime(),
  };
  if (!row.sessionId) return { checkout: mapped, session: null, remainingSeconds: 0 };
  const s = await getHotspotSessionStatusAsync(row.sessionId, tenantId);
  return { checkout: mapped, session: s.session, remainingSeconds: s.remainingSeconds };
}

export async function completeHotspotCheckoutByIdAsync(
  checkoutRequestId: string,
  mpesaReceiptNumber = '',
  signatureValid = false,
  tenantId = DEFAULT_PLATFORM_TENANT_KEY
) {
  if (!isPostgresAuthoritative()) {
    return completeHotspotCheckoutById(checkoutRequestId, mpesaReceiptNumber, signatureValid);
  }
  const cfg = await getHotspotConfigAsync(tenantId);
  const existing = await legacyRepository.getPendingCheckout(tenantId, checkoutRequestId);
  if (!existing) return { ok: false, error: 'Checkout not found.' };
  const pkgs = await listHotspotPackagesAsync(true, tenantId);
  const pkg = pkgs.find((p) => p.id === existing.packageId || p.name === existing.packageName);
  const res = await legacyRepository.completeCheckoutAtomic({
    tenantId,
    checkoutRequestId,
    mpesaReceipt: mpesaReceiptNumber,
    signatureValid,
    renewalPolicy: cfg.renewalPolicy,
    retainOnDisconnect: cfg.retainValidityOnDisconnect,
    downloadMbps: pkg?.downloadMbps || 10,
    uploadMbps: pkg?.uploadMbps || 5,
    durationMinutes: pkg?.durationMinutes || 60,
  });
  return res;
}

export async function failHotspotCheckoutByIdAsync(
  checkoutRequestId: string,
  reason: string,
  signatureValid = true,
  tenantId = DEFAULT_PLATFORM_TENANT_KEY
) {
  if (!isPostgresAuthoritative()) {
    failHotspotCheckoutById(checkoutRequestId, reason, signatureValid);
    return;
  }
  await legacyRepository.failPendingCheckout(tenantId, checkoutRequestId, reason, signatureValid);
}
