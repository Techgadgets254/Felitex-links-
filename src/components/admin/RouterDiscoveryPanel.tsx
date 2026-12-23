import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  History,
  KeyRound,
  Lock,
  RotateCcw,
  ScanSearch,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest } from '../../lib/apiClient.ts';
import { LiquidButton, LiquidCard, StatusText } from '../LiquidPrimitives.tsx';

interface DiscoverySnapshot {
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
  downstreamVisibility: {
    natRouters: number;
    bridgeAps: number;
    switches: number;
    directClients: number;
    note: string;
    devices: Array<{
      id: string;
      name: string;
      macAddress: string;
      ipAddress: string;
      interfaceName: string;
      deviceMode: 'nat_router' | 'bridge_ap' | 'switch' | 'direct_client';
      clientsDirectlyVisible: boolean;
      notes: string;
    }>;
  };
  restrictedApiSetupScript: string;
  wireguardPeerScript: string;
  warnings: string[];
}

interface RouterPlan {
  id: string;
  title: string;
  status: 'proposed' | 'approved' | 'applied' | 'rolled_back' | 'rejected';
  commands: string[];
  diffSummary: string;
  backupId?: string;
  proposedBy: string;
  approvedBy?: string;
  createdAt: string;
}

interface RouterBackup {
  id: string;
  label: string;
  snapshotSummary: string;
  createdBy: string;
  createdAt: string;
}

export function RouterDiscoveryPanel({ onDiscoveryComplete }: { onDiscoveryComplete?: () => Promise<void> }) {
  const [discovery, setDiscovery] = useState<DiscoverySnapshot | null>(null);
  const [liveResult, setLiveResult] = useState<unknown>(null);
  const [plans, setPlans] = useState<RouterPlan[]>([]);
  const [backups, setBackups] = useState<RouterBackup[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [testPackages, setTestPackages] = useState<Array<{ id: string; name: string; available: boolean }>>([]);
  const [testPackageId, setTestPackageId] = useState('');
  const [testUsername, setTestUsername] = useState('fx-test-1234');
  const [testPassword, setTestPassword] = useState('');
  const [provisioning, setProvisioning] = useState(false);

  const loadPlans = async () => {
    const res = await apiRequest<{ plans: RouterPlan[]; backups: RouterBackup[] }>('/api/mikrotik/plans');
    setPlans(res.plans);
    setBackups(res.backups);
  };

  const runDiscovery = async () => {
    setLoading(true);
    setNotice('');
    setDiscovery(null);
    setLiveResult(null);
    try {
      const queued = await apiRequest<{ job: { id: string; status: string } }>('/api/mikrotik/agents/jobs', {
        method: 'POST',
        body: JSON.stringify({
          routerId: 'ed431a3a-de13-58d6-8b57-ce345edbd0fc',
          tenantId: 'c4c679b1-8205-531b-912a-e8918e0692e4',
          jobType: 'readonly_discovery',
        }),
      });
      setNotice('Read-only discovery queued. Waiting for the Ubuntu connector…');
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 2500));
        const status = await apiRequest<{ job: { status: string; result?: unknown; last_error?: string } }>(
          `/api/mikrotik/agents/jobs/${encodeURIComponent(queued.job.id)}`
        );
        if (status.job.status === 'succeeded' && status.job.result) {
          setLiveResult(status.job.result);
          setNotice('Live RouterOS discovery completed through the Ubuntu connector. Read-only; no router settings were changed.');
          if (onDiscoveryComplete) await onDiscoveryComplete().catch(() => undefined);
          await loadPlans();
          return;
        }
        if (status.job.status === 'failed') throw new Error(status.job.last_error || 'The connector could not complete RouterOS discovery.');
      }
      throw new Error('The connector has not completed discovery yet. Check that fleitexlink-agent is active on Ubuntu, then retry once.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Discovery failed.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPlans().catch(() => undefined);
    void apiRequest<{ packages: Array<{ id: string; name: string; available: boolean }> }>(
      '/api/admin/hotspot/overview'
    ).then((res) => {
      const available = (res.packages || []).filter((p) => p.available && p.id);
      setTestPackages(available);
      if (available[0]) setTestPackageId(available[0].id);
    }).catch(() => undefined);
  }, []);

  const provisionTestUser = async () => {
    if (!/^fx-test-[a-z0-9]{4,10}$/.test(testUsername)) {
      setNotice('Use a test username in the format fx-test-1234.');
      return;
    }
    if (!/^[A-Za-z0-9!@#$%^&*()_+=.-]{10,64}$/.test(testPassword)) {
      setNotice('Use a 10–64 character password with letters, numbers or the allowed symbols.');
      return;
    }
    if (!testPackageId) {
      setNotice('Choose one configured hotspot package first.');
      return;
    }
    setProvisioning(true);
    setNotice('Queueing the test account for the local MikroTik connector…');
    try {
      const queued = await apiRequest<{ job: { id: string } }>('/api/mikrotik/agents/jobs/provision-test-user', {
        method: 'POST',
        body: JSON.stringify({
          routerId: 'ed431a3a-de13-58d6-8b57-ce345edbd0fc',
          tenantId: 'c4c679b1-8205-531b-912a-e8918e0692e4',
          packageId: testPackageId,
          username: testUsername,
          password: testPassword,
        }),
      });
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 2000));
        const status = await apiRequest<{ job: { status: string; result?: { username?: string; profileName?: string }; last_error?: string } }>(
          `/api/mikrotik/agents/jobs/${encodeURIComponent(queued.job.id)}`
        );
        if (status.job.status === 'succeeded') {
          setNotice(`RouterOS verified test account ${status.job.result?.username || testUsername} on ${status.job.result?.profileName || 'the selected package profile'}. Existing accounts were not changed.`);
          setTestPassword('');
          return;
        }
        if (status.job.status === 'failed') {
          throw new Error(status.job.last_error || 'RouterOS rejected test-user provisioning.');
        }
      }
      setNotice('Provisioning is still queued. Check the connector status before retrying; do not submit the same username again.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Test-user provisioning failed.');
    } finally {
      setProvisioning(false);
    }
  };

  const proposePlan = async () => {
    setBusyPlan('propose');
    setNotice('');
    try {
      await apiRequest('/api/mikrotik/plans/propose', { method: 'POST', body: JSON.stringify({}) });
      await loadPlans();
      setNotice('Proposed configuration plan created. Review and approve before applying.');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Could not create plan.');
    } finally {
      setBusyPlan(null);
    }
  };

  const actOnPlan = async (planId: string, action: 'approve' | 'apply' | 'rollback') => {
    setBusyPlan(`${planId}-${action}`);
    setNotice('');
    try {
      await apiRequest(`/api/mikrotik/plans/${encodeURIComponent(planId)}/${action}`, { method: 'POST' });
      await loadPlans();
      setNotice(
        action === 'approve'
          ? 'Plan approved. You can now apply it with automatic pre-change backup.'
          : action === 'apply'
            ? 'Plan applied/staged with pre-change backup saved for rollback.'
            : 'Plan rolled back to pre-change backup reference.'
      );
    } catch (err) {
      setNotice(err instanceof Error ? err.message : `Failed to ${action} plan.`);
    } finally {
      setBusyPlan(null);
    }
  };

  const copyText = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1600);
  };

  return (
    <div className="space-y-5">
      <LiquidCard className="p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="font-display text-sm font-semibold flex items-center gap-2">
              <ScanSearch className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              Read-only router discovery & staged deployment
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Inspects RouterOS safely without modifying existing settings. Configuration changes require admin approval and create a rollback backup.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <LiquidButton variant="glass" size="sm" onClick={() => void runDiscovery()} disabled={loading}>
              <ScanSearch className="w-3.5 h-3.5" />
              {loading ? 'Inspecting...' : 'Run discovery'}
            </LiquidButton>
            <LiquidButton variant="primary" size="sm" onClick={() => void proposePlan()} disabled={busyPlan === 'propose'}>
              <ShieldCheck className="w-3.5 h-3.5" />
              Propose config plan
            </LiquidButton>
          </div>
        </div>

        {notice && (
          <p className="text-xs text-blue-700 dark:text-blue-300 bg-blue-500/10 rounded-2xl px-4 py-2.5 mb-4 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            {notice}
          </p>
        )}

        <div className="rounded-2xl border border-[var(--glass-stroke)] p-4 space-y-3">
          <div>
            <p className="text-xs font-semibold flex items-center gap-2">
              <KeyRound className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              Provision one hotspot test account
            </p>
            <p className="text-[11px] text-[var(--text-muted)] mt-1">
              Admin-only test operation. Adds one new MikroTik hotspot user using the selected package profile; it does not charge a customer or activate paid checkout.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select
              value={testPackageId}
              onChange={(e) => setTestPackageId(e.target.value)}
              disabled={provisioning || testPackages.length === 0}
              className="min-w-0 rounded-xl border border-[var(--glass-stroke)] bg-transparent px-3 py-2 text-xs"
            >
              {testPackages.length === 0 ? <option value="">No configured packages</option> : null}
              {testPackages.map((pkg) => <option key={pkg.id} value={pkg.id}>{pkg.name}</option>)}
            </select>
            <input
              value={testUsername}
              onChange={(e) => setTestUsername(e.target.value.toLowerCase())}
              disabled={provisioning}
              placeholder="fx-test-1234"
              className="min-w-0 rounded-xl border border-[var(--glass-stroke)] bg-transparent px-3 py-2 text-xs"
              autoComplete="off"
            />
            <input
              value={testPassword}
              onChange={(e) => setTestPassword(e.target.value)}
              disabled={provisioning}
              type="password"
              placeholder="Test password (10+ chars)"
              className="min-w-0 rounded-xl border border-[var(--glass-stroke)] bg-transparent px-3 py-2 text-xs"
              autoComplete="new-password"
            />
          </div>
          <LiquidButton
            variant="primary"
            size="sm"
            onClick={() => void provisionTestUser()}
            disabled={provisioning || !testPackageId || !testPassword}
          >
            <KeyRound className="w-3.5 h-3.5" />
            {provisioning ? 'Provisioning…' : 'Create test hotspot user'}
          </LiquidButton>
        </div>

        {liveResult && (
          <div className="rounded-2xl border border-emerald-500/30 p-4 space-y-2">
            <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">Actual RouterOS response · read-only</p>
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-[#0d111a] p-3 text-[10px] text-emerald-200">{JSON.stringify(liveResult, null, 2)}</pre>
          </div>
        )}

        {discovery && (
          <div className="space-y-4">
            {discovery.warnings.length > 0 && (
              <div className="rounded-2xl bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200 space-y-1">
                {discovery.warnings.map((w, i) => (
                  <p key={i} className="flex items-start gap-2">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{w}</span>
                  </p>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                <span className="text-[var(--text-muted)] block text-[11px]">RouterOS</span>
                <p className="font-mono-num font-semibold mt-0.5">{discovery.routerOsVersion}</p>
              </div>
              <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                <span className="text-[var(--text-muted)] block text-[11px]">Free memory</span>
                <p className="font-mono-num font-semibold mt-0.5">
                  {discovery.memory.freeMb} MB / {discovery.memory.totalMb} MB
                </p>
              </div>
              <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                <span className="text-[var(--text-muted)] block text-[11px]">Hotspot / DHCP</span>
                <p className="font-mono-num font-semibold mt-0.5">
                  {discovery.hotspotConfig.serverName} · {discovery.dhcpServers[0]?.activeLeases ?? 0} leases
                </p>
              </div>
              <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                <span className="text-[var(--text-muted)] block text-[11px]">NAT vs Bridge AP</span>
                <p className="font-mono-num font-semibold mt-0.5">
                  {discovery.downstreamVisibility.natRouters} NAT · {discovery.downstreamVisibility.bridgeAps} Bridge
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
              <div className="rounded-2xl border border-[var(--glass-stroke)] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[var(--glass-stroke)] font-semibold">
                  Interfaces, bridges & NAT rules
                </div>
                <div className="p-3 space-y-2 max-h-56 overflow-y-auto">
                  {discovery.interfaces.map((iface) => (
                    <div key={iface.name} className="flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-black/[0.025] dark:bg-white/[0.03]">
                      <div>
                        <span className="font-mono-num font-medium">{iface.name}</span>
                        <span className="text-[var(--text-muted)] ml-2 text-[11px]">{iface.comment}</span>
                      </div>
                      <StatusText status={iface.running ? 'up' : 'down'} />
                    </div>
                  ))}
                  {discovery.firewallNat.map((nat, i) => (
                    <div key={i} className="px-2.5 py-1.5 rounded-xl bg-blue-500/[0.05] text-[11px] font-mono-num">
                      NAT {nat.chain} → {nat.action} {nat.outInterface ? `(${nat.outInterface})` : ''} · {nat.comment}
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--glass-stroke)] overflow-hidden">
                <div className="px-4 py-2.5 border-b border-[var(--glass-stroke)] font-semibold">
                  Downstream device visibility (NAT vs Bridge AP)
                </div>
                <div className="p-3 space-y-2 max-h-56 overflow-y-auto">
                  <p className="text-[11px] text-[var(--text-muted)] px-1">{discovery.downstreamVisibility.note}</p>
                  {discovery.downstreamVisibility.devices.map((dev) => (
                    <div key={dev.id} className="px-2.5 py-2 rounded-xl bg-black/[0.025] dark:bg-white/[0.03]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{dev.name}</span>
                        <span className="text-[10px] font-mono-num uppercase text-blue-600 dark:text-blue-400">
                          {dev.deviceMode.replace('_', ' ')}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        {dev.macAddress} · {dev.ipAddress} · {dev.clientsDirectlyVisible ? 'Clients visible' : 'Clients hidden behind NAT'}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                    Restricted RouterOS API user group
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText('api', discovery.restrictedApiSetupScript)}
                    className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    <Copy className="w-3 h-3" /> {copiedKey === 'api' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="rounded-2xl p-3 bg-[#0d111a] text-sky-200 text-[10px] font-mono-num overflow-x-auto whitespace-pre-wrap">
                  {discovery.restrictedApiSetupScript}
                </pre>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    WireGuard VPN-only management tunnel
                  </span>
                  <button
                    type="button"
                    onClick={() => void copyText('wg', discovery.wireguardPeerScript)}
                    className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    <Copy className="w-3 h-3" /> {copiedKey === 'wg' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="rounded-2xl p-3 bg-[#0d111a] text-emerald-200 text-[10px] font-mono-num overflow-x-auto whitespace-pre-wrap">
                  {discovery.wireguardPeerScript}
                </pre>
              </div>
            </div>
          </div>
        )}
      </LiquidCard>

      {/* Staged Config Plans & Rollback Backups */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <LiquidCard className="lg:col-span-7 p-6">
          <h3 className="font-display text-sm font-semibold mb-3">Staged configuration plans (approval required)</h3>
          <div className="space-y-3 text-xs">
            {plans.length === 0 ? (
              <p className="text-[var(--text-muted)] py-3">
                No configuration plans staged yet. Click “Propose config plan” to generate a reviewable RouterOS change set.
              </p>
            ) : (
              plans.map((p) => (
                <div key={p.id} className="rounded-2xl p-4 border border-[var(--glass-stroke)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold">{p.title}</p>
                      <p className="text-[11px] font-mono-num text-[var(--text-muted)]">{p.id} · {p.status}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {p.status === 'proposed' && (
                        <LiquidButton
                          variant="primary"
                          size="sm"
                          disabled={busyPlan === `${p.id}-approve`}
                          onClick={() => void actOnPlan(p.id, 'approve')}
                        >
                          Approve
                        </LiquidButton>
                      )}
                      {p.status === 'approved' && (
                        <LiquidButton
                          variant="primary"
                          size="sm"
                          disabled={busyPlan === `${p.id}-apply`}
                          onClick={() => void actOnPlan(p.id, 'apply')}
                        >
                          Apply with backup
                        </LiquidButton>
                      )}
                      {p.status === 'applied' && (
                        <LiquidButton
                          variant="glass"
                          size="sm"
                          disabled={busyPlan === `${p.id}-rollback`}
                          onClick={() => void actOnPlan(p.id, 'rollback')}
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> Rollback
                        </LiquidButton>
                      )}
                    </div>
                  </div>
                  <p className="text-[var(--text-secondary)]">{p.diffSummary}</p>
                </div>
              ))
            )}
          </div>
        </LiquidCard>

        <LiquidCard className="lg:col-span-5 p-6">
          <h3 className="font-display text-sm font-semibold mb-3 flex items-center gap-2">
            <History className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            Router backups
          </h3>
          <div className="space-y-2 text-xs">
            {backups.length === 0 ? (
              <p className="text-[var(--text-muted)] py-3">
                Backups are created automatically whenever an approved configuration plan is applied.
              </p>
            ) : (
              backups.map((b) => (
                <div key={b.id} className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                  <p className="font-medium">{b.label}</p>
                  <p className="text-[11px] font-mono-num text-[var(--text-muted)] mt-0.5">{b.id} · {b.snapshotSummary}</p>
                </div>
              ))
            )}
          </div>
        </LiquidCard>
      </div>
    </div>
  );
}
