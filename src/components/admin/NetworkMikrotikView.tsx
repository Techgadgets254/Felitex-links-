import React, { useMemo, useState } from 'react';
import {
  Activity,
  Cpu,
  Download,
  Globe,
  HardDrive,
  Network,
  RefreshCw,
  Router,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AnimatedNumber, ElasticResourceGauge, LiquidButton, LiquidCard, StatusText } from '../LiquidPrimitives.tsx';
import { formatBytes, formatRelativeTime } from '../../lib/validation.ts';
import type { Customer, MikrotikStatusPayload, RouterConfig } from '../../types/isp.ts';
import { RouterDiscoveryPanel } from './RouterDiscoveryPanel.tsx';

interface NetworkMikrotikProps {
  mode: 'network' | 'mikrotik' | 'bandwidth';
  mikrotik: MikrotikStatusPayload | null;
  routerConfig: RouterConfig | null;
  customers: Customer[];
  darkMode: boolean;
  onRefreshStatus: () => Promise<void>;
  onSaveRouter: (payload: {
    name: string; host: string; apiPort: number; protocol: 'api' | 'api-ssl' | 'rest'; username: string; location: string;
  }) => Promise<void>;
  onTestConnection: (payload: {
    name: string;
    host: string;
    apiPort: number;
    protocol: 'api' | 'api-ssl' | 'rest';
    username: string;
    password: string;
    location: string;
  }) => Promise<{ connected: boolean; latencyMs: number | null; message: string }>;
  onExportCsv: (interfaceName: string) => Promise<void>;
  onRegisterConnector: (payload: { routerId: string; tenantId: string; name: string }) => Promise<{ token: string }>;
}

export function NetworkMikrotikView({
  mode,
  mikrotik,
  routerConfig,
  customers,
  darkMode,
  onRefreshStatus,
  onTestConnection,
  onSaveRouter,
  onExportCsv,
  onRegisterConnector,
}: NetworkMikrotikProps) {
  const [form, setForm] = useState({
    name: routerConfig?.name || 'hAP lite Core',
    host: routerConfig?.host || '192.168.0.10',
    apiPort: routerConfig?.apiPort || 8728,
    protocol: (routerConfig?.protocol || 'api') as 'api' | 'api-ssl' | 'rest',
    username: routerConfig?.username || 'fleitex-test',
    password: '',
    location: routerConfig?.location || 'Main Distribution Rack',
  });
  const [testing, setTesting] = useState(false);
  const [savingRouter, setSavingRouter] = useState(false);
  const [saveRouterMessage, setSaveRouterMessage] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ connected: boolean; latencyMs: number | null; message: string } | null>(
    null
  );
  const [selectedIface, setSelectedIface] = useState<string>('ether2-Switch1');
  const [range, setRange] = useState<'daily' | 'weekly' | 'monthly'>('weekly');
  const [exporting, setExporting] = useState(false);
  const [registeringConnector, setRegisteringConnector] = useState(false);
  const [connectorToken, setConnectorToken] = useState<string | null>(null);
  const [connectorError, setConnectorError] = useState<string | null>(null);

  const lanInterfaces = useMemo(
    () => (mikrotik?.interfaces || []).filter((i) => i.role !== 'wan'),
    [mikrotik]
  );

  const chartSeriesFor = (ifaceName: string) => {
    const source = mikrotik?.history[range] || [];
    return source
      .filter((p) => p.interfaceName === ifaceName)
      .map((p) => ({ label: p.label, download: p.downloadMbps, upload: p.uploadMbps }));
  };

  const handleTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setTesting(true);
    setTestResult(null);
    try {
      const res = await onTestConnection(form);
      setTestResult(res);
      setForm((prev) => ({ ...prev, password: '' }));
    } catch (err) {
      setTestResult({
        connected: false,
        latencyMs: null,
        message: err instanceof Error ? err.message : 'Unable to test router connection.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSaveRouter = async () => {
    setSavingRouter(true);
    setSaveRouterMessage(null);
    try {
      await onSaveRouter({
        name: form.name,
        host: form.host,
        apiPort: form.apiPort,
        protocol: form.protocol,
        username: form.username,
        location: form.location,
      });
      setSaveRouterMessage('Router configuration saved. You can now register the Ubuntu connector.');
    } catch (error) {
      setSaveRouterMessage(error instanceof Error ? error.message : 'Unable to save router configuration.');
    } finally {
      setSavingRouter(false);
    }
  };

  const handleRegisterConnector = async () => {
    if (!routerConfig?.id || !routerConfig.ownerId) return;
    setRegisteringConnector(true);
    setConnectorError(null);
    setConnectorToken(null);
    try {
      const result = await onRegisterConnector({ routerId: routerConfig.id, tenantId: routerConfig.ownerId, name: `${routerConfig.name} Ubuntu Connector` });
      setConnectorToken(result.token);
    } catch (error) {
      setConnectorError(error instanceof Error ? error.message : 'Unable to register the Ubuntu connector.');
    } finally {
      setRegisteringConnector(false);
    }
  };

  const handleExport = async (iface: string) => {
    setExporting(true);
    try {
      await onExportCsv(iface);
    } finally {
      setExporting(false);
    }
  };

  const axisColor = darkMode ? '#94a3b8' : '#64748b';
  const gridColor = darkMode ? 'rgba(255,255,255,0.09)' : 'rgba(15,23,42,0.07)';
  const tooltipStyle = {
    background: darkMode ? 'rgba(15, 23, 42, 0.94)' : 'rgba(255, 255, 255, 0.95)',
    borderRadius: '14px',
    border: darkMode ? '1px solid rgba(255,255,255,0.14)' : '1px solid rgba(15,23,42,0.08)',
    color: darkMode ? '#f1f5f9' : '#0f172a',
    fontSize: '12px',
  };

  const switchACount = customers.filter((c) => (c.switchPort || '').includes('Switch A')).length;
  const switchBCount = customers.filter((c) => (c.switchPort || '').includes('Switch B')).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">
            {mode === 'mikrotik'
              ? 'MikroTik hAP lite router'
              : mode === 'bandwidth'
                ? 'Bandwidth monitoring'
                : 'Network topology'}
          </h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            JTL Fiber → MikroTik hAP lite → Switch A & Switch B → Customer routers.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <LiquidButton variant="glass" size="sm" onClick={() => void onRefreshStatus()}>
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </LiquidButton>
          <LiquidButton variant="primary" size="sm" onClick={() => void handleExport(selectedIface)} disabled={exporting}>
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'Exporting...' : 'Export CSV logs'}
          </LiquidButton>
        </div>
      </div>

      {/* Physical Topology Diagram (JTL -> MikroTik hAP lite -> Two Switches -> Customers) */}
      {(mode === 'network' || mode === 'mikrotik') && (
        <LiquidCard className="p-6">
          <div className="flex items-center justify-between mb-5 flex-wrap gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold">Distribution architecture</h2>
              <p className="text-xs text-[var(--text-muted)]">
                Live path from JTL upstream fiber through core router to estate switches
              </p>
            </div>
            <span className="text-xs text-[var(--text-secondary)] inline-flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              Credentials isolated server-side
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-11 gap-4 items-center">
            <TopologyNode
              className="lg:col-span-2"
              icon={<Globe className="w-5 h-5 text-sky-500" />}
              title="JTL Fiber WAN"
              subtitle="ether1-JTL · Upstream"
              meta={`${mikrotik?.router.wanIp || '197.248.x.x'}`}
              status={mikrotik?.router.wanStatus || 'up'}
            />

            <ConnectorArrow />

            <TopologyNode
              className="lg:col-span-3"
              icon={<Router className="w-5 h-5 text-blue-600 dark:text-blue-400" />}
              title={mikrotik?.router.name || 'MikroTik hAP lite'}
              subtitle={mikrotik?.router.model || 'RB941-2nD · RouterOS 7'}
              meta={`CPU ${mikrotik?.router.cpuPercent ?? 34}% · RAM ${mikrotik?.router.memoryPercent ?? 52}%`}
              status={testResult?.connected ? 'online' : routerConfig?.status || 'unverified'}
              highlight
            />

            <ConnectorArrow />

            <div className="lg:col-span-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <TopologyNode
                icon={<Network className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />}
                title="Switch A (North)"
                subtitle="ether2-Switch1"
                meta={`${switchACount} assigned · ${mikrotik?.interfaces.find((i) => i.name === 'ether2-Switch1')?.txMbps ?? 52} Mbps`}
                status="up"
              />
              <TopologyNode
                icon={<Network className="w-4 h-4 text-indigo-500 dark:text-indigo-400" />}
                title="Switch B (South)"
                subtitle="ether3-Switch2"
                meta={`${switchBCount} assigned · ${mikrotik?.interfaces.find((i) => i.name === 'ether3-Switch2')?.txMbps ?? 36} Mbps`}
                status="up"
              />
            </div>
          </div>
        </LiquidCard>
      )}

      {/* MikroTik Configuration Form + Live Router Resource Card */}
      {mode === 'mikrotik' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          <LiquidCard className="lg:col-span-6 p-6">
            <h2 className="font-display text-sm font-semibold mb-1">RouterOS API connection</h2>
            <p className="text-xs text-[var(--text-muted)] mb-4">
              Password is sent over POST to your backend server only and is never stored in Firestore or browser storage.
            </p>
            <form onSubmit={handleTest} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">Router name</span>
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="field-input"
                    required
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">Router IP address</span>
                  <input
                    type="text"
                    value={form.host}
                    onChange={(e) => setForm({ ...form, host: e.target.value })}
                    className="field-input font-mono-num"
                    placeholder="192.168.88.1"
                    required
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">API port</span>
                  <input
                    type="number"
                    value={form.apiPort}
                    onChange={(e) => setForm({ ...form, apiPort: Number(e.target.value) })}
                    className="field-input font-mono-num"
                    required
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">Protocol</span>
                  <select
                    value={form.protocol}
                    onChange={(e) => setForm({ ...form, protocol: e.target.value as 'api' | 'api-ssl' | 'rest' })}
                    className="field-input"
                  >
                    <option value="api">RouterOS API (8728)</option>
                    <option value="api-ssl">RouterOS API-SSL (8729)</option>
                    <option value="rest">RouterOS v7 REST (80/443)</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">Username</span>
                  <input
                    type="text"
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value })}
                    className="field-input"
                    required
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">Password</span>
                  <input
                    type="password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    className="field-input"
                    placeholder="Server-only secret"
                  />
                </label>
                <label className="block space-y-1 sm:col-span-2">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">Router location</span>
                  <input
                    type="text"
                    value={form.location}
                    onChange={(e) => setForm({ ...form, location: e.target.value })}
                    className="field-input"
                    required
                  />
                </label>
              </div>

              {testResult && (
                <div
                  className={`rounded-2xl px-3.5 py-2.5 text-xs ${
                    testResult.connected
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  <p className="font-medium">
                    {testResult.connected
                      ? `Connected (${testResult.latencyMs} ms)`
                      : 'Standby preview — router not directly reachable'}
                  </p>
                  <p className="mt-0.5 opacity-90">{testResult.message}</p>
                </div>
              )}

              {saveRouterMessage && <p className="text-xs text-emerald-700 dark:text-emerald-300">{saveRouterMessage}</p>}
              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <LiquidButton type="button" variant="glass" disabled={savingRouter || !form.name.trim() || !form.host.trim()} onClick={() => void handleSaveRouter()}>
                  <ShieldCheck className="w-4 h-4" />
                  {savingRouter ? 'Saving router…' : 'Save Router'}
                </LiquidButton>
                <LiquidButton type="submit" variant="primary" disabled={testing}>
                  <Activity className="w-4 h-4" />
                  {testing ? 'Probing router...' : 'Test Connection'}
                </LiquidButton>
              </div>
            </form>
            <div className="mt-5 border-t border-[var(--border)] pt-4 space-y-3">
              <div>
                <h3 className="text-sm font-semibold">Ubuntu local connector</h3>
                <p className="text-xs text-[var(--text-muted)] mt-1">Connect this router through your Ubuntu computer. The connector uses outbound HTTPS and starts with read-only RouterOS access.</p>
              </div>
              {!routerConfig && (
                <p className="rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-300 p-3 text-xs">
                  First enter the router details above and select <strong>Test Connection</strong>. FleitexLink will save the router configuration. This registration button will then become available.
                </p>
              )}
              <LiquidButton type="button" variant="primary" disabled={!routerConfig || registeringConnector} onClick={handleRegisterConnector}>
                <Activity className="w-4 h-4" />
                {registeringConnector ? 'Registering connector…' : 'Register Ubuntu Connector'}
              </LiquidButton>
              {connectorError && <p className="text-xs text-rose-600">{connectorError}</p>}
              {connectorToken && (
                <div className="rounded-xl bg-black/[0.04] dark:bg-white/[0.05] p-3 space-y-2">
                  <p className="text-xs font-semibold">One-time connector token — copy it now</p>
                  <textarea readOnly value={connectorToken} rows={3} className="field-input w-full font-mono-num text-xs" onFocus={(e) => e.currentTarget.select()} />
                  <button type="button" className="text-xs font-semibold underline" onClick={() => void navigator.clipboard?.writeText(connectorToken)}>Copy token</button>
                  <p className="text-xs text-[var(--text-muted)]">On Ubuntu run <code>sudo nano /etc/fleitexlink/agent.env</code>, paste the token into <code>FLEITEX_AGENT_TOKEN</code>, and enter the existing MikroTik read-only account password in <code>MIKROTIK_PASSWORD</code>. Start the service only after replacing both placeholders.</p>
                  <p className="text-xs text-amber-700 dark:text-amber-300">This token is shown once. If you lose it, register a new connector token.</p>
                </div>
              )}
            </div>
          </LiquidCard>

          <LiquidCard className="lg:col-span-6 p-6 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-display text-sm font-semibold">Hardware telemetry & queue log</h2>
                <StatusText status={testResult?.connected ? 'online' : routerConfig?.status || 'unverified'} />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs mb-5 items-center">
                <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04] flex justify-center">
                  <ElasticResourceGauge label="CPU" value={mikrotik?.router.cpuPercent ?? 34} size="md" />
                </div>
                <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04] flex justify-center">
                  <ElasticResourceGauge
                    label="Memory"
                    value={mikrotik?.router.memoryPercent ?? 52}
                    sublabel={`${mikrotik?.router.memoryUsedMb ?? 16.6} MB`}
                    size="md"
                  />
                </div>
                <div className="rounded-2xl p-4 bg-black/[0.03] dark:bg-white/[0.04] text-center">
                  <span className="text-[var(--text-muted)] block text-[11px]">Board temp</span>
                  <p className="mt-1.5 font-display text-2xl font-semibold font-mono-num">
                    <AnimatedNumber value={mikrotik?.router.temperatureC ?? 41} suffix="°C" elastic />
                  </p>
                </div>
                <div className="rounded-2xl p-4 bg-black/[0.03] dark:bg-white/[0.04] text-center">
                  <span className="text-[var(--text-muted)] block text-[11px]">Uptime</span>
                  <p className="mt-1.5 font-mono-num text-sm font-semibold">{mikrotik?.router.uptime ?? '18d 06h'}</p>
                </div>
              </div>

              <h3 className="text-xs font-semibold text-[var(--text-secondary)] mb-2">Recent simple queue updates</h3>
              <div className="space-y-2 max-h-[210px] overflow-y-auto">
                {(mikrotik?.queueLog || []).length > 0 ? (
                  mikrotik!.queueLog.map((q) => (
                    <div
                      key={`${q.id}-${q.appliedAt}`}
                      className="flex items-center justify-between gap-2 text-xs px-3 py-2 rounded-xl bg-black/[0.03] dark:bg-white/[0.04]"
                    >
                      <div className="min-w-0">
                        <p className="font-medium truncate">{q.customerName}</p>
                        <p className="text-[11px] font-mono-num text-[var(--text-muted)]">
                          {q.targetIp} · max-limit {q.rateLimit}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <StatusText status={q.state === 'active' ? 'active' : 'disconnected'} />
                        <p className="text-[10px] text-[var(--text-muted)]">{formatRelativeTime(q.appliedAt)}</p>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-[var(--text-muted)] py-4">
                    Change a customer package or toggle connection status to generate MikroTik queue sync records.
                  </p>
                )}
              </div>
            </div>
          </LiquidCard>
        </div>
      )}

      {(mode === 'mikrotik' || mode === 'network') && <RouterDiscoveryPanel />}

      {/* WAN & LAN Interface Table */}
      <LiquidCard className="p-0 overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--glass-stroke)] flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold">WAN & LAN interfaces</h2>
          <span className="text-xs text-[var(--text-muted)]">Click an interface to filter CSV export</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[var(--glass-stroke)] text-[11px] font-medium text-[var(--text-muted)]">
                <th className="py-3 px-5">Interface</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">RX (Mbps)</th>
                <th className="py-3 px-4 text-right">TX (Mbps)</th>
                <th className="py-3 px-4 text-right">Total RX / TX</th>
                <th className="py-3 px-5 text-right">Export</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--glass-stroke)] text-xs">
              {(mikrotik?.interfaces || []).map((iface) => (
                <tr
                  key={iface.name}
                  onClick={() => setSelectedIface(iface.name)}
                  className={`cursor-pointer transition-colors ${
                    selectedIface === iface.name
                      ? 'bg-blue-500/[0.08] dark:bg-blue-500/[0.12]'
                      : 'hover:bg-black/[0.02] dark:hover:bg-white/[0.03]'
                  }`}
                >
                  <td className="py-3.5 px-5">
                    <p className="font-mono-num font-semibold">{iface.name}</p>
                    <p className="text-[11px] text-[var(--text-muted)]">{iface.label}</p>
                  </td>
                  <td className="py-3.5 px-4 uppercase text-[11px] text-[var(--text-secondary)]">
                    {iface.role === 'wlan' ? (
                      <span className="inline-flex items-center gap-1"><Wifi className="w-3 h-3" /> WLAN</span>
                    ) : iface.role}
                  </td>
                  <td className="py-3.5 px-4"><StatusText status={iface.status} /></td>
                  <td className="py-3.5 px-4 text-right font-mono-num font-medium">{iface.rxMbps.toFixed(1)}</td>
                  <td className="py-3.5 px-4 text-right font-mono-num font-medium">{iface.txMbps.toFixed(1)}</td>
                  <td className="py-3.5 px-4 text-right font-mono-num text-[var(--text-secondary)]">
                    {formatBytes(iface.rxBytesTotal)} / {formatBytes(iface.txBytesTotal)}
                  </td>
                  <td className="py-3.5 px-5 text-right" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => void handleExport(iface.name)}
                      className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      CSV
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </LiquidCard>

      {/* Historical Bandwidth Graphs for EACH LAN Interface (Dark Mode Ready) */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold">Historical LAN interface graphs</h2>
            <p className="text-xs text-[var(--text-muted)]">
              Dedicated download & upload trends per physical LAN/WLAN interface
            </p>
          </div>
          <div className="inline-flex items-center p-0.5 rounded-full liquid-pill-track">
            {(['daily', 'weekly', 'monthly'] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`px-3.5 py-1 rounded-full text-xs font-medium capitalize cursor-pointer transition-colors ${
                  range === r
                    ? 'bg-[#10141c] text-white dark:bg-white dark:text-[#10141c]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {lanInterfaces.map((iface) => {
            const data = chartSeriesFor(iface.name);
            const gradDl = `dl-${iface.name.replace(/[^a-z0-9]/gi, '')}`;
            const gradUl = `ul-${iface.name.replace(/[^a-z0-9]/gi, '')}`;
            return (
              <LiquidCard key={iface.name} className="p-5">
                <div className="flex items-start justify-between gap-3 mb-4">
                  <div>
                    <h3 className="font-display text-sm font-semibold font-mono-num">{iface.name}</h3>
                    <p className="text-xs text-[var(--text-muted)]">{iface.label} · {iface.linkSpeed}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleExport(iface.name)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    CSV log
                  </button>
                </div>

                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={data} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                      <defs>
                        <linearGradient id={gradDl} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#2563eb" stopOpacity={darkMode ? 0.45 : 0.32} />
                          <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id={gradUl} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#0ea5e9" stopOpacity={darkMode ? 0.36 : 0.24} />
                          <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                      <XAxis dataKey="label" stroke={axisColor} fontSize={11} tickLine={false} axisLine={false} />
                      <YAxis stroke={axisColor} fontSize={11} tickLine={false} axisLine={false} />
                      <Tooltip contentStyle={tooltipStyle} />
                      <Legend wrapperStyle={{ fontSize: '11px', color: axisColor }} />
                      <Area
                        type="monotone"
                        dataKey="download"
                        name="Download (Mbps)"
                        stroke="#2563eb"
                        strokeWidth={2.2}
                        fill={`url(#${gradDl})`}
                      />
                      <Area
                        type="monotone"
                        dataKey="upload"
                        name="Upload (Mbps)"
                        stroke="#0ea5e9"
                        strokeWidth={1.8}
                        fill={`url(#${gradUl})`}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </LiquidCard>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function TopologyNode({
  icon,
  title,
  subtitle,
  meta,
  status,
  highlight,
  className = '',
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  meta: string;
  status: string;
  highlight?: boolean;
  className?: string;
}) {
  return (
    <div
      className={`rounded-2xl p-4 border transition-all ${className} ${
        highlight
          ? 'bg-blue-500/[0.08] border-blue-500/30 dark:bg-blue-500/[0.14] dark:border-blue-400/30'
          : 'bg-black/[0.025] border-[var(--glass-stroke)] dark:bg-white/[0.04]'
      }`}
    >
      <div className="flex items-center justify-between gap-2 mb-2">
        {icon}
        <StatusText status={status} />
      </div>
      <p className="font-display text-sm font-semibold text-[var(--text-primary)] truncate">{title}</p>
      <p className="text-[11px] text-[var(--text-secondary)] truncate">{subtitle}</p>
      <p className="mt-1.5 text-[11px] font-mono-num text-[var(--text-muted)] truncate">{meta}</p>
    </div>
  );
}

function ConnectorArrow() {
  return (
    <div className="hidden lg:flex items-center justify-center">
      <div className="w-full h-px bg-gradient-to-r from-blue-500/30 via-blue-500 to-blue-500/30" />
    </div>
  );
}
