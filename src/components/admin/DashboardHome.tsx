import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Activity,
  ArrowUpRight,
  ChevronRight,
  Cpu,
  HardDrive,
  Plus,
  TrendingDown,
  TrendingUp,
  Users,
  Wallet,
  Wifi,
  WifiOff,
  Clock,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AnimatedNumber,
  CapsuleBarChart,
  ElasticResourceGauge,
  LIQUID_SPRING,
  LiquidButton,
  LiquidCard,
  PerformanceRadialGauge,
  StatusText,
} from '../LiquidPrimitives.tsx';
import { formatKes, formatRelativeTime, getInitials } from '../../lib/validation.ts';
import type {
  ActivityLog,
  AdminSection,
  Customer,
  MikrotikStatusPayload,
  Payment,
} from '../../types/isp.ts';

interface DashboardHomeProps {
  customers: Customer[];
  payments: Payment[];
  logs: ActivityLog[];
  mikrotik: MikrotikStatusPayload | null;
  darkMode: boolean;
  onNavigate: (section: AdminSection) => void;
  onSelectCustomer: (customer: Customer) => void;
  onOpenAddCustomer: () => void;
  onSeedStarterData: () => Promise<void>;
  seeding: boolean;
}

type AnalyticsTab = 'download' | 'upload' | 'switch1' | 'switch2' | 'total';
type Timeframe = 'daily' | 'weekly' | 'monthly';

export function DashboardHome({
  customers,
  payments,
  logs,
  mikrotik,
  darkMode,
  onNavigate,
  onSelectCustomer,
  onOpenAddCustomer,
  onSeedStarterData,
  seeding,
}: DashboardHomeProps) {
  const [subMode, setSubMode] = useState<'overview' | 'live'>('overview');
  const [timeframe, setTimeframe] = useState<Timeframe>('weekly');
  const [analyticsTab, setAnalyticsTab] = useState<AnalyticsTab>('download');
  const [selectedBar, setSelectedBar] = useState<number>(3);
  const [featuredCustomerIdx, setFeaturedCustomerIdx] = useState<number>(0);

  const metrics = useMemo(() => {
    const total = customers.length;
    const active = customers.filter((c) => c.status === 'active').length;
    const disconnected = customers.filter((c) => c.status === 'disconnected' || c.status === 'suspended').length;
    const pendingPayments = payments.filter((p) => p.status === 'pending').length;
    const revenueMonth = payments
      .filter((p) => p.status === 'completed')
      .reduce((sum, p) => sum + (p.amountKes || 0), 0);
    const mrr = customers
      .filter((c) => c.status !== 'disconnected')
      .reduce((sum, c) => sum + (c.monthlyAmountKes || 0), 0);
    return { total, active, disconnected, pendingPayments, revenueMonth, mrr };
  }, [customers, payments]);

  const wan = mikrotik?.interfaces.find((i) => i.role === 'wan');
  const routerTelemetryLive = mikrotik?.mode === 'live';
  const currentDownload = wan?.rxMbps;
  const currentUpload = wan?.txMbps;
  const combinedThroughput = Math.round((currentDownload || 0) + (currentUpload || 0));
  const cpuPercent = routerTelemetryLive ? mikrotik?.router.cpuPercent || 0 : 0;
  const memoryPercent = routerTelemetryLive ? mikrotik?.router.memoryPercent || 0 : 0;
  const uptime = routerTelemetryLive ? mikrotik?.router.uptime || 'Not reported' : 'Not available';

  const chartSeries = useMemo(() => {
    const source = mikrotik?.history[timeframe] ?? [];
    const targetInterface =
      analyticsTab === 'switch1'
        ? 'ether2-Switch1'
        : analyticsTab === 'switch2'
          ? 'ether3-Switch2'
          : 'ether1-JTL';

    const filtered = source.filter((p) => p.interfaceName === targetInterface);
    return filtered.map((p) => {
      let value = p.downloadMbps;
      if (analyticsTab === 'upload') value = p.uploadMbps;
      else if (analyticsTab === 'total') value = Number((p.downloadMbps + p.uploadMbps).toFixed(1));
      return {
        label: p.label,
        value,
        download: p.downloadMbps,
        upload: p.uploadMbps,
      };
    });
  }, [mikrotik, timeframe, analyticsTab]);

  const activeBarIndex = Math.min(selectedBar, Math.max(0, chartSeries.length - 1));
  const peakValue = chartSeries.length ? Math.max(...chartSeries.map((c) => c.value)) : 0;
  const avgValue = chartSeries.length
    ? chartSeries.reduce((sum, c) => sum + c.value, 0) / chartSeries.length
    : 0;
  const selectedPoint = chartSeries[activeBarIndex];

  const featuredCustomer = customers[featuredCustomerIdx] || customers[0];
  const recentCustomers = customers.slice(0, 5);
  const recentLogs = logs.slice(0, 4);

  const axisColor = darkMode ? '#8a97ab' : '#64748b';
  const gridColor = darkMode ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.06)';

  return (
    <div className="space-y-6">
      {/* Upper Hero Row (Reference Video 1 composition) */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-6">
        <div className="space-y-3">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="font-display text-3xl sm:text-[34px] font-semibold tracking-tight text-[var(--text-primary)] leading-tight">
              Your network overview
            </h1>
            {customers.length === 0 && (
              <LiquidButton variant="primary" size="sm" onClick={onSeedStarterData} disabled={seeding}>
                {seeding ? 'Populating...' : 'Load sample ISP data'}
              </LiquidButton>
            )}
          </div>

          <div className="inline-flex items-center p-1 rounded-full liquid-pill-track gap-1">
            {(['overview', 'live'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setSubMode(mode)}
                className={`relative px-4 py-1.5 text-xs font-medium rounded-full transition-colors cursor-pointer whitespace-nowrap ${
                  subMode === mode
                    ? 'text-white dark:text-[#10141c]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {subMode === mode && (
                  <motion.span
                    layoutId="dashboardSubToggle"
                    transition={LIQUID_SPRING}
                    className="absolute inset-0 rounded-full liquid-lens-active -z-0"
                  />
                )}
                <span className="relative z-10">{mode === 'overview' ? 'Overview' : 'Live traffic'}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Inline Top KPI Counters matching Reference Video 1 */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-6 gap-y-4">
          <KpiCounter
            icon={<Users className="w-4 h-4" />}
            value={metrics.total}
            label="Total customers"

          />
          <KpiCounter
            icon={<Wifi className="w-4 h-4" />}
            value={metrics.active}
            label="Active subscribers"

          />
          <KpiCounter
            icon={<WifiOff className="w-4 h-4" />}
            value={metrics.disconnected}
            label="Disconnected"

          />
          <KpiCounter
            icon={<Clock className="w-4 h-4" />}
            value={metrics.pendingPayments}
            label="Pending payments"

          />
          <KpiCounter
            icon={<Wallet className="w-4 h-4" />}
            value={metrics.revenueMonth}
            prefix="KES "
            label="Revenue (month)"

          />
          <KpiCounter
            icon={<Activity className="w-4 h-4" />}
            value={metrics.mrr}
            prefix="KES "
            label="Recurring (MRR)"

          />
        </div>
      </div>

      {/* Main 3-Column Bento Workspace matching Reference Video 1 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* LEFT PANEL: Subscriber Overview */}
        <LiquidCard className="lg:col-span-3 p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                Subscriber overview
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('customers')}
                className="text-xs font-medium text-[var(--text-secondary)] hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer whitespace-nowrap"
              >
                View all
              </button>
            </div>

            {featuredCustomer ? (
              <>
                <div className="flex items-center justify-between gap-3 pb-4 border-b border-[var(--glass-stroke)]">
                  <button
                    type="button"
                    onClick={() => onSelectCustomer(featuredCustomer)}
                    className="flex items-center gap-3 text-left min-w-0 cursor-pointer group"
                  >
                    <div className="w-11 h-11 rounded-full bg-gradient-to-br from-blue-600 to-sky-400 text-white font-display font-semibold text-sm flex items-center justify-center shrink-0 shadow-[0_6px_16px_-4px_rgba(37,99,235,0.45)]">
                      {getInitials(featuredCustomer.fullName)}
                    </div>
                    <div className="min-w-0">
                      <p className="font-display text-sm font-semibold text-[var(--text-primary)] truncate group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                        {featuredCustomer.fullName}
                      </p>
                      <p className="text-xs text-[var(--text-secondary)] truncate">
                        {featuredCustomer.estate || featuredCustomer.location || 'Location not set'} · {featuredCustomer.accountNumber}
                      </p>
                    </div>
                  </button>
                  <LiquidButton
                    variant="glass"
                    size="icon"
                    className="w-9 h-9 shrink-0"
                    onClick={() => onSelectCustomer(featuredCustomer)}
                    aria-label="Open subscriber profile"
                  >
                    <ArrowUpRight className="w-4 h-4" />
                  </LiquidButton>
                </div>

                <div className="py-4 space-y-2.5 text-xs border-b border-[var(--glass-stroke)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">Package</span>
                    <span className="font-medium text-[var(--text-primary)]">{featuredCustomer.packageName}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">IP Address</span>
                    <span className="font-mono-num text-[var(--text-primary)]">
                      {featuredCustomer.ipAddress || 'Pending'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">Connection</span>
                    <StatusText status={featuredCustomer.status} />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">Balance</span>
                    <span
                      className={`font-mono-num font-medium ${
                        featuredCustomer.balanceKes > 0
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {formatKes(featuredCustomer.balanceKes)}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <div className="py-10 text-center">
                <p className="text-sm text-[var(--text-secondary)] mb-3">No subscribers registered yet.</p>
                <LiquidButton variant="primary" size="sm" onClick={onOpenAddCustomer}>
                  <Plus className="w-3.5 h-3.5" />
                  Add customer
                </LiquidButton>
              </div>
            )}

            {/* Recently Registered Subscribers List */}
            <div className="pt-4 space-y-1.5">
              <p className="text-xs font-medium text-[var(--text-muted)] mb-2">Recent subscribers</p>
              {recentCustomers.map((c, idx) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setFeaturedCustomerIdx(idx);
                    onSelectCustomer(c);
                  }}
                  className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-2xl text-left transition-all cursor-pointer ${
                    featuredCustomer?.id === c.id
                      ? 'bg-blue-500/10 dark:bg-blue-500/15'
                      : 'hover:bg-black/4 dark:hover:bg-white/6'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-8 h-8 rounded-full bg-slate-200/80 dark:bg-white/10 text-[var(--text-primary)] text-[11px] font-semibold flex items-center justify-center shrink-0">
                      {getInitials(c.fullName)}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-[var(--text-primary)] truncate">{c.fullName}</p>
                      <p className="text-[11px] text-[var(--text-muted)] truncate font-mono-num">
                        {c.packageName} · {c.ipAddress || 'Unassigned'}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                </button>
              ))}
            </div>
          </div>
        </LiquidCard>

        {/* CENTER COLUMN: Performance Radial Gauge + Bottom Dark Activity Report */}
        <div className="lg:col-span-4 flex flex-col gap-5">
          <LiquidCard className="p-5 flex-1 flex flex-col justify-between">
            <div className="flex items-center justify-between mb-2">
              <div>
                <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                  Network performance
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  {routerTelemetryLive ? `${mikrotik?.router.model || 'MikroTik router'} · RouterOS ${mikrotik?.router.routerOsVersion || 'version not reported'}` : 'Router telemetry awaiting verified discovery'}
                </p>
              </div>
              <span className="text-xs text-[var(--text-muted)]">{routerTelemetryLive ? 'Live router readings' : 'No simulated readings'}</span>
            </div>

            <div className="my-2">
              <PerformanceRadialGauge
                value={combinedThroughput}
                max={160}
                unit="Mbps"
                caption={routerTelemetryLive && wan ? `${Math.round((combinedThroughput / 160) * 100)}% utilization` : 'Waiting for live interface counters'}
              />
            </div>

            <div className="pt-4 border-t border-[var(--glass-stroke)] space-y-3">
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-2xl px-3 py-2.5 bg-black/[0.03] dark:bg-white/[0.04]">
                  <p className="text-[var(--text-muted)] mb-0.5">Download</p>
                  <p className="font-mono-num text-sm font-semibold text-[var(--text-primary)]">
                    {routerTelemetryLive && currentDownload !== undefined ? <AnimatedNumber value={currentDownload} decimals={1} suffix=" Mbps" /> : '—'}
                  </p>
                </div>
                <div className="rounded-2xl px-3 py-2.5 bg-black/[0.03] dark:bg-white/[0.04]">
                  <p className="text-[var(--text-muted)] mb-0.5">Upload</p>
                  <p className="font-mono-num text-sm font-semibold text-[var(--text-primary)]">
                    {routerTelemetryLive && currentUpload !== undefined ? <AnimatedNumber value={currentUpload} decimals={1} suffix=" Mbps" /> : '—'}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-around gap-3 pt-1">
                {routerTelemetryLive ? <ElasticResourceGauge label="CPU load" value={cpuPercent} sublabel="RouterOS" size="sm" /> : <div className="text-xs text-[var(--text-muted)] text-center">CPU<br />Not reported</div>}
                {routerTelemetryLive ? <ElasticResourceGauge label="Memory" value={memoryPercent} sublabel={`${mikrotik?.router.memoryUsedMb ?? 0}/${mikrotik?.router.memoryTotalMb ?? 0} MB`} size="sm" /> : <div className="text-xs text-[var(--text-muted)] text-center">Memory<br />Not reported</div>}
                <div className="flex flex-col items-center text-center px-2">
                  <span className="font-mono-num text-sm font-semibold text-[var(--text-primary)]">{uptime}</span>
                  <span className="mt-1 text-[11px] font-medium text-[var(--text-primary)]">Uptime</span>
                  <span className="text-[10px] text-[var(--text-muted)]">JTL fiber</span>
                </div>
              </div>
            </div>
          </LiquidCard>

          {/* Dark Glass Activity Report Panel (Reference Video 1 signature bottom dark card) */}
          <motion.div
            whileHover={{ y: -2 }}
            transition={LIQUID_SPRING}
            className="liquid-dark-panel rounded-[26px] p-5 text-white flex flex-col justify-between min-h-[176px]"
          >
            <div className="relative z-10 flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-semibold leading-tight tracking-tight">
                  Activity report
                </h3>
                <p className="text-xs text-slate-300 mt-1.5 max-w-[240px] leading-relaxed">
                  {recentLogs[0]?.description ||
                    'Payments, activations, disconnections, and MikroTik router events collected in one feed.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-white/12 hover:bg-white/20 text-white border border-white/15 whitespace-nowrap cursor-pointer transition-colors"
              >
                {logs.length} events
              </button>
            </div>

            {recentLogs.length > 0 && (
              <div className="relative z-10 my-3 space-y-1.5">
                {recentLogs.slice(0, 2).map((log) => (
                  <div key={log.id} className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                    <span className="truncate">{log.title}</span>
                    <span className="font-mono-num text-slate-400 shrink-0">{formatRelativeTime(log.createdAt)}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="relative z-10 flex items-center justify-between mt-1">
              <motion.button
                type="button"
                whileHover={{ scale: 1.06 }}
                whileTap={{ scale: 0.92 }}
                transition={LIQUID_SPRING}
                onClick={() => onNavigate('reports')}
                className="w-10 h-10 rounded-full bg-white text-[#10141c] flex items-center justify-center shadow-lg cursor-pointer"
                aria-label="Open complete activity report"
              >
                <ArrowUpRight className="w-4 h-4" />
              </motion.button>
              <span className="text-xs text-slate-400">Open full log</span>
            </div>
          </motion.div>
        </div>

        {/* RIGHT PANEL: Network Analytics (Hatched Capsule Bars or Live Area Chart) */}
        <LiquidCard className="lg:col-span-5 p-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <h2 className="font-display text-sm font-semibold text-[var(--text-primary)]">
                  Network analytics
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  Throughput by interface and period
                </p>
              </div>
              <div className="inline-flex items-center p-0.5 rounded-full liquid-pill-track">
                {(['daily', 'weekly', 'monthly'] as Timeframe[]).map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => {
                      setTimeframe(tf);
                      setSelectedBar(tf === 'monthly' ? 2 : 3);
                    }}
                    className={`px-3 py-1 text-[11px] font-medium rounded-full transition-colors cursor-pointer capitalize ${
                      timeframe === tf
                        ? 'bg-[#10141c] text-white dark:bg-white dark:text-[#10141c]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>

            {/* Metric Category Tabs */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
              {(
                [
                  { id: 'download', label: 'Download' },
                  { id: 'upload', label: 'Upload' },
                  { id: 'switch1', label: 'Switch A' },
                  { id: 'switch2', label: 'Switch B' },
                  { id: 'total', label: 'Total' },
                ] as { id: AnalyticsTab; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setAnalyticsTab(tab.id)}
                  className={`relative px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    analyticsTab === tab.id
                      ? 'text-white dark:text-[#10141c]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {analyticsTab === tab.id && (
                    <motion.span
                      layoutId="analyticsTabPill"
                      transition={LIQUID_SPRING}
                      className="absolute inset-0 rounded-full liquid-lens-active"
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              ))}
            </div>

            {/* Clean Legend */}
            <div className="flex items-center gap-4 text-[11px] text-[var(--text-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-blue-600" />
                Active period
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-slate-400/60" />
                Baseline traffic
              </span>
            </div>
          </div>

          {/* Chart Body */}
          <div className="my-4 flex-1 flex flex-col justify-center min-h-[250px]">
            {subMode === 'overview' ? (
              <CapsuleBarChart
                items={chartSeries.map((c) => ({ label: c.label, value: c.value }))}
                selectedIndex={activeBarIndex}
                onSelect={setSelectedBar}
                unit="Mbps"
              />
            ) : (
              <div className="h-[245px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartSeries} margin={{ top: 12, right: 8, left: -18, bottom: 0 }}>
                    <defs>
                      <linearGradient id="liveDlGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#2563eb" stopOpacity={0.38} />
                        <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="liveUlGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.28} />
                        <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <XAxis dataKey="label" stroke={axisColor} fontSize={11} tickLine={false} axisLine={false} />
                    <YAxis stroke={axisColor} fontSize={11} tickLine={false} axisLine={false} />
                    <Tooltip
                      contentStyle={{
                        background: darkMode ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.94)',
                        borderRadius: '16px',
                        border: darkMode ? '1px solid rgba(255,255,255,0.14)' : '1px solid rgba(15,23,42,0.08)',
                        color: darkMode ? '#f1f5f9' : '#0f172a',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="download"
                      name="Download (Mbps)"
                      stroke="#2563eb"
                      strokeWidth={2.4}
                      fillOpacity={1}
                      fill="url(#liveDlGrad)"
                    />
                    <Area
                      type="monotone"
                      dataKey="upload"
                      name="Upload (Mbps)"
                      stroke="#0ea5e9"
                      strokeWidth={2}
                      fillOpacity={1}
                      fill="url(#liveUlGrad)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Analytics Footer Strip matching Reference Video 1 */}
          <div className="pt-3 border-t border-[var(--glass-stroke)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-5 text-xs">
              <div>
                <p className="text-[var(--text-muted)]">Average</p>
                <p className="font-mono-num font-semibold text-[var(--text-primary)]">{chartSeries.length ? `${avgValue.toFixed(1)} Mbps` : '—'}</p>
              </div>
              <div>
                <p className="text-[var(--text-muted)]">Peak</p>
                <p className="font-mono-num font-semibold text-[var(--text-primary)]">{chartSeries.length ? `${peakValue.toFixed(1)} Mbps` : '—'}</p>
              </div>
            </div>
            <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-[#10141c] text-white dark:bg-white dark:text-[#10141c] text-xs font-medium shadow-md">
              <span className="opacity-75">{selectedPoint?.label || 'Now'}</span>
              <span className="font-mono-num font-semibold">
                {selectedPoint ? `${selectedPoint.value.toFixed(1)} Mbps` : 'No live traffic data'}
              </span>
            </div>
          </div>
        </LiquidCard>
      </div>
    </div>
  );
}

function KpiCounter({
  icon,
  value,
  label,
  delta,
  positive,
  prefix = '',
}: {
  icon: React.ReactNode;
  value: number;
  label: string;
  delta?: string;
  positive?: boolean;
  prefix?: string;
}) {
  return (
    <div className="flex flex-col items-start min-w-0">
      <div className="flex items-center gap-2">
        <span className="text-[var(--text-muted)]">{icon}</span>
        <span className="font-display text-lg font-semibold tracking-tight text-[var(--text-primary)] tabular-nums leading-none whitespace-nowrap">
          <AnimatedNumber value={value} prefix={prefix} />
        </span>
        {delta && (
          <span
            className={`inline-flex items-center gap-0.5 text-[10px] font-medium whitespace-nowrap ${
              positive ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'
            }`}
          >
            {positive ? <TrendingUp className="w-2.5 h-2.5" /> : <TrendingDown className="w-2.5 h-2.5" />}
            {delta}
          </span>
        )}
      </div>
      <span className="mt-1 text-[11px] text-[var(--text-muted)] leading-tight whitespace-nowrap">{label}</span>
    </div>
  );
}
