import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Lock,
  Moon,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import {
  AmbientLiquidBackdrop,
  ELASTIC_SPRING,
  LIQUID_SPRING,
  LiquidButton,
  MORPH_SPRING,
  SOFT_SPRING,
} from '../LiquidPrimitives.tsx';
import { formatKes, isValidKenyanPhone, normalizeKenyanPhone } from '../../lib/validation.ts';

interface PortalConfig {
  enabled: boolean;
  trialDurationMinutes: number;
  trialDownloadMbps: number;
  trialUploadMbps: number;
  cooldownHours: number;
  requirePhoneVerification: boolean;
  businessName: string;
  welcomeHeadline: string;
  welcomeSubtext: string;
}

interface HotspotPkg {
  id: string;
  name: string;
  priceKes: number;
  downloadMbps: number;
  uploadMbps: number;
  billingCycle: 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';
  durationMinutes: number;
  durationLabel: string;
  dataAllowanceGb: number;
  description: string;
}

interface ActiveSession {
  id: string;
  type: 'trial' | 'paid';
  macAddress: string;
  ipAddress: string;
  packageName: string;
  downloadMbps: number;
  uploadMbps: number;
  startedAt: number;
  expiresAt: number;
  status: 'active' | 'expired' | 'terminated';
  terminatedReason?: string;
}

interface CheckoutState {
  checkoutRequestId: string;
  mode: 'live' | 'sandbox_unconfigured';
  status: 'pending' | 'completed' | 'failed';
  phone: string;
  packageName: string;
  amountKes: number;
  message: string;
}

type PortalStage =
  | 'welcome'
  | 'activating'
  | 'active'
  | 'expired'
  | 'packages'
  | 'checkout'
  | 'waiting'
  | 'payment_success'
  | 'connected';

function getOrCreateDeviceId(): string {
  const key = 'fleitexlink_hotspot_device_id';
  try {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const generated = `DEV-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
    localStorage.setItem(key, generated);
    return generated;
  } catch {
    return `DEV-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  }
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function HotspotPortal({
  darkMode,
  onToggleDarkMode,
  onNavigatePath,
}: {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onNavigatePath: (path: string) => void;
}) {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const routerMac = params.get('mac') || '';
  const routerIp = params.get('ip') || '';
  const deviceId = useMemo(() => getOrCreateDeviceId(), []);

  const [stage, setStage] = useState<PortalStage>('welcome');
  const [config, setConfig] = useState<PortalConfig>({
    enabled: true,
    trialDurationMinutes: 15,
    trialDownloadMbps: 5,
    trialUploadMbps: 2,
    cooldownHours: 24,
    requirePhoneVerification: false,
    businessName: 'fleitexLink Wi-Fi',
    welcomeHeadline: 'Welcome! Enjoy 15 minutes of free internet.',
    welcomeSubtext: 'One complimentary high-speed trial session per device. No payment details required to get started.',
  });
  const [packages, setPackages] = useState<HotspotPkg[]>([]);
  const [cycleFilter, setCycleFilter] = useState<'all' | 'hourly' | 'daily' | 'weekly' | 'monthly'>('all');
  const [trialPhone, setTrialPhone] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [session, setSession] = useState<ActiveSession | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);

  const [selectedPkg, setSelectedPkg] = useState<HotspotPkg | null>(null);
  const [hoveredPkgId, setHoveredPkgId] = useState<string | null>(null);
  const [mpesaPhone, setMpesaPhone] = useState('');
  const [checkout, setCheckout] = useState<CheckoutState | null>(null);
  const [checkoutRippleKey, setCheckoutRippleKey] = useState(0);

  const loadPortalInfo = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ mac: routerMac, deviceId }).toString();
      const res = await fetch(`/api/hotspot/portal-info?${qs}`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        config: PortalConfig;
        packages: HotspotPkg[];
        eligibility: { eligible: boolean; reason?: string; activeSession?: ActiveSession };
      };
      setConfig(data.config);
      setPackages(data.packages);
      if (data.eligibility.activeSession) {
        const s = data.eligibility.activeSession;
        setSession(s);
        setRemainingSeconds(Math.max(0, Math.floor((s.expiresAt - Date.now()) / 1000)));
        setStage(s.type === 'paid' ? 'connected' : 'active');
      }
    } finally {
      setLoading(false);
    }
  }, [routerMac, deviceId]);

  useEffect(() => {
    void loadPortalInfo();
  }, [loadPortalInfo]);

  // Smooth display tick synced to server-authoritative session polling
  useEffect(() => {
    if (!session || (stage !== 'active' && stage !== 'connected')) return;
    const ticker = window.setInterval(() => {
      setRemainingSeconds((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(ticker);
  }, [session, stage]);

  const syncSessionFromServer = useCallback(async () => {
    if (!session) return;
    try {
      const res = await fetch(`/api/hotspot/session/${encodeURIComponent(session.id)}`);
      if (!res.ok) return;
      const data = (await res.json()) as { session: ActiveSession | null; remainingSeconds: number };
      if (!data.session || data.session.status !== 'active' || data.remainingSeconds <= 0) {
        setSession(data.session);
        setRemainingSeconds(0);
        setStage('expired');
      } else {
        setSession(data.session);
        setRemainingSeconds(data.remainingSeconds);
      }
    } catch {
      // ignore transient network glitches while polling
    }
  }, [session]);

  useEffect(() => {
    if (!session || (stage !== 'active' && stage !== 'connected')) return;
    const poll = window.setInterval(() => void syncSessionFromServer(), 10000);
    return () => window.clearInterval(poll);
  }, [session, stage, syncSessionFromServer]);

  useEffect(() => {
    if ((stage === 'active' || stage === 'connected') && session && remainingSeconds === 0) {
      void syncSessionFromServer();
    }
  }, [remainingSeconds, stage, session, syncSessionFromServer]);

  // Poll verified M-Pesa confirmation status — never show success animation before backend confirms!
  useEffect(() => {
    if (stage !== 'waiting' || !checkout) return;
    const poll = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/hotspot/checkout/${encodeURIComponent(checkout.checkoutRequestId)}`);
        if (!res.ok) return;
        const data = (await res.json()) as {
          checkout: CheckoutState | null;
          session: ActiveSession | null;
          remainingSeconds: number;
        };
        if (data.checkout) {
          setCheckout(data.checkout);
          if (data.checkout.status === 'completed' && data.session) {
            setSession(data.session);
            setRemainingSeconds(data.remainingSeconds);
            setStage('payment_success');
            window.setTimeout(() => setStage('connected'), 1800);
          } else if (data.checkout.status === 'failed') {
            setErrorMsg(data.checkout.message);
            setStage('checkout');
          }
        }
      } catch {
        // ignore transient polling glitches
      }
    }, 3000);
    return () => window.clearInterval(poll);
  }, [stage, checkout]);

  const handleStartTrial = async () => {
    setErrorMsg('');
    if (config.requirePhoneVerification && !isValidKenyanPhone(trialPhone)) {
      setErrorMsg('Enter a valid Kenyan phone number (07XXXXXXXX, 01XXXXXXXX, 254XXXXXXXXX, or +254XXXXXXXXX).');
      return;
    }
    setSubmitting(true);
    setStage('activating');
    try {
      const res = await fetch('/api/hotspot/trial/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          macAddress: routerMac,
          deviceId,
          ipAddress: routerIp,
          phone: config.requirePhoneVerification ? normalizeKenyanPhone(trialPhone) : undefined,
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        session?: ActiveSession;
        remainingSeconds?: number;
      };
      if (!res.ok) {
        setErrorMsg(data.error || 'Free trial is unavailable for this device.');
        setStage(res.status === 409 ? 'expired' : 'welcome');
        return;
      }
      if (data.session) {
        setSession(data.session);
        setRemainingSeconds(data.remainingSeconds ?? config.trialDurationMinutes * 60);
        window.setTimeout(() => setStage('active'), 480);
      }
    } catch {
      setErrorMsg('Unable to reach the Wi-Fi authentication server. Please try again.');
      setStage('welcome');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMpesaCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (!selectedPkg) return;
    if (!isValidKenyanPhone(mpesaPhone)) {
      setErrorMsg('Enter a valid Safaricom M-Pesa number (07/01/+254/254).');
      return;
    }
    setSubmitting(true);
    setCheckoutRippleKey((k) => k + 1);
    try {
      const res = await fetch('/api/hotspot/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packageId: selectedPkg.id,
          phone: normalizeKenyanPhone(mpesaPhone),
          macAddress: routerMac,
          deviceId,
          ipAddress: routerIp,
        }),
      });
      const data = (await res.json()) as { checkout?: CheckoutState; error?: string };
      if (!res.ok || !data.checkout) {
        setErrorMsg(data.error || 'Could not initiate M-Pesa payment.');
        return;
      }
      setCheckout(data.checkout);
      setStage('waiting');
    } catch {
      setErrorMsg('Network error reaching payment gateway.');
    } finally {
      setSubmitting(false);
    }
  };

  const filteredPackages = useMemo(() => {
    if (cycleFilter === 'all') return packages;
    return packages.filter((p) => p.billingCycle === cycleFilter);
  }, [packages, cycleFilter]);

  const totalDurationSec = session
    ? session.type === 'trial'
      ? Math.max(60, config.trialDurationMinutes * 60)
      : Math.max(60, (session.expiresAt - session.startedAt) / 1000)
    : Math.max(60, config.trialDurationMinutes * 60);
  const progressRatio = session ? Math.max(0, Math.min(1, remainingSeconds / totalDurationSec)) : 1;

  // Dynamic countdown urgency emphasis as expiry nears
  const countdownTone: 'normal' | 'warning' | 'urgent' =
    stage === 'active' && remainingSeconds <= 60
      ? 'urgent'
      : stage === 'active' && remainingSeconds <= 180
        ? 'warning'
        : 'normal';

  const initialTrialLabel = `${String(config.trialDurationMinutes).padStart(2, '0')}:00`;

  return (
    <div className="min-h-screen flex flex-col relative overflow-x-clip bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <AmbientLiquidBackdrop />

      {/* Minimal mobile-first glass top bar */}
      <header className="w-full max-w-4xl mx-auto px-4 sm:px-6 pt-5 pb-3 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => setStage(session?.status === 'active' ? (session.type === 'paid' ? 'connected' : 'active') : 'welcome')}
          className="flex items-center gap-2.5 cursor-pointer whitespace-nowrap shrink-0"
        >
          <motion.span
            whileHover={{ scale: 1.08, rotate: -4 }}
            whileTap={{ scale: 0.92 }}
            transition={ELASTIC_SPRING}
            className="w-9 h-9 rounded-full bg-gradient-to-br from-[#2563eb] to-[#0ea5e9] text-white flex items-center justify-center shadow-[0_8px_20px_-6px_rgba(37,99,235,0.58),inset_0_1px_1px_rgba(255,255,255,0.45)]"
          >
            <Wifi className="w-4 h-4" />
          </motion.span>
          <span className="font-display font-bold text-base tracking-tight">{config.businessName}</span>
        </button>

        <div className="flex items-center gap-2">
          <LiquidButton
            variant="ghost"
            size="icon"
            className="w-9 h-9"
            onClick={onToggleDarkMode}
            aria-label="Toggle light and dark mode"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </LiquidButton>
          <button
            type="button"
            onClick={() => onNavigatePath('/client/login')}
            className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2.5 py-1.5 cursor-pointer whitespace-nowrap"
          >
            Account login
          </button>
        </div>
      </header>

      {/* Main Continuous Liquid Glass Experience */}
      <main className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 py-4 sm:py-8 flex flex-col justify-center">
        {loading ? (
          <motion.div
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            className="mx-auto liquid-pill-track rounded-full px-6 py-3 text-xs font-medium"
          >
            Connecting to Wi-Fi portal...
          </motion.div>
        ) : (
          <LayoutGroup id="hotspot-flow">
            <AnimatePresence mode="wait">
              {/* 1. WELCOME PAGE */}
              {stage === 'welcome' && (
                <motion.section
                  key="welcome"
                  layoutId="portal-primary-container"
                  initial={{ opacity: 0, y: 24, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -16, scale: 0.96 }}
                  transition={MORPH_SPRING}
                  className="liquid-shell rounded-[36px] p-6 sm:p-10 max-w-xl w-full mx-auto text-center space-y-6"
                >
                  <div className="space-y-2.5">
                    <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
                      High-speed JTL Fiber Hotspot
                    </p>
                    <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-balance leading-tight">
                      {config.welcomeHeadline}
                    </h1>
                    <p className="text-sm text-[var(--text-secondary)] max-w-md mx-auto leading-relaxed">
                      {config.welcomeSubtext}
                    </p>
                  </div>

                  {/* Liquid Countdown Glass Ring showing 15:00 initially */}
                  <LiquidCountdownRing
                    progress={1}
                    display={initialTrialLabel}
                    unit="FREE TRIAL READY"
                    sublabel={`${config.trialDownloadMbps} Mbps speed · No card required`}
                    tone="normal"
                  />

                  {config.requirePhoneVerification && (
                    <div className="max-w-xs mx-auto text-left space-y-1.5">
                      <label className="text-xs font-medium text-[var(--text-secondary)] block">
                        Verify phone number to prevent repeat trials
                      </label>
                      <input
                        type="tel"
                        value={trialPhone}
                        onChange={(e) => setTrialPhone(e.target.value)}
                        placeholder="0712345678"
                        className="field-input font-mono-num text-center"
                      />
                    </div>
                  )}

                  {errorMsg && (
                    <p className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-2xl px-4 py-2.5">
                      {errorMsg}
                    </p>
                  )}

                  {/* Signature Elastic Liquid Start Free Internet Button */}
                  <div className="space-y-3.5 pt-1">
                    <motion.button
                      type="button"
                      whileHover={{ scale: 1.03, y: -2 }}
                      whileTap={{ scale: 0.92, y: 1 }}
                      transition={ELASTIC_SPRING}
                      disabled={submitting || !config.enabled}
                      onClick={() => void handleStartTrial()}
                      className="liquid-btn-sheen relative w-full py-4 px-7 rounded-full bg-gradient-to-r from-[#1d4ed8] via-[#2563eb] to-[#0ea5e9] text-white font-display font-semibold text-base shadow-[0_18px_40px_-10px_rgba(37,99,235,0.62),inset_0_1.5px_1px_rgba(255,255,255,0.52),inset_0_-2px_4px_rgba(15,23,42,0.22)] cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2.5"
                    >
                      <Zap className="w-4 h-4" />
                      <span>{config.enabled ? 'Start Free Internet' : 'Free Trial Paused'}</span>
                    </motion.button>

                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.96 }}
                      onClick={() => {
                        setErrorMsg('');
                        setStage('packages');
                      }}
                      className="text-xs font-medium text-[var(--text-secondary)] hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer inline-flex items-center gap-1"
                    >
                      Skip trial and view Wi-Fi packages
                      <ArrowRight className="w-3.5 h-3.5" />
                    </motion.button>
                  </div>

                  <div className="pt-4 border-t border-[var(--glass-stroke)] flex items-center justify-center gap-5 text-[11px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1">
                      <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      MikroTik enforced
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Lock className="w-3.5 h-3.5" />
                      Device-locked trial
                    </span>
                  </div>
                </motion.section>
              )}

              {/* 2. FREE TRIAL ACTIVATION MORPH */}
              {stage === 'activating' && (
                <motion.section
                  key="activating"
                  layoutId="portal-primary-container"
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.96 }}
                  transition={MORPH_SPRING}
                  className="liquid-shell rounded-[36px] p-10 max-w-md w-full mx-auto text-center space-y-6"
                >
                  <div className="relative w-28 h-28 mx-auto flex items-center justify-center">
                    <motion.span
                      animate={{ scale: [1, 1.45, 1], opacity: [0.5, 0, 0.5] }}
                      transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
                      className="absolute inset-0 rounded-full bg-blue-500/30"
                    />
                    <motion.span
                      animate={{ rotate: 360 }}
                      transition={{ duration: 1.8, repeat: Infinity, ease: 'linear' }}
                      className="absolute inset-2 rounded-full border-2 border-transparent border-t-blue-600 border-r-sky-400"
                    />
                    <div className="w-18 h-18 rounded-full liquid-countdown-glass flex items-center justify-center">
                      <Zap className="w-7 h-7 text-blue-600 dark:text-blue-400" />
                    </div>
                  </div>
                  <div>
                    <h2 className="font-display text-xl font-semibold">Activating your session</h2>
                    <p className="text-xs text-[var(--text-secondary)] mt-1">
                      Registering device with MikroTik Hotspot...
                    </p>
                  </div>
                </motion.section>
              )}

              {/* 3. ACTIVE FREE OR 9. ACTIVE PAID SESSION */}
              {(stage === 'active' || stage === 'connected') && session && (
                <motion.section
                  key={stage}
                  layoutId="portal-primary-container"
                  initial={{ opacity: 0, y: 20, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95, y: -12 }}
                  transition={MORPH_SPRING}
                  className="liquid-shell rounded-[36px] p-6 sm:p-10 max-w-xl w-full mx-auto text-center space-y-6"
                >
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400 inline-flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      {stage === 'connected' ? 'Paid Wi-Fi active' : 'Free trial session active'}
                    </p>
                    <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight">
                      {stage === 'connected' ? 'You are connected' : 'Enjoy your free internet'}
                    </h1>
                    <p className="text-xs text-[var(--text-secondary)]">
                      {session.packageName} · Timer synced directly from the MikroTik router session.
                    </p>
                  </div>

                  <LiquidCountdownRing
                    progress={progressRatio}
                    display={formatCountdown(remainingSeconds)}
                    unit={countdownTone === 'urgent' ? 'EXPIRING SOON' : 'REMAINING'}
                    sublabel={`${session.downloadMbps} Mbps down / ${session.uploadMbps} Mbps up`}
                    tone={countdownTone}
                  />

                  <div className="grid grid-cols-2 gap-3 text-xs text-left">
                    <div className="liquid-card rounded-2xl p-3.5">
                      <span className="text-[var(--text-muted)] block">Device MAC</span>
                      <span className="font-mono-num font-semibold mt-0.5 block truncate">{session.macAddress}</span>
                    </div>
                    <div className="liquid-card rounded-2xl p-3.5">
                      <span className="text-[var(--text-muted)] block">Session ID</span>
                      <span className="font-mono-num font-semibold mt-0.5 block truncate">{session.id}</span>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
                    <LiquidButton variant="primary" onClick={() => setStage('packages')} className="w-full sm:w-auto">
                      {stage === 'connected' ? 'Extend / Switch package' : 'Upgrade to unlimited plan'}
                    </LiquidButton>
                    <LiquidButton variant="glass" onClick={() => void syncSessionFromServer()} className="w-full sm:w-auto">
                      <Clock className="w-4 h-4" />
                      Sync router timer
                    </LiquidButton>
                  </div>
                </motion.section>
              )}

              {/* 4. TRIAL EXPIRY WITH LIQUID RIPPLE */}
              {stage === 'expired' && (
                <motion.section
                  key="expired"
                  layoutId="portal-primary-container"
                  initial={{ opacity: 0, scale: 0.92, y: 20 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.95, y: -12 }}
                  transition={MORPH_SPRING}
                  className="liquid-shell rounded-[36px] p-7 sm:p-10 max-w-lg w-full mx-auto text-center space-y-6"
                >
                  <div className="relative w-24 h-24 mx-auto flex items-center justify-center">
                    <motion.span
                      initial={{ scale: 0.6, opacity: 0.7 }}
                      animate={{ scale: 1.9, opacity: 0 }}
                      transition={{ duration: 1.6, repeat: Infinity, ease: 'easeOut' }}
                      className="absolute inset-0 rounded-full border-2 border-amber-500/45"
                    />
                    <div className="relative z-10 w-20 h-20 rounded-full liquid-countdown-glass flex items-center justify-center">
                      <WifiOff className="w-8 h-8 text-amber-500" />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-balance">
                      Your free internet session has ended.
                    </h1>
                    <p className="text-sm text-[var(--text-secondary)]">
                      Stay connected! Choose a package to continue browsing.
                    </p>
                  </div>

                  {errorMsg && (
                    <p className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 rounded-2xl px-4 py-2.5">
                      {errorMsg}
                    </p>
                  )}

                  <LiquidButton
                    variant="primary"
                    onClick={() => {
                      setErrorMsg('');
                      setStage('packages');
                    }}
                    className="w-full py-3.5 text-sm"
                  >
                    View available packages
                    <ArrowRight className="w-4 h-4" />
                  </LiquidButton>
                </motion.section>
              )}

              {/* 5. FLOATING LIQUID PACKAGE SELECTION */}
              {stage === 'packages' && (
                <motion.section
                  key="packages"
                  initial={{ opacity: 0, y: 18 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -12 }}
                  transition={MORPH_SPRING}
                  className="space-y-6"
                >
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                    <div>
                      <button
                        type="button"
                        onClick={() => setStage(session?.status === 'active' ? (session.type === 'paid' ? 'connected' : 'active') : 'welcome')}
                        className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 mb-2 cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" /> Back
                      </button>
                      <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight">
                        Choose your Wi-Fi package
                      </h1>
                      <p className="text-xs text-[var(--text-secondary)] mt-1">
                        Choose a package to review its speed, duration and price. Payments will open after Safaricom setup.
                      </p>
                    </div>

                    <div className="inline-flex items-center gap-1 p-1 rounded-full liquid-pill-track overflow-x-auto">
                      {(['all', 'hourly', 'daily', 'weekly', 'monthly'] as const).map((cycle) => (
                        <button
                          key={cycle}
                          type="button"
                          onClick={() => setCycleFilter(cycle)}
                          className={`relative px-3.5 py-1.5 rounded-full text-xs font-medium capitalize whitespace-nowrap cursor-pointer transition-colors ${
                            cycleFilter === cycle
                              ? 'text-white dark:text-[#10141c]'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {cycleFilter === cycle && (
                            <motion.span
                              layoutId="hotspotCyclePill"
                              transition={LIQUID_SPRING}
                              className="absolute inset-0 rounded-full liquid-lens-active"
                            />
                          )}
                          <span className="relative z-10">{cycle}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {filteredPackages.map((pkg) => {
                      const isDimmed = hoveredPkgId !== null && hoveredPkgId !== pkg.id;
                      return (
                        <motion.div
                          key={pkg.id}
                          layoutId={`pkg-morph-${pkg.id}`}
                          onHoverStart={() => setHoveredPkgId(pkg.id)}
                          onHoverEnd={() => setHoveredPkgId(null)}
                          whileHover={{ y: -6, scale: 1.022 }}
                          whileTap={{ scale: 0.96, y: -1 }}
                          animate={{ opacity: isDimmed ? 0.72 : 1, scale: isDimmed ? 0.985 : 1 }}
                          transition={MORPH_SPRING}
                          onClick={() => {
                            setSelectedPkg(pkg);
                            setErrorMsg('');
                            setStage('checkout');
                          }}
                          className="liquid-package-card rounded-[28px] p-5 flex flex-col justify-between cursor-pointer"
                        >
                          <div className="relative z-10">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <h3 className="font-display text-base font-semibold">{pkg.name}</h3>
                                <p className="text-xs text-blue-600 dark:text-blue-400 font-medium mt-0.5">
                                  {pkg.durationLabel}
                                </p>
                              </div>
                              <span className="text-[11px] font-mono-num text-[var(--text-muted)]">
                                {pkg.downloadMbps} Mbps
                              </span>
                            </div>

                            <p className="mt-4 font-display text-3xl font-semibold tracking-tight font-mono-num">
                              {formatKes(pkg.priceKes)}
                            </p>

                            <p className="mt-2 text-xs text-[var(--text-secondary)] leading-relaxed">
                              {pkg.description}
                            </p>

                            <div className="mt-4 pt-3 border-t border-[var(--glass-stroke)] flex items-center justify-between text-xs text-[var(--text-muted)]">
                              <span>Speed {pkg.downloadMbps}/{pkg.uploadMbps} Mbps</span>
                              <span>{pkg.dataAllowanceGb > 0 ? `${pkg.dataAllowanceGb} GB` : 'Unlimited'}</span>
                            </div>
                          </div>

                          <div className="relative z-10 mt-5">
                            <LiquidButton
                              variant="primary"
                              className="w-full"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedPkg(pkg);
                                setErrorMsg('');
                                setStage('checkout');
                              }}
                            >
                              Select package
                            </LiquidButton>
                          </div>
                        </motion.div>
                      );
                    })}
                  </div>
                </motion.section>
              )}

              {/* 6. MORPHED M-PESA CHECKOUT PANEL */}
              {stage === 'checkout' && selectedPkg && (
                <motion.section
                  key="checkout"
                  layoutId={`pkg-morph-${selectedPkg.id}`}
                  initial={{ opacity: 0.7, scale: 0.96 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.94, y: -10 }}
                  transition={MORPH_SPRING}
                  className="liquid-payment-panel rounded-[34px] p-6 sm:p-8 max-w-md w-full mx-auto space-y-5 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setStage('packages')}
                    className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Change package
                  </button>

                  <div>
                    <h1 className="font-display text-2xl font-semibold tracking-tight">Package selected</h1>
                    <p className="text-xs text-[var(--text-secondary)] mt-1">
                      Your package is ready to purchase. M-Pesa payments will be enabled after Safaricom Daraja setup.
                    </p>
                  </div>

                  <div className="liquid-card rounded-2xl p-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-muted)]">Selected package</span>
                      <span className="font-semibold text-[var(--text-primary)]">{selectedPkg.name}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-muted)]">Speed & duration</span>
                      <span className="font-mono-num">
                        {selectedPkg.downloadMbps} Mbps · {selectedPkg.durationLabel}
                      </span>
                    </div>
                    <div className="pt-2 border-t border-[var(--glass-stroke)] flex items-center justify-between text-sm">
                      <span className="font-medium">Total due</span>
                      <span className="font-display font-semibold font-mono-num text-blue-600 dark:text-blue-400">
                        {formatKes(selectedPkg.priceKes)}
                      </span>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 space-y-2">
                    <p className="text-sm font-semibold text-[var(--text-primary)]">M-Pesa checkout temporarily unavailable</p>
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                      We are completing Safaricom payment registration. No money will be requested or deducted today, and selecting a package will not activate internet access.
                    </p>
                  </div>
                  <LiquidButton variant="glass" disabled className="w-full opacity-60 cursor-not-allowed">
                    <Lock className="w-4 h-4" />
                    Payments opening after Safaricom setup
                  </LiquidButton>
                  <LiquidButton variant="ghost" onClick={() => setStage('packages')} className="w-full">
                    <ArrowLeft className="w-4 h-4" /> Choose another package
                  </LiquidButton>
                  {errorMsg && (
                    <p className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-2xl px-4 py-2.5">
                      {errorMsg}
                    </p>
                  )}

                  {/* Checkout form intentionally withheld until verified Daraja credentials are configured. */}
                  {false && <form onSubmit={handleMpesaCheckout} className="space-y-4">
                    <label className="block space-y-1.5">
                      <span className="text-xs font-medium text-[var(--text-secondary)]">
                        Safaricom M-Pesa phone number
                      </span>
                      <input
                        type="tel"
                        required
                        value={mpesaPhone}
                        onChange={(e) => setMpesaPhone(e.target.value)}
                        placeholder="0712345678"
                        className="field-input font-mono-num text-base py-3"
                      />
                    </label>

                    <div className="relative">
                      <motion.button
                        type="submit"
                        disabled={submitting}
                        whileHover={{ scale: 1.025, y: -1.5 }}
                        whileTap={{ scale: 0.93 }}
                        transition={ELASTIC_SPRING}
                        className={`liquid-btn-sheen relative w-full py-3.5 px-6 rounded-full font-display font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer transition-all ${
                          submitting
                            ? 'liquid-pill-track text-[var(--text-primary)]'
                            : 'bg-gradient-to-r from-[#1d4ed8] via-[#2563eb] to-[#0ea5e9] text-white shadow-[0_14px_30px_-8px_rgba(37,99,235,0.58),inset_0_1px_1px_rgba(255,255,255,0.45)]'
                        }`}
                      >
                        {submitting ? (
                          <>
                            <motion.span
                              animate={{ rotate: 360 }}
                              transition={{ duration: 0.9, repeat: Infinity, ease: 'linear' }}
                              className="w-4 h-4 rounded-full border-2 border-blue-500/30 border-t-blue-600"
                            />
                            <span>Sending M-Pesa prompt...</span>
                          </>
                        ) : (
                          <>
                            <Smartphone className="w-4 h-4" />
                            <span>Pay with M-Pesa · {formatKes(selectedPkg.priceKes)}</span>
                          </>
                        )}
                      </motion.button>
                      {checkoutRippleKey > 0 && submitting && (
                        <motion.span
                          key={checkoutRippleKey}
                          initial={{ scale: 0.85, opacity: 0.55 }}
                          animate={{ scale: 1.35, opacity: 0 }}
                          transition={{ duration: 0.75, ease: 'easeOut' }}
                          className="pointer-events-none absolute inset-0 rounded-full border border-blue-500/50"
                        />
                      )}
                    </div>
                  </form>}
                </motion.section>
              )}

              {/* 7. PAYMENT PROCESSING / WAITING FOR M-PESA CONFIRMATION */}
              {stage === 'waiting' && checkout && (
                <motion.section
                  key="waiting"
                  layoutId="portal-primary-container"
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  transition={MORPH_SPRING}
                  className="liquid-payment-panel rounded-[36px] p-7 sm:p-10 max-w-md w-full mx-auto text-center space-y-6"
                >
                  <div className="relative w-28 h-28 mx-auto flex items-center justify-center">
                    <motion.span
                      animate={{ scale: [1, 1.4, 1], opacity: [0.55, 0.08, 0.55] }}
                      transition={{ duration: 2.1, repeat: Infinity, ease: 'easeInOut' }}
                      className="absolute inset-0 rounded-full bg-blue-500/30 blur-md"
                    />
                    <motion.span
                      animate={{ rotate: 360 }}
                      transition={{ duration: 2.4, repeat: Infinity, ease: 'linear' }}
                      className="absolute inset-1 rounded-full border-2 border-transparent border-t-blue-600 border-r-sky-400"
                    />
                    <div className="relative z-10 w-20 h-20 rounded-full liquid-countdown-glass flex items-center justify-center">
                      <Smartphone className="w-7 h-7 text-blue-600 dark:text-blue-400" />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <h1 className="font-display text-2xl font-semibold tracking-tight">
                      Waiting for M-Pesa confirmation
                    </h1>
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      Check <span className="font-mono-num font-semibold">{checkout.phone}</span> and enter your PIN to pay{' '}
                      <span className="font-mono-num font-semibold">{formatKes(checkout.amountKes)}</span> for{' '}
                      <span className="font-medium">{checkout.packageName}</span>.
                    </p>
                  </div>

                  {/* Subtle animated liquid progress indicator */}
                  <div className="h-1.5 w-full rounded-full bg-slate-200/70 dark:bg-white/10 overflow-hidden relative">
                    <div className="liquid-progress-shimmer absolute inset-y-0 w-1/2 rounded-full bg-gradient-to-r from-transparent via-blue-500 to-sky-400" />
                  </div>

                  <div className="rounded-2xl p-3.5 bg-black/[0.03] dark:bg-white/[0.04] text-[11px] text-[var(--text-secondary)] space-y-1">
                    <p className="font-mono-num text-[var(--text-muted)]">Ref: {checkout.checkoutRequestId}</p>
                    <p>{checkout.message}</p>
                  </div>

                  <div className="flex items-center justify-center gap-3">
                    <LiquidButton variant="ghost" size="sm" onClick={() => setStage('checkout')}>
                      Change number
                    </LiquidButton>
                    <LiquidButton variant="glass" size="sm" onClick={() => setStage('packages')}>
                      View packages
                    </LiquidButton>
                  </div>
                </motion.section>
              )}

              {/* 8. VERIFIED PAYMENT SUCCESS BURST (Only rendered after server callback confirms) */}
              {stage === 'payment_success' && (
                <motion.section
                  key="payment_success"
                  layoutId="portal-primary-container"
                  initial={{ opacity: 0, scale: 0.88 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 1.04 }}
                  transition={ELASTIC_SPRING}
                  className="liquid-payment-panel rounded-[36px] p-10 max-w-md w-full mx-auto text-center space-y-5"
                >
                  <div className="relative w-24 h-24 mx-auto flex items-center justify-center">
                    <motion.span
                      initial={{ scale: 0.6, opacity: 0.8 }}
                      animate={{ scale: 1.9, opacity: 0 }}
                      transition={{ duration: 0.9, ease: 'easeOut' }}
                      className="absolute inset-0 rounded-full bg-emerald-500/35"
                    />
                    <motion.div
                      initial={{ scale: 0, rotate: -25 }}
                      animate={{ scale: 1, rotate: 0 }}
                      transition={ELASTIC_SPRING}
                      className="relative z-10 w-20 h-20 rounded-full bg-gradient-to-br from-emerald-400 to-emerald-600 text-white flex items-center justify-center shadow-[0_14px_34px_-8px_rgba(16,185,129,0.6)]"
                    >
                      <Check className="w-10 h-10 stroke-[2.8]" />
                    </motion.div>
                  </div>
                  <div className="space-y-1">
                    <h1 className="font-display text-2xl font-semibold tracking-tight">Payment confirmed</h1>
                    <p className="text-xs text-[var(--text-secondary)]">Activating your high-speed internet session...</p>
                  </div>
                </motion.section>
              )}
            </AnimatePresence>
          </LayoutGroup>
        )}
      </main>
    </div>
  );
}

// Curved Liquid Glass Circular Countdown with rotating gradient sheen & urgency shift
function LiquidCountdownRing({
  progress,
  display,
  unit,
  sublabel,
  tone,
}: {
  progress: number;
  display: string;
  unit: string;
  sublabel: string;
  tone: 'normal' | 'warning' | 'urgent';
}) {
  const r = 98;
  const circumference = 2 * Math.PI * r;
  const offset = circumference * (1 - Math.max(0, Math.min(1, progress)));

  const palette =
    tone === 'urgent'
      ? { start: '#dc2626', end: '#f97316', text: 'text-red-600 dark:text-red-400', halo: 'rgba(239,68,68,0.28)' }
      : tone === 'warning'
        ? { start: '#d97706', end: '#fbbf24', text: 'text-amber-600 dark:text-amber-400', halo: 'rgba(245,158,11,0.26)' }
        : { start: '#1d4ed8', end: '#38bdf8', text: 'text-blue-600 dark:text-blue-400', halo: 'rgba(37,99,235,0.28)' };

  return (
    <div className="relative w-[244px] h-[244px] mx-auto flex items-center justify-center select-none">
      {/* Subtle rotating liquid glow halo */}
      <div
        className="liquid-ring-spin absolute inset-2 rounded-full blur-xl opacity-55"
        style={{
          background: `conic-gradient(from 0deg, transparent, ${palette.halo}, transparent 60%)`,
        }}
      />

      {/* Curved Frosted Liquid Glass Torus Disc */}
      <div className="absolute inset-4 rounded-full liquid-countdown-glass" />

      <svg viewBox="0 0 240 240" className="absolute inset-0 w-full h-full -rotate-90 overflow-visible">
        <defs>
          <linearGradient id={`liqGrad-${tone}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={palette.start} />
            <stop offset="100%" stopColor={palette.end} />
          </linearGradient>
        </defs>
        <circle
          cx={120}
          cy={120}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={9}
          className="text-slate-300/40 dark:text-white/10"
        />
        <motion.circle
          cx={120}
          cy={120}
          r={r}
          fill="none"
          stroke={`url(#liqGrad-${tone})`}
          strokeWidth={9}
          strokeLinecap="round"
          strokeDasharray={circumference}
          animate={{ strokeDashoffset: offset }}
          transition={SOFT_SPRING}
          style={{ filter: `drop-shadow(0 0 10px ${palette.halo})` }}
        />
      </svg>

      <div className="relative z-10 flex flex-col items-center text-center px-6">
        <Sparkles className={`w-4 h-4 mb-1 ${palette.text}`} />
        <motion.span
          key={tone}
          initial={{ scale: 0.94 }}
          animate={{ scale: 1 }}
          transition={ELASTIC_SPRING}
          className="font-display text-[44px] font-bold tracking-tight font-mono-num leading-none"
        >
          {display}
        </motion.span>
        <span className={`mt-1.5 text-[10px] font-semibold tracking-wider ${palette.text}`}>
          {unit}
        </span>
        <span className="mt-1 text-[11px] text-[var(--text-muted)] leading-tight">{sublabel}</span>
      </div>
    </div>
  );
}
