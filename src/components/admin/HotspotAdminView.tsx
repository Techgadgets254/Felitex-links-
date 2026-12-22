import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  WifiOff,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../../lib/apiClient.ts';
import { LiquidButton, LiquidCard, StatusText } from '../LiquidPrimitives.tsx';
import type { InternetPackage } from '../../types/isp.ts';

interface HotspotConfig {
  enabled: boolean;
  trialDurationMinutes: number;
  trialDownloadMbps: number;
  trialUploadMbps: number;
  cooldownHours: number;
  requirePhoneVerification: boolean;
  maxConcurrentTrials: number;
  renewalPolicy: 'extend_remaining' | 'replace_reset';
  retainValidityOnDisconnect: boolean;
  macRandomizationPolicy: 'flag_only' | 'require_phone_if_random';
  businessName: string;
  welcomeHeadline: string;
  welcomeSubtext: string;
}

interface HotspotSessionRow {
  id: string;
  type: 'trial' | 'paid';
  hotspotUsername?: string;
  macAddress: string;
  ipAddress: string;
  phone?: string;
  packageName: string;
  status: 'pending_router' | 'active' | 'expired' | 'terminated';
  remainingSeconds: number;
  routerCommand: string;
}

interface TrialHistoryRow {
  id: string;
  deviceMac: string;
  deviceIdentifier: string;
  verifiedPhone?: string;
  macRandomizedFlag: boolean;
  trialStartedAt: string;
  trialExpiresAt: string;
  trialStatus: string;
}

interface ActivationQueueRow {
  id: string;
  operation: string;
  deviceMac: string;
  hotspotUsername?: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  lastError?: string;
}

interface BillingOverview {
  paymentCallbacks: Array<{
    id: string;
    checkoutRequestId: string;
    mpesaReceiptNumber?: string;
    resultCode: number;
    resultDesc: string;
    signatureValid: boolean;
    isDuplicate: boolean;
    receivedAt: string;
  }>;
  auditLogs: Array<{
    id: string;
    actorEmail: string;
    action: string;
    targetType: string;
    createdAt: string;
  }>;
  networkEvents: Array<{
    id: string;
    severity: string;
    eventType: string;
    summary: string;
    createdAt: string;
  }>;
}

type AdminTab = 'overview' | 'trials' | 'queue' | 'audit';

export function HotspotAdminView({
  packages,
  onOpenPortal,
}: {
  packages: InternetPackage[];
  onOpenPortal: () => void;
}) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [config, setConfig] = useState<HotspotConfig | null>(null);
  const [sessions, setSessions] = useState<HotspotSessionRow[]>([]);
  const [trials, setTrials] = useState<TrialHistoryRow[]>([]);
  const [queue, setQueue] = useState<ActivationQueueRow[]>([]);
  const [billing, setBilling] = useState<BillingOverview | null>(null);
  const [script, setScript] = useState('');
  const [saving, setSaving] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);

  const loadOverview = async () => {
    const [hs, bill] = await Promise.all([
      apiRequest<{
        config: HotspotConfig;
        sessions: HotspotSessionRow[];
        trialHistory: TrialHistoryRow[];
        activationQueue: ActivationQueueRow[];
        mikrotikScript: string;
      }>('/api/admin/hotspot/overview'),
      apiRequest<BillingOverview>('/api/admin/billing/overview'),
    ]);
    setConfig(hs.config);
    setSessions(hs.sessions);
    setTrials(hs.trialHistory || []);
    setQueue(hs.activationQueue || []);
    setScript(hs.mikrotikScript);
    setBilling(bill);
  };

  useEffect(() => {
    void loadOverview().catch(() => undefined);
  }, []);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    setSaving(true);
    setNotice('');
    try {
      const res = await apiRequest<{ config: HotspotConfig; mikrotikScript: string }>('/api/admin/hotspot/config', {
        method: 'PUT',
        body: JSON.stringify(config),
      });
      setConfig(res.config);
      setScript(res.mikrotikScript);
      setNotice('Hotspot billing & free-trial policies updated.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to save rules.');
    } finally {
      setSaving(false);
    }
  };

  const handleSyncPackages = async () => {
    if (!packages.length) {
      setNotice('No Firestore packages to sync yet. Using default hourly/daily/weekly/monthly hotspot catalog.');
      return;
    }
    try {
      const mapped = packages.map((p) => {
        const mins = p.durationMinutes || Math.max(60, Math.round((p.durationDays || 30) * 1440));
        const label =
          p.durationLabel ||
          (mins < 1440 ? `${Math.round(mins / 60)} Hour${Math.round(mins / 60) === 1 ? '' : 's'}` : `${p.durationDays} Day${p.durationDays === 1 ? '' : 's'}`);
        return {
          id: p.id,
          name: p.name,
          priceKes: p.priceKes,
          downloadMbps: p.downloadMbps,
          uploadMbps: p.uploadMbps,
          billingCycle: p.billingCycle,
          durationMinutes: mins,
          durationLabel: label,
          dataAllowanceGb: p.dataAllowanceGb || 0,
          description: p.description || `${p.downloadMbps} Mbps Wi-Fi access`,
          available: p.available,
        };
      });
      await apiRequest('/api/admin/hotspot/packages/sync', {
        method: 'POST',
        body: JSON.stringify({ packages: mapped }),
      });
      setNotice(`Published ${mapped.length} packages to the live /hotspot captive portal.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Package sync failed.');
    }
  };

  const handleTerminate = async (id: string) => {
    await apiRequest(`/api/admin/hotspot/session/${encodeURIComponent(id)}/terminate`, { method: 'POST' });
    await loadOverview();
    setNotice(`Terminated session ${id}.`);
  };

  const handleRetryQueue = async (queueId?: string) => {
    setRetrying(true);
    setNotice('');
    try {
      if (queueId) {
        const r = await apiRequest<{ message: string }>(`/api/admin/activation-queue/${encodeURIComponent(queueId)}/retry`, {
          method: 'POST',
        });
        setNotice(r.message);
      } else {
        const r = await apiRequest<{ processed: number; succeeded: number; stillPending: number }>(
          '/api/admin/activation-queue/retry',
          { method: 'POST' }
        );
        setNotice(`Processed ${r.processed} queued items (${r.succeeded} succeeded, ${r.stillPending} still pending).`);
      }
      await loadOverview();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Retry failed.');
    } finally {
      setRetrying(false);
    }
  };

  const copyScript = async () => {
    await navigator.clipboard.writeText(script).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const activeTrials = sessions.filter((s) => s.type === 'trial' && s.status === 'active').length;
  const activePaid = sessions.filter((s) => s.type === 'paid' && (s.status === 'active' || s.status === 'pending_router')).length;
  const pendingQueue = queue.filter((q) => q.status === 'queued' || q.status === 'retrying').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Hotspot billing engine</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            MikroTik 15-minute trials, permanent device history, paid renewal policy, offline retry queue, and callback audit trail.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <LiquidButton variant="glass" size="sm" onClick={() => void handleSyncPackages()}>
            <RefreshCw className="w-3.5 h-3.5" />
            Sync packages
          </LiquidButton>
          <LiquidButton variant="primary" size="sm" onClick={onOpenPortal}>
            <ExternalLink className="w-3.5 h-3.5" />
            Open /hotspot
          </LiquidButton>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="inline-flex items-center p-1 rounded-full liquid-pill-track gap-0.5">
        {([
          { id: 'overview', label: 'Rules & Sessions' },
          { id: 'trials', label: `Trial History (${trials.length})` },
          { id: 'queue', label: `Retry Queue (${pendingQueue})` },
          { id: 'audit', label: 'Callbacks & Audit' },
        ] as Array<{ id: AdminTab; label: string }>).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${
              tab === item.id
                ? 'bg-[#10141c] text-white dark:bg-white dark:text-[#10141c]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {notice && (
        <p className="text-xs text-blue-700 dark:text-blue-300 bg-blue-500/10 rounded-2xl px-4 py-2.5 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {notice}
        </p>
      )}

      {/* Quick KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <LiquidCard className="p-5">
          <p className="text-xs text-[var(--text-muted)]">Trial duration</p>
          <p className="mt-1 font-display text-2xl font-semibold font-mono-num">
            {config?.trialDurationMinutes ?? 15} min
          </p>
        </LiquidCard>
        <LiquidCard className="p-5">
          <p className="text-xs text-[var(--text-muted)]">Active free trials</p>
          <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{activeTrials}</p>
        </LiquidCard>
        <LiquidCard className="p-5">
          <p className="text-xs text-[var(--text-muted)]">Active paid access</p>
          <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{activePaid}</p>
        </LiquidCard>
        <LiquidCard className="p-5">
          <p className="text-xs text-[var(--text-muted)]">Pending router sync</p>
          <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{pendingQueue}</p>
        </LiquidCard>
      </div>

      {tab === 'overview' && (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <LiquidCard className="lg:col-span-6 p-6">
              <h2 className="font-display text-sm font-semibold mb-4 flex items-center gap-2">
                <Zap className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Free trial, renewal & MAC policies
              </h2>
              {config && (
                <form onSubmit={handleSaveConfig} className="space-y-3.5 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="font-medium text-[var(--text-secondary)]">Business branding name</span>
                      <input
                        type="text"
                        value={config.businessName}
                        onChange={(e) => setConfig({ ...config, businessName: e.target.value })}
                        className="field-input"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-medium text-[var(--text-secondary)]">Trial duration (minutes)</span>
                      <input
                        type="number"
                        min={1}
                        max={180}
                        value={config.trialDurationMinutes}
                        onChange={(e) => setConfig({ ...config, trialDurationMinutes: Number(e.target.value) })}
                        className="field-input font-mono-num"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-medium text-[var(--text-secondary)]">Trial download (Mbps)</span>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        value={config.trialDownloadMbps}
                        onChange={(e) => setConfig({ ...config, trialDownloadMbps: Number(e.target.value) })}
                        className="field-input font-mono-num"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-medium text-[var(--text-secondary)]">Cooldown (hours, 0=once ever)</span>
                      <input
                        type="number"
                        min={0}
                        max={8760}
                        value={config.cooldownHours}
                        onChange={(e) => setConfig({ ...config, cooldownHours: Number(e.target.value) })}
                        className="field-input font-mono-num"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="font-medium text-[var(--text-secondary)]">Renewal policy</span>
                      <select
                        value={config.renewalPolicy}
                        onChange={(e) => setConfig({ ...config, renewalPolicy: e.target.value as 'extend_remaining' | 'replace_reset' })}
                        className="field-input"
                      >
                        <option value="extend_remaining">Extend remaining time</option>
                        <option value="replace_reset">Reset from purchase time</option>
                      </select>
                    </label>
                    <label className="block space-y-1">
                      <span className="font-medium text-[var(--text-secondary)]">MAC randomization policy</span>
                      <select
                        value={config.macRandomizationPolicy}
                        onChange={(e) => setConfig({ ...config, macRandomizationPolicy: e.target.value as 'flag_only' | 'require_phone_if_random' })}
                        className="field-input"
                      >
                        <option value="flag_only">Flag randomized MAC</option>
                        <option value="require_phone_if_random">Require phone if random</option>
                      </select>
                    </label>
                  </div>

                  <label className="flex items-center gap-2 pt-1">
                    <input
                      type="checkbox"
                      checked={config.enabled}
                      onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                    />
                    Enable public free-trial button on captive portal
                  </label>

                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={config.requirePhoneVerification}
                      onChange={(e) => setConfig({ ...config, requirePhoneVerification: e.target.checked })}
                    />
                    Require Kenyan phone verification for all free trials
                  </label>

                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={config.retainValidityOnDisconnect}
                      onChange={(e) => setConfig({ ...config, retainValidityOnDisconnect: e.target.checked })}
                    />
                    Retain paid validity on disconnect & auto-restore on reconnect
                  </label>

                  <div className="flex justify-end pt-2">
                    <LiquidButton type="submit" variant="primary" disabled={saving}>
                      {saving ? 'Saving...' : 'Save hotspot rules'}
                    </LiquidButton>
                  </div>
                </form>
              )}
            </LiquidCard>

            <LiquidCard className="lg:col-span-6 p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    MikroTik hAP lite Hotspot CLI
                  </h2>
                  <LiquidButton variant="glass" size="sm" onClick={() => void copyScript()}>
                    <Copy className="w-3.5 h-3.5" />
                    {copied ? 'Copied' : 'Copy script'}
                  </LiquidButton>
                </div>
                <p className="text-xs text-[var(--text-secondary)] mb-3">
                  Enforce the 15-minute cutoff and M-Pesa walled garden directly inside RouterOS.
                </p>
                <pre className="rounded-2xl p-4 bg-[#0d111a] text-sky-200 text-[11px] font-mono-num overflow-x-auto leading-relaxed whitespace-pre-wrap">
                  {script}
                </pre>
              </div>
              <p className="text-[11px] text-[var(--text-muted)] mt-4">
                Redirect URL format: <span className="font-mono-num">/hotspot?mac=$(mac)&ip=$(ip)</span>
              </p>
            </LiquidCard>
          </div>

          <LiquidCard className="p-0 overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--glass-stroke)] flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold">Live & historical hotspot sessions</h2>
              <LiquidButton variant="ghost" size="sm" onClick={() => void loadOverview()}>
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </LiquidButton>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--glass-stroke)] text-[11px] text-[var(--text-muted)]">
                    <th className="py-3 px-5">Session / MAC</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Package</th>
                    <th className="py-3 px-4">Remaining</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--glass-stroke)]">
                  {sessions.map((s) => (
                    <tr key={s.id} className="hover:bg-blue-500/[0.03]">
                      <td className="py-3 px-5">
                        <p className="font-mono-num font-semibold">{s.macAddress}</p>
                        <p className="text-[11px] text-[var(--text-muted)] font-mono-num">
                          {s.hotspotUsername || s.id} · {s.ipAddress}
                        </p>
                      </td>
                      <td className="py-3 px-4 capitalize font-medium">{s.type}</td>
                      <td className="py-3 px-4">{s.packageName}</td>
                      <td className="py-3 px-4 font-mono-num">
                        {s.status === 'active' || s.status === 'pending_router'
                          ? `${Math.floor(s.remainingSeconds / 60)}m ${s.remainingSeconds % 60}s`
                          : 'Ended'}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={s.status === 'active' ? 'active' : s.status === 'pending_router' ? 'pending' : 'disconnected'} />
                      </td>
                      <td className="py-3 px-5 text-right">
                        {s.status === 'active' || s.status === 'pending_router' ? (
                          <button
                            type="button"
                            onClick={() => void handleTerminate(s.id)}
                            className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                          >
                            <WifiOff className="w-3.5 h-3.5" /> Disconnect
                          </button>
                        ) : (
                          <span className="text-[var(--text-muted)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {sessions.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-[var(--text-muted)]">
                        No hotspot sessions recorded yet. Open <span className="font-mono-num">/hotspot</span> to start a session.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </LiquidCard>
        </>
      )}

      {tab === 'trials' && (
        <LiquidCard className="p-0 overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--glass-stroke)]">
            <h2 className="font-display text-sm font-semibold">Permanent trial history</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--glass-stroke)] text-[11px] text-[var(--text-muted)]">
                  <th className="py-3 px-5">Device MAC / ID</th>
                  <th className="py-3 px-4">Phone</th>
                  <th className="py-3 px-4">Random MAC?</th>
                  <th className="py-3 px-4">Started</th>
                  <th className="py-3 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--glass-stroke)]">
                {trials.map((t) => (
                  <tr key={t.id}>
                    <td className="py-3 px-5 font-mono-num">
                      <p className="font-semibold">{t.deviceMac}</p>
                      <p className="text-[11px] text-[var(--text-muted)]">{t.deviceIdentifier}</p>
                    </td>
                    <td className="py-3 px-4 font-mono-num">{t.verifiedPhone || '—'}</td>
                    <td className="py-3 px-4">{t.macRandomizedFlag ? 'Flagged' : 'Standard'}</td>
                    <td className="py-3 px-4 text-[var(--text-muted)]">{new Date(t.trialStartedAt).toLocaleString()}</td>
                    <td className="py-3 px-4 capitalize">{t.trialStatus}</td>
                  </tr>
                ))}
                {trials.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-[var(--text-muted)]">
                      No trial records yet. Every claimed trial is permanently logged here.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </LiquidCard>
      )}

      {tab === 'queue' && (
        <LiquidCard className="p-0 overflow-hidden">
          <div className="px-5 py-4 border-b border-[var(--glass-stroke)] flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-semibold">Offline router activation queue</h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                Paid activations queued while RouterOS is offline are never lost and can be retried automatically.
              </p>
            </div>
            <LiquidButton variant="primary" size="sm" disabled={retrying} onClick={() => void handleRetryQueue()}>
              <RefreshCw className="w-3.5 h-3.5" />
              {retrying ? 'Retrying...' : 'Retry pending'}
            </LiquidButton>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--glass-stroke)] text-[11px] text-[var(--text-muted)]">
                  <th className="py-3 px-5">Queue ID / MAC</th>
                  <th className="py-3 px-4">Operation</th>
                  <th className="py-3 px-4">Attempts</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--glass-stroke)]">
                {queue.map((q) => (
                  <tr key={q.id}>
                    <td className="py-3 px-5 font-mono-num">
                      <p className="font-semibold">{q.id}</p>
                      <p className="text-[11px] text-[var(--text-muted)]">{q.deviceMac} {q.hotspotUsername ? `· ${q.hotspotUsername}` : ''}</p>
                    </td>
                    <td className="py-3 px-4">{q.operation}</td>
                    <td className="py-3 px-4 font-mono-num">{q.attempts} / {q.maxAttempts}</td>
                    <td className="py-3 px-4">
                      <p className="capitalize font-medium">{q.status}</p>
                      {q.lastError && <p className="text-[10px] text-[var(--text-muted)] max-w-xs truncate">{q.lastError}</p>}
                    </td>
                    <td className="py-3 px-5 text-right">
                      {q.status !== 'succeeded' ? (
                        <button
                          type="button"
                          onClick={() => void handleRetryQueue(q.id)}
                          className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          Retry now
                        </button>
                      ) : (
                        <span className="text-[var(--text-muted)]">Done</span>
                      )}
                    </td>
                  </tr>
                ))}
                {queue.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-[var(--text-muted)]">
                      Queue is empty. Pending router activations appear here when MikroTik is temporarily unreachable.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </LiquidCard>
      )}

      {tab === 'audit' && billing && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <LiquidCard className="p-5 space-y-3">
            <h2 className="font-display text-sm font-semibold">Payment callbacks & idempotency</h2>
            <div className="space-y-2 max-h-80 overflow-y-auto text-xs">
              {billing.paymentCallbacks.length === 0 ? (
                <p className="text-[var(--text-muted)]">No M-Pesa callbacks logged yet.</p>
              ) : (
                billing.paymentCallbacks.map((cb) => (
                  <div key={cb.id} className="rounded-xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                    <div className="flex justify-between font-mono-num">
                      <span className="font-semibold">{cb.mpesaReceiptNumber || cb.checkoutRequestId}</span>
                      <span className={cb.isDuplicate ? 'text-amber-600' : 'text-emerald-600'}>
                        {cb.isDuplicate ? 'DUPLICATE IGNORED' : `CODE ${cb.resultCode}`}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                      {cb.resultDesc} · Signature: {cb.signatureValid ? 'verified' : 'invalid'}
                    </p>
                  </div>
                ))
              )}
            </div>
          </LiquidCard>

          <LiquidCard className="p-5 space-y-3">
            <h2 className="font-display text-sm font-semibold">Audit logs & network events</h2>
            <div className="space-y-2 max-h-80 overflow-y-auto text-xs">
              {billing.auditLogs.slice(0, 15).map((log) => (
                <div key={log.id} className="rounded-xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                  <div className="flex justify-between">
                    <span className="font-mono-num font-semibold">{log.action}</span>
                    <span className="text-[10px] text-[var(--text-muted)]">{new Date(log.createdAt).toLocaleTimeString()}</span>
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">{log.actorEmail} · {log.targetType}</p>
                </div>
              ))}
              {billing.networkEvents.slice(0, 10).map((ev) => (
                <div key={ev.id} className="rounded-xl p-3 bg-blue-500/[0.05]">
                  <div className="flex justify-between">
                    <span className="font-mono-num font-medium">{ev.eventType}</span>
                    <span className="text-[10px] uppercase text-[var(--text-muted)]">{ev.severity}</span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)]">{ev.summary}</p>
                </div>
              ))}
            </div>
          </LiquidCard>
        </div>
      )}
    </div>
  );
}
