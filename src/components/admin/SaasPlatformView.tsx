import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  CreditCard,
  Globe,
  MapPin,
  Plus,
  RefreshCw,
  Router,
  ShieldCheck,
  Trash2,
  WifiOff,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../../lib/apiClient.ts';
import { LiquidButton, LiquidCard, StatusText } from '../LiquidPrimitives.tsx';

type SaasTab = 'platform' | 'workspace' | 'wizard' | 'gateways' | 'branding';

interface SaasPlan {
  id: string;
  code: string;
  name: string;
  currency: string;
  priceMonthly: number;
  trialDays: number;
  maxRouters: number;
  maxLocations: number;
  maxCustomers: number;
}

interface TenantSummary {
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
  environmentMode: 'simulated' | 'production';
  status: 'pending' | 'trial' | 'active' | 'suspended' | 'cancelled';
  saasPlanId: string;
  portalConfig: {
    welcomeHeadline: string;
    welcomeSubtext: string;
    termsAndConditions: string;
    paymentInstructions: string;
    trialEnabled: boolean;
    trialDurationMinutes: number;
    trialCooldownHours: number;
  };
  radiusConfig: {
    enabled: boolean;
    authMode: 'native_hotspot' | 'radius' | 'hybrid';
    serverHost: string;
    authPort: number;
    acctPort: number;
    coaPort: number;
    secretConfigured?: boolean;
    defaultConcurrentSessions: number;
  };
}

interface PlatformOverview {
  analytics: {
    totalTenants: number;
    activeTenants: number;
    pendingTenants: number;
    suspendedTenants: number;
    totalRouters: number;
    simulatedRouters: number;
    physicalRouters: number;
    totalCustomers: number;
    activeSessions: number;
    estimatedMrrUsd: number;
    openTickets: number;
  };
  plans: SaasPlan[];
  tenants: TenantSummary[];
  tickets: Array<{ id: string; tenantName: string; subject: string; priority: string; status: string }>;
  auditLogs: Array<{ id: string; action: string; actorEmail: string; summary: string; createdAt: string }>;
}

interface TenantWorkspace {
  tenant: TenantSummary;
  analytics: {
    totalCustomers: number;
    activeCustomers: number;
    expiredCustomers: number;
    activeSessions: number;
    registeredRouters: number;
    onlineRouters: number;
    offlineRouters: number;
    todayRevenue: number;
    monthlyRevenue: number;
    pendingPayments: number;
    dataConsumptionMb: number;
    topLocations: Array<{ locationId: string; name: string; city: string; routersCount: number; activeSessions: number; dataUsedMb: number }>;
  };
  locations: Array<{ id: string; name: string; city: string; countryCode: string; timezone: string }>;
  routers: Array<{
    id: string;
    locationId: string;
    name: string;
    routerMode: 'simulated' | 'physical';
    host: string;
    apiPort: number;
    protocol: string;
    wanType: string;
    lanSubnet: string;
    status: string;
    cpuPercent: number;
    memoryPercent: number;
    activeSessionsCount: number;
    capabilities: { routerOsMajor: 6 | 7; routerOsVersion: string; supportsWireguard: boolean; supportsRestApi: boolean };
    secretMasked: string;
  }>;
  packages: Array<{
    id: string;
    name: string;
    packageType: string;
    currency: string;
    price: number;
    downloadMbps: number;
    uploadMbps: number;
    durationLabel: string;
    dataCapMb: number;
  }>;
  paymentConfigs: Array<{
    id: string;
    provider: 'mpesa_daraja' | 'paystack' | 'flutterwave' | 'manual';
    enabled: boolean;
    environment: 'sandbox' | 'production';
    currency: string;
    configured: boolean;
    secretMasked: string;
    callbackSecretConfigured: boolean;
  }>;
  reconciliation: {
    currency: string;
    totalCompleted: number;
    totalPending: number;
    totalFailed: number;
    totalRefunded: number;
    grossVolume: number;
    netVolume: number;
  };
  transactions: Array<{
    id: string;
    customerName: string;
    packageName: string;
    provider: string;
    currency: string;
    amount: number;
    reference: string;
    status: string;
    mode: string;
  }>;
  deploymentLogs: Array<{ id: string; routerId: string; stepName: string; status: string; message: string; createdAt: string }>;
  backups: Array<{ id: string; routerId: string; label: string; createdAt: string }>;
}

const WIZARD_STEPS = [
  'ISP Tenant',
  'Location',
  'Router Mode',
  'Capabilities',
  'WAN Type',
  'LAN Subnet',
  'DHCP & NAT',
  'Hotspot',
  'Auth Mode',
  'Connectivity',
  'Review & Launch',
];

export function SaasPlatformView() {
  const [tab, setTab] = useState<SaasTab>('platform');
  const [platform, setPlatform] = useState<PlatformOverview | null>(null);
  const [selectedTenantId, setSelectedTenantId] = useState<string>('');
  const [workspace, setWorkspace] = useState<TenantWorkspace | null>(null);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);

  // Forms
  const [newIsp, setNewIsp] = useState({ businessName: '', ownerName: '', ownerEmail: '', countryCode: 'KE', defaultCurrency: 'KES', timezone: 'UTC' });
  const [newLoc, setNewLoc] = useState({ name: '', city: '', countryCode: 'KE', timezone: 'UTC' });
  const [newPkg, setNewPkg] = useState({ name: '', packageType: 'time', currency: 'USD', price: 5, downloadMbps: 10, uploadMbps: 5, durationMinutes: 1440, durationLabel: '24 Hours', dataCapMb: 0 });

  // 11-step wizard state
  const [step, setStep] = useState(1);
  const [wiz, setWiz] = useState({
    locationId: '',
    name: '',
    routerMode: 'simulated' as 'simulated' | 'physical',
    host: '10.200.0.50',
    apiPort: 8728,
    protocol: 'api' as 'api' | 'api-ssl' | 'rest',
    username: 'fleitexlink-api',
    password: '',
    routerOsMajor: 7 as 6 | 7,
    wanType: 'dhcp' as 'pppoe' | 'dhcp' | 'static',
    wanInterface: 'ether1',
    lanInterface: 'bridge-lan',
    lanSubnet: '10.70.0.0/24',
    dhcpPool: '10.70.0.20-10.70.0.240',
    hotspotInterface: 'bridge-lan',
    authMode: 'native_hotspot' as 'native_hotspot' | 'radius' | 'hybrid',
    natEnabled: true,
    wireguardEnabled: true,
    wireguardPeerIp: '10.200.0.50',
  });
  const [detectedCaps, setDetectedCaps] = useState<{ supportsRestApi: boolean; supportsWireguard: boolean; routerOsVersion: string } | null>(null);

  // Gateway & branding forms
  const [gwForm, setGwForm] = useState({ provider: 'mpesa_daraja' as 'mpesa_daraja' | 'paystack' | 'flutterwave' | 'manual', enabled: true, environment: 'sandbox' as 'sandbox' | 'production', currency: 'KES', apiKey: '', callbackSecret: '' });
  const [radiusForm, setRadiusForm] = useState({ enabled: false, authMode: 'native_hotspot' as 'native_hotspot' | 'radius' | 'hybrid', serverHost: '', authPort: 1812, acctPort: 1813, coaPort: 3799, sharedSecret: '', defaultConcurrentSessions: 1 });
  const [brandForm, setBrandForm] = useState({ businessName: '', primaryColor: '#2563eb', welcomeHeadline: '', welcomeSubtext: '', trialEnabled: true, trialDurationMinutes: 15, trialCooldownHours: 24 });

  const loadPlatform = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<PlatformOverview>('/api/saas/platform/overview');
      setPlatform(data);
      const nextTenant = selectedTenantId || data.tenants[0]?.id || '';
      if (nextTenant && nextTenant !== selectedTenantId) setSelectedTenantId(nextTenant);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to load platform overview.');
    } finally {
      setLoading(false);
    }
  }, [selectedTenantId]);

  const loadWorkspace = useCallback(async (tenantId: string) => {
    if (!tenantId) return;
    try {
      const data = await apiRequest<TenantWorkspace>(`/api/saas/tenants/${encodeURIComponent(tenantId)}/workspace`);
      setWorkspace(data);
      setWiz((prev) => ({ ...prev, locationId: prev.locationId || data.locations[0]?.id || '' }));
      setBrandForm({
        businessName: data.tenant.businessName,
        primaryColor: data.tenant.primaryColor,
        welcomeHeadline: data.tenant.portalConfig.welcomeHeadline,
        welcomeSubtext: data.tenant.portalConfig.welcomeSubtext,
        trialEnabled: data.tenant.portalConfig.trialEnabled,
        trialDurationMinutes: data.tenant.portalConfig.trialDurationMinutes,
        trialCooldownHours: data.tenant.portalConfig.trialCooldownHours,
      });
      setRadiusForm({
        enabled: data.tenant.radiusConfig.enabled,
        authMode: data.tenant.radiusConfig.authMode,
        serverHost: data.tenant.radiusConfig.serverHost,
        authPort: data.tenant.radiusConfig.authPort,
        acctPort: data.tenant.radiusConfig.acctPort,
        coaPort: data.tenant.radiusConfig.coaPort,
        sharedSecret: '',
        defaultConcurrentSessions: data.tenant.radiusConfig.defaultConcurrentSessions,
      });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Unable to load tenant workspace.');
    }
  }, []);

  useEffect(() => {
    void loadPlatform();
  }, [loadPlatform]);

  useEffect(() => {
    if (selectedTenantId) void loadWorkspace(selectedTenantId);
  }, [selectedTenantId, loadWorkspace]);

  const handleRegisterIsp = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice('');
    try {
      const res = await apiRequest<{ tenant: TenantSummary }>('/api/saas/public/register-isp', {
        method: 'POST',
        body: JSON.stringify(newIsp),
      });
      setNewIsp({ businessName: '', ownerName: '', ownerEmail: '', countryCode: 'KE', defaultCurrency: 'KES', timezone: 'UTC' });
      await loadPlatform();
      setSelectedTenantId(res.tenant.id);
      setNotice(`Registered new ISP tenant "${res.tenant.businessName}" (pending approval).`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Registration failed.');
    }
  };

  const handleTenantStatus = async (tenantId: string, status: string) => {
    await apiRequest(`/api/saas/platform/tenants/${encodeURIComponent(tenantId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await loadPlatform();
    if (tenantId === selectedTenantId) await loadWorkspace(tenantId);
    setNotice(`Tenant status updated to ${status}.`);
  };

  const handleAddLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantId) return;
    await apiRequest(`/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/locations`, {
      method: 'POST',
      body: JSON.stringify(newLoc),
    });
    setNewLoc({ name: '', city: '', countryCode: 'KE', timezone: 'UTC' });
    await loadWorkspace(selectedTenantId);
    setNotice('Network location added.');
  };

  const handleAddPackage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantId) return;
    await apiRequest(`/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/packages`, {
      method: 'POST',
      body: JSON.stringify(newPkg),
    });
    setNewPkg({ name: '', packageType: 'time', currency: workspace?.tenant.defaultCurrency || 'USD', price: 5, downloadMbps: 10, uploadMbps: 5, durationMinutes: 1440, durationLabel: '24 Hours', dataCapMb: 0 });
    await loadWorkspace(selectedTenantId);
    setNotice('Package created for this ISP.');
  };

  const handleDetectCaps = async () => {
    if (!selectedTenantId) return;
    const res = await apiRequest<{ capabilities: { supportsRestApi: boolean; supportsWireguard: boolean; routerOsVersion: string } }>(
      `/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/routers/detect-capabilities`,
      { method: 'POST', body: JSON.stringify({ routerOsMajor: wiz.routerOsMajor }) }
    );
    setDetectedCaps(res.capabilities);
    if (wiz.routerOsMajor === 6 && wiz.protocol === 'rest') {
      setWiz((prev) => ({ ...prev, protocol: 'api', wireguardEnabled: false }));
    }
  };

  const handleFinishWizard = async () => {
    if (!selectedTenantId) return;
    setNotice('');
    try {
      const res = await apiRequest<{ router: { name: string }; backupId: string }>(
        `/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/routers`,
        {
          method: 'POST',
          body: JSON.stringify({
            ...wiz,
            locationId: wiz.locationId || workspace?.locations[0]?.id,
          }),
        }
      );
      await loadWorkspace(selectedTenantId);
      setStep(1);
      setTab('workspace');
      setNotice(`Activated router "${res.router.name}" with pre-change backup ${res.backupId}.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Wizard activation failed.');
    }
  };

  const handleSaveGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantId) return;
    await apiRequest(`/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/payment-configs/${gwForm.provider}`, {
      method: 'PUT',
      body: JSON.stringify({
        enabled: gwForm.enabled,
        environment: gwForm.environment,
        currency: gwForm.currency,
        credentials: gwForm.apiKey ? { secret: gwForm.apiKey } : undefined,
        callbackSecret: gwForm.callbackSecret || undefined,
      }),
    });
    setGwForm((prev) => ({ ...prev, apiKey: '', callbackSecret: '' }));
    await loadWorkspace(selectedTenantId);
    setNotice(`Saved encrypted ${gwForm.provider} credentials for this ISP.`);
  };

  const handleSimulatePayment = async (packageId: string) => {
    if (!selectedTenantId) return;
    await apiRequest(`/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/payments/simulate`, {
      method: 'POST',
      body: JSON.stringify({
        packageId,
        provider: gwForm.provider,
        customerName: 'Simulated Guest',
        phoneOrEmail: 'guest@example.invalid',
      }),
    });
    await loadWorkspace(selectedTenantId);
    setNotice('Simulated payment verified and session activated in sandbox mode.');
  };

  const handleSaveRadius = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantId) return;
    await apiRequest(`/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/radius`, {
      method: 'PUT',
      body: JSON.stringify(radiusForm),
    });
    setRadiusForm((prev) => ({ ...prev, sharedSecret: '' }));
    await loadWorkspace(selectedTenantId);
    setNotice('Authentication & RADIUS configuration updated.');
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTenantId) return;
    await apiRequest(`/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/portal-branding`, {
      method: 'PUT',
      body: JSON.stringify(brandForm),
    });
    await loadWorkspace(selectedTenantId);
    setNotice('Captive portal branding and trial policy saved.');
  };

  return (
    <div className="space-y-6">
      {/* Header & Tenant Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Universal ISP SaaS platform</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Multi-tenant ISP management, RouterOS v6/v7 capability-aware onboarding, multi-gateway billing, and optional RADIUS.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {platform && (
            <select
              value={selectedTenantId}
              onChange={(e) => setSelectedTenantId(e.target.value)}
              className="field-input py-1.5 w-auto min-w-[210px] text-xs"
            >
              {platform.tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.businessName} ({t.status})
                </option>
              ))}
            </select>
          )}
          <LiquidButton variant="glass" size="sm" onClick={() => void loadPlatform()} disabled={loading}>
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </LiquidButton>
        </div>
      </div>

      {/* Mode Switch Tabs */}
      <div className="inline-flex flex-wrap items-center p-1 rounded-full liquid-pill-track gap-0.5">
        {([
          { id: 'platform', label: 'Platform Owner' },
          { id: 'workspace', label: 'ISP Workspace' },
          { id: 'wizard', label: '11-Step Router Wizard' },
          { id: 'gateways', label: 'Payments & RADIUS' },
          { id: 'branding', label: 'Portal Branding' },
        ] as Array<{ id: SaasTab; label: string }>).map((item) => (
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
        <div className="text-xs text-blue-700 dark:text-blue-300 bg-blue-500/10 rounded-2xl px-4 py-2.5 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* --- TAB 1: PLATFORM OWNER CONSOLE --- */}
      {tab === 'platform' && platform && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <LiquidCard className="p-5">
              <p className="text-xs text-[var(--text-muted)]">Registered ISPs</p>
              <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{platform.analytics.totalTenants}</p>
              <p className="text-[11px] text-[var(--text-muted)] mt-0.5">{platform.analytics.pendingTenants} pending approval</p>
            </LiquidCard>
            <LiquidCard className="p-5">
              <p className="text-xs text-[var(--text-muted)]">Platform MRR</p>
              <p className="mt-1 font-display text-2xl font-semibold font-mono-num">${platform.analytics.estimatedMrrUsd}</p>
              <p className="text-[11px] text-[var(--text-muted)] mt-0.5">{platform.analytics.activeTenants} active/trial</p>
            </LiquidCard>
            <LiquidCard className="p-5">
              <p className="text-xs text-[var(--text-muted)]">Connected routers</p>
              <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{platform.analytics.totalRouters}</p>
              <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                {platform.analytics.physicalRouters} physical · {platform.analytics.simulatedRouters} simulated
              </p>
            </LiquidCard>
            <LiquidCard className="p-5">
              <p className="text-xs text-[var(--text-muted)]">Total subscribers</p>
              <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{platform.analytics.totalCustomers}</p>
              <p className="text-[11px] text-[var(--text-muted)] mt-0.5">{platform.analytics.activeSessions} active sessions</p>
            </LiquidCard>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <LiquidCard className="lg:col-span-7 p-0 overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--glass-stroke)] flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  ISP tenants
                </h2>
              </div>
              <div className="divide-y divide-[var(--glass-stroke)] text-xs">
                {platform.tenants.map((t) => (
                  <div key={t.id} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-semibold flex items-center gap-2">
                        {t.businessName}
                        <span className="text-[10px] font-mono-num uppercase text-blue-600 dark:text-blue-400">
                          {t.environmentMode}
                        </span>
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {t.ownerEmail} · {t.defaultCurrency} · /{t.slug}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusText status={t.status === 'active' || t.status === 'trial' ? 'active' : t.status === 'suspended' ? 'suspended' : 'pending'} />
                      {t.status !== 'active' && (
                        <LiquidButton variant="primary" size="sm" onClick={() => void handleTenantStatus(t.id, 'active')}>
                          Activate
                        </LiquidButton>
                      )}
                      {t.status !== 'suspended' && (
                        <LiquidButton variant="glass" size="sm" onClick={() => void handleTenantStatus(t.id, 'suspended')}>
                          Suspend
                        </LiquidButton>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </LiquidCard>

            <LiquidCard className="lg:col-span-5 p-6">
              <h2 className="font-display text-sm font-semibold mb-3 flex items-center gap-2">
                <Plus className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Onboard new ISP business
              </h2>
              <form onSubmit={handleRegisterIsp} className="space-y-3 text-xs">
                <input
                  className="field-input"
                  placeholder="ISP business name"
                  required
                  value={newIsp.businessName}
                  onChange={(e) => setNewIsp({ ...newIsp, businessName: e.target.value })}
                />
                <input
                  className="field-input"
                  placeholder="Owner full name"
                  required
                  value={newIsp.ownerName}
                  onChange={(e) => setNewIsp({ ...newIsp, ownerName: e.target.value })}
                />
                <input
                  className="field-input"
                  type="email"
                  placeholder="Owner email"
                  required
                  value={newIsp.ownerEmail}
                  onChange={(e) => setNewIsp({ ...newIsp, ownerEmail: e.target.value })}
                />
                <div className="grid grid-cols-3 gap-2">
                  <input
                    className="field-input uppercase"
                    maxLength={2}
                    placeholder="KE"
                    value={newIsp.countryCode}
                    onChange={(e) => setNewIsp({ ...newIsp, countryCode: e.target.value.toUpperCase() })}
                  />
                  <input
                    className="field-input uppercase"
                    maxLength={3}
                    placeholder="KES"
                    value={newIsp.defaultCurrency}
                    onChange={(e) => setNewIsp({ ...newIsp, defaultCurrency: e.target.value.toUpperCase() })}
                  />
                  <input
                    className="field-input"
                    placeholder="UTC"
                    value={newIsp.timezone}
                    onChange={(e) => setNewIsp({ ...newIsp, timezone: e.target.value })}
                  />
                </div>
                <LiquidButton type="submit" variant="primary" className="w-full">
                  Register ISP tenant
                </LiquidButton>
              </form>
            </LiquidCard>
          </div>
        </div>
      )}

      {/* --- TAB 2: TENANT-SCOPED ISP WORKSPACE --- */}
      {tab === 'workspace' && workspace && (
        <div className="space-y-5">
          {workspace.tenant.environmentMode === 'simulated' && (
            <div className="rounded-2xl bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
              <Zap className="w-4 h-4 shrink-0" />
              <span>
                <strong>Simulated development tenant:</strong> Routers marked SIMULATED never touch physical MikroTik hardware.
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <LiquidCard className="p-5">
              <p className="text-xs text-[var(--text-muted)]">Customers</p>
              <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{workspace.analytics.totalCustomers}</p>
              <p className="text-[11px] text-[var(--text-muted)]">{workspace.analytics.activeCustomers} active · {workspace.analytics.expiredCustomers} expired</p>
            </LiquidCard>
            <LiquidCard className="p-5">
              <p className="text-xs text-[var(--text-muted)]">Routers online</p>
              <p className="mt-1 font-display text-2xl font-semibold font-mono-num">
                {workspace.analytics.onlineRouters} / {workspace.analytics.registeredRouters}
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">{workspace.analytics.offlineRouters} offline</p>
            </LiquidCard>
            <LiquidCard className="p-5">
              <p className="text-xs text-[var(--text-muted)]">Revenue (month)</p>
              <p className="mt-1 font-display text-2xl font-semibold font-mono-num">
                {workspace.tenant.defaultCurrency} {workspace.analytics.monthlyRevenue}
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">{workspace.analytics.pendingPayments} pending</p>
            </LiquidCard>
            <LiquidCard className="p-5">
              <p className="text-xs text-[var(--text-muted)]">Data used</p>
              <p className="mt-1 font-display text-2xl font-semibold font-mono-num">
                {(workspace.analytics.dataConsumptionMb / 1024).toFixed(2)} GB
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">{workspace.analytics.activeSessions} active sessions</p>
            </LiquidCard>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Routers */}
            <LiquidCard className="lg:col-span-7 p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                  <Router className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  Registered MikroTik routers
                </h2>
                <LiquidButton variant="primary" size="sm" onClick={() => setTab('wizard')}>
                  <Plus className="w-3.5 h-3.5" /> Add via wizard
                </LiquidButton>
              </div>
              <div className="space-y-2.5 text-xs">
                {workspace.routers.map((r) => (
                  <div key={r.id} className="rounded-2xl p-3.5 border border-[var(--glass-stroke)] flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-semibold flex items-center gap-2">
                        {r.name}
                        <span className={`text-[10px] font-mono-num uppercase ${r.routerMode === 'simulated' ? 'text-amber-600' : 'text-emerald-600'}`}>
                          {r.routerMode}
                        </span>
                      </p>
                      <p className="text-[11px] font-mono-num text-[var(--text-muted)]">
                        {r.host}:{r.apiPort} · ROS v{r.capabilities.routerOsMajor} · WAN {r.wanType.toUpperCase()} · {r.lanSubnet}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusText status={r.status === 'simulated_online' || r.status === 'online' ? 'online' : 'offline'} />
                      {r.routerMode === 'simulated' && r.status !== 'revoked' && (
                        <LiquidButton
                          variant="glass"
                          size="sm"
                          onClick={async () => {
                            await apiRequest(`/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/routers/${encodeURIComponent(r.id)}/simulate-link`, {
                              method: 'POST',
                              body: JSON.stringify({ online: r.status === 'offline' }),
                            });
                            await loadWorkspace(selectedTenantId);
                          }}
                        >
                          {r.status === 'offline' ? 'Reconnect' : 'Disconnect'}
                        </LiquidButton>
                      )}
                      {r.status !== 'revoked' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await apiRequest(`/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/routers/${encodeURIComponent(r.id)}/revoke`, { method: 'POST' });
                            await loadWorkspace(selectedTenantId);
                          }}
                          className="text-red-600 dark:text-red-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <WifiOff className="w-3 h-3" /> Revoke
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </LiquidCard>

            {/* Locations */}
            <LiquidCard className="lg:col-span-5 p-6 space-y-3">
              <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                <MapPin className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Locations
              </h2>
              <div className="space-y-2 text-xs">
                {workspace.analytics.topLocations.map((l) => (
                  <div key={l.locationId} className="rounded-xl p-3 bg-black/[0.03] dark:bg-white/[0.04] flex justify-between">
                    <div>
                      <p className="font-medium">{l.name}</p>
                      <p className="text-[11px] text-[var(--text-muted)]">{l.city} · {l.routersCount} routers</p>
                    </div>
                    <span className="font-mono-num text-[11px]">{l.activeSessions} sessions</span>
                  </div>
                ))}
              </div>
              <form onSubmit={handleAddLocation} className="pt-2 space-y-2 text-xs">
                <input className="field-input" required placeholder="New location name" value={newLoc.name} onChange={(e) => setNewLoc({ ...newLoc, name: e.target.value })} />
                <div className="grid grid-cols-2 gap-2">
                  <input className="field-input" placeholder="City" value={newLoc.city} onChange={(e) => setNewLoc({ ...newLoc, city: e.target.value })} />
                  <LiquidButton type="submit" variant="glass" size="sm">Add location</LiquidButton>
                </div>
              </form>
            </LiquidCard>
          </div>

          {/* Configurable Multi-Currency Packages */}
          <LiquidCard className="p-6 space-y-4">
            <h2 className="font-display text-sm font-semibold">Tenant internet packages (configurable currencies & limits)</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              {workspace.packages.map((p) => (
                <div key={p.id} className="rounded-2xl p-4 border border-[var(--glass-stroke)] space-y-2">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="font-semibold">{p.name}</p>
                      <p className="text-[11px] text-[var(--text-muted)] capitalize">{p.packageType} · {p.durationLabel}</p>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiRequest(`/api/saas/tenants/${encodeURIComponent(selectedTenantId)}/packages/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
                        await loadWorkspace(selectedTenantId);
                      }}
                      className="text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="font-display text-lg font-semibold font-mono-num">{p.currency} {p.price}</p>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    {p.downloadMbps}/{p.uploadMbps} Mbps · {p.dataCapMb > 0 ? `${(p.dataCapMb / 1024).toFixed(1)} GB cap` : 'Unlimited'}
                  </p>
                  <LiquidButton variant="glass" size="sm" className="w-full" onClick={() => void handleSimulatePayment(p.id)}>
                    Simulate paid activation
                  </LiquidButton>
                </div>
              ))}
            </div>
            <form onSubmit={handleAddPackage} className="grid grid-cols-2 sm:grid-cols-6 gap-2 pt-2 text-xs">
              <input className="field-input sm:col-span-2" required placeholder="Package name" value={newPkg.name} onChange={(e) => setNewPkg({ ...newPkg, name: e.target.value })} />
              <input className="field-input uppercase" placeholder="USD" maxLength={3} value={newPkg.currency} onChange={(e) => setNewPkg({ ...newPkg, currency: e.target.value.toUpperCase() })} />
              <input className="field-input font-mono-num" type="number" placeholder="Price" value={newPkg.price} onChange={(e) => setNewPkg({ ...newPkg, price: Number(e.target.value) })} />
              <input className="field-input" placeholder="Duration label" value={newPkg.durationLabel} onChange={(e) => setNewPkg({ ...newPkg, durationLabel: e.target.value })} />
              <LiquidButton type="submit" variant="primary" size="sm">Create</LiquidButton>
            </form>
          </LiquidCard>
        </div>
      )}

      {/* --- TAB 3: 11-STEP UNIVERSAL ROUTER DEPLOYMENT WIZARD --- */}
      {tab === 'wizard' && workspace && (
        <LiquidCard className="p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold">Router deployment wizard — Step {step} of 11</h2>
              <p className="text-xs text-[var(--text-muted)]">{WIZARD_STEPS[step - 1]}</p>
            </div>
            <div className="flex gap-1">
              {WIZARD_STEPS.map((_, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setStep(i + 1)}
                  className={`h-2 w-5 rounded-full cursor-pointer transition-colors ${i + 1 <= step ? 'bg-blue-600' : 'bg-black/10 dark:bg-white/15'}`}
                  aria-label={`Step ${i + 1}`}
                />
              ))}
            </div>
          </div>

          <div className="min-h-[160px] text-xs space-y-3">
            {step === 1 && <p>Selected ISP tenant: <strong>{workspace.tenant.businessName}</strong> ({workspace.tenant.slug})</p>}
            {step === 2 && (
              <label className="block space-y-1 max-w-sm">
                <span>Network location</span>
                <select className="field-input" value={wiz.locationId} onChange={(e) => setWiz({ ...wiz, locationId: e.target.value })}>
                  {workspace.locations.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.city})</option>)}
                </select>
              </label>
            )}
            {step === 3 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl">
                <input className="field-input" placeholder="Router label (e.g. Branch-North)" value={wiz.name} onChange={(e) => setWiz({ ...wiz, name: e.target.value })} />
                <select className="field-input" value={wiz.routerMode} onChange={(e) => setWiz({ ...wiz, routerMode: e.target.value as 'simulated' | 'physical' })}>
                  <option value="simulated">Simulated mode (safe dev sandbox)</option>
                  <option value="physical">Physical MikroTik (requires VPN/LAN)</option>
                </select>
                <input className="field-input font-mono-num" placeholder="Router VPN/LAN IP" value={wiz.host} onChange={(e) => setWiz({ ...wiz, host: e.target.value })} />
                <input className="field-input font-mono-num" type="number" placeholder="API port" value={wiz.apiPort} onChange={(e) => setWiz({ ...wiz, apiPort: Number(e.target.value) })} />
              </div>
            )}
            {step === 4 && (
              <div className="space-y-3 max-w-lg">
                <div className="flex items-center gap-3">
                  <select className="field-input w-44" value={wiz.routerOsMajor} onChange={(e) => setWiz({ ...wiz, routerOsMajor: Number(e.target.value) as 6 | 7 })}>
                    <option value={7}>RouterOS v7</option>
                    <option value={6}>RouterOS v6</option>
                  </select>
                  <LiquidButton variant="glass" size="sm" onClick={() => void handleDetectCaps()}>Detect capabilities</LiquidButton>
                </div>
                {detectedCaps && (
                  <p className="rounded-xl p-3 bg-blue-500/10 text-blue-700 dark:text-blue-300">
                    {detectedCaps.routerOsVersion} — REST API: {detectedCaps.supportsRestApi ? 'Supported' : 'Unavailable on v6'} · WireGuard: {detectedCaps.supportsWireguard ? 'Supported' : 'Unavailable on v6'}
                  </p>
                )}
              </div>
            )}
            {step === 5 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-lg">
                <select className="field-input" value={wiz.wanType} onChange={(e) => setWiz({ ...wiz, wanType: e.target.value as 'pppoe' | 'dhcp' | 'static' })}>
                  <option value="dhcp">DHCP Client</option>
                  <option value="pppoe">PPPoE</option>
                  <option value="static">Static IP</option>
                </select>
                <input className="field-input font-mono-num" placeholder="WAN interface" value={wiz.wanInterface} onChange={(e) => setWiz({ ...wiz, wanInterface: e.target.value })} />
              </div>
            )}
            {step === 6 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-lg">
                <input className="field-input font-mono-num" placeholder="LAN interface" value={wiz.lanInterface} onChange={(e) => setWiz({ ...wiz, lanInterface: e.target.value })} />
                <input className="field-input font-mono-num" placeholder="LAN subnet (e.g. 10.70.0.0/24)" value={wiz.lanSubnet} onChange={(e) => setWiz({ ...wiz, lanSubnet: e.target.value })} />
              </div>
            )}
            {step === 7 && (
              <div className="space-y-3 max-w-lg">
                <input className="field-input font-mono-num" placeholder="DHCP pool" value={wiz.dhcpPool} onChange={(e) => setWiz({ ...wiz, dhcpPool: e.target.value })} />
                <label className="flex items-center gap-2"><input type="checkbox" checked={wiz.natEnabled} onChange={(e) => setWiz({ ...wiz, natEnabled: e.target.checked })} /> Enable NAT masquerade</label>
              </div>
            )}
            {step === 8 && (
              <input className="field-input font-mono-num max-w-sm" placeholder="Hotspot interface" value={wiz.hotspotInterface} onChange={(e) => setWiz({ ...wiz, hotspotInterface: e.target.value })} />
            )}
            {step === 9 && (
              <div className="space-y-3 max-w-lg">
                <select className="field-input" value={wiz.authMode} onChange={(e) => setWiz({ ...wiz, authMode: e.target.value as 'native_hotspot' | 'radius' | 'hybrid' })}>
                  <option value="native_hotspot">Native MikroTik Hotspot (no RADIUS needed)</option>
                  <option value="radius">Central RADIUS</option>
                  <option value="hybrid">Hybrid</option>
                </select>
                {wiz.routerOsMajor === 7 && (
                  <label className="flex items-center gap-2"><input type="checkbox" checked={wiz.wireguardEnabled} onChange={(e) => setWiz({ ...wiz, wireguardEnabled: e.target.checked })} /> Enable WireGuard VPN management tunnel</label>
                )}
              </div>
            )}
            {step === 10 && (
              <p className="text-[var(--text-secondary)]">
                Ready to validate <strong>{wiz.name || 'New Router'}</strong> ({wiz.routerMode}) at <span className="font-mono-num">{wiz.host}:{wiz.apiPort}</span> via {wiz.protocol.toUpperCase()}. Pre-change backup is generated automatically before activation.
              </p>
            )}
            {step === 11 && (
              <div className="rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] p-4 space-y-1 font-mono-num text-[11px]">
                <p>Mode: {wiz.routerMode.toUpperCase()} · RouterOS v{wiz.routerOsMajor}</p>
                <p>WAN: {wiz.wanType.toUpperCase()} on {wiz.wanInterface}</p>
                <p>LAN: {wiz.lanSubnet} on {wiz.lanInterface} · Pool {wiz.dhcpPool}</p>
                <p>Hotspot: {wiz.hotspotInterface} · Auth: {wiz.authMode}</p>
              </div>
            )}
          </div>

          <div className="flex justify-between pt-3 border-t border-[var(--glass-stroke)]">
            <LiquidButton variant="glass" size="sm" disabled={step === 1} onClick={() => setStep((s) => Math.max(1, s - 1))}>Back</LiquidButton>
            {step < 11 ? (
              <LiquidButton variant="primary" size="sm" onClick={() => setStep((s) => Math.min(11, s + 1))}>Continue</LiquidButton>
            ) : (
              <LiquidButton variant="primary" size="sm" disabled={!wiz.name.trim()} onClick={() => void handleFinishWizard()}>
                Activate router with backup
              </LiquidButton>
            )}
          </div>
        </LiquidCard>
      )}

      {/* --- TAB 4: MULTI-GATEWAY PAYMENTS & OPTIONAL RADIUS --- */}
      {tab === 'gateways' && workspace && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <LiquidCard className="lg:col-span-6 p-6 space-y-4">
            <h2 className="font-display text-sm font-semibold flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              Per-tenant payment providers
            </h2>
            <form onSubmit={handleSaveGateway} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <select className="field-input" value={gwForm.provider} onChange={(e) => setGwForm({ ...gwForm, provider: e.target.value as 'mpesa_daraja' | 'paystack' | 'flutterwave' | 'manual' })}>
                  <option value="mpesa_daraja">Safaricom M-Pesa</option>
                  <option value="paystack">Paystack</option>
                  <option value="flutterwave">Flutterwave</option>
                  <option value="manual">Manual Recording</option>
                </select>
                <select className="field-input" value={gwForm.environment} onChange={(e) => setGwForm({ ...gwForm, environment: e.target.value as 'sandbox' | 'production' })}>
                  <option value="sandbox">Sandbox</option>
                  <option value="production">Production</option>
                </select>
              </div>
              <input className="field-input uppercase" maxLength={3} placeholder="Currency (e.g. KES, USD, NGN)" value={gwForm.currency} onChange={(e) => setGwForm({ ...gwForm, currency: e.target.value.toUpperCase() })} />
              <input className="field-input" type="password" placeholder="Provider API secret (encrypted server-side)" value={gwForm.apiKey} onChange={(e) => setGwForm({ ...gwForm, apiKey: e.target.value })} />
              <input className="field-input" type="password" placeholder="Webhook HMAC signing secret" value={gwForm.callbackSecret} onChange={(e) => setGwForm({ ...gwForm, callbackSecret: e.target.value })} />
              <label className="flex items-center gap-2"><input type="checkbox" checked={gwForm.enabled} onChange={(e) => setGwForm({ ...gwForm, enabled: e.target.checked })} /> Enable provider for this ISP</label>
              <LiquidButton type="submit" variant="primary" size="sm">Save encrypted credentials</LiquidButton>
            </form>
            <div className="text-[11px] text-[var(--text-muted)] pt-2 border-t border-[var(--glass-stroke)]">
              Reconciliation: {workspace.reconciliation.currency} {workspace.reconciliation.netVolume} net ({workspace.reconciliation.totalCompleted} paid, {workspace.reconciliation.totalRefunded} refunded).
            </div>
          </LiquidCard>

          <LiquidCard className="lg:col-span-6 p-6 space-y-4">
            <h2 className="font-display text-sm font-semibold flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              Optional central RADIUS authentication
            </h2>
            <form onSubmit={handleSaveRadius} className="space-y-3 text-xs">
              <select className="field-input" value={radiusForm.authMode} onChange={(e) => setRadiusForm({ ...radiusForm, authMode: e.target.value as 'native_hotspot' | 'radius' | 'hybrid' })}>
                <option value="native_hotspot">Native MikroTik Hotspot</option>
                <option value="radius">Central RADIUS</option>
                <option value="hybrid">Hybrid</option>
              </select>
              <input className="field-input font-mono-num" placeholder="RADIUS server host/IP" value={radiusForm.serverHost} onChange={(e) => setRadiusForm({ ...radiusForm, serverHost: e.target.value })} />
              <div className="grid grid-cols-3 gap-2">
                <input className="field-input font-mono-num" type="number" placeholder="Auth 1812" value={radiusForm.authPort} onChange={(e) => setRadiusForm({ ...radiusForm, authPort: Number(e.target.value) })} />
                <input className="field-input font-mono-num" type="number" placeholder="Acct 1813" value={radiusForm.acctPort} onChange={(e) => setRadiusForm({ ...radiusForm, acctPort: Number(e.target.value) })} />
                <input className="field-input font-mono-num" type="number" placeholder="CoA 3799" value={radiusForm.coaPort} onChange={(e) => setRadiusForm({ ...radiusForm, coaPort: Number(e.target.value) })} />
              </div>
              <input className="field-input" type="password" placeholder="Shared secret (encrypted)" value={radiusForm.sharedSecret} onChange={(e) => setRadiusForm({ ...radiusForm, sharedSecret: e.target.value })} />
              <label className="flex items-center gap-2"><input type="checkbox" checked={radiusForm.enabled} onChange={(e) => setRadiusForm({ ...radiusForm, enabled: e.target.checked })} /> Enable RADIUS integration</label>
              <LiquidButton type="submit" variant="primary" size="sm">Save auth policy</LiquidButton>
            </form>
          </LiquidCard>
        </div>
      )}

      {/* --- TAB 5: CUSTOMIZABLE PORTAL BRANDING --- */}
      {tab === 'branding' && workspace && (
        <LiquidCard className="p-6 max-w-2xl space-y-4">
          <h2 className="font-display text-sm font-semibold flex items-center gap-2">
            <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            Tenant captive portal branding & trial rules
          </h2>
          <form onSubmit={handleSaveBranding} className="space-y-3 text-xs">
            <input className="field-input" placeholder="ISP display name" value={brandForm.businessName} onChange={(e) => setBrandForm({ ...brandForm, businessName: e.target.value })} />
            <input className="field-input" placeholder="Welcome headline" value={brandForm.welcomeHeadline} onChange={(e) => setBrandForm({ ...brandForm, welcomeHeadline: e.target.value })} />
            <input className="field-input" placeholder="Welcome subtext" value={brandForm.welcomeSubtext} onChange={(e) => setBrandForm({ ...brandForm, welcomeSubtext: e.target.value })} />
            <div className="grid grid-cols-3 gap-2">
              <input className="field-input font-mono-num" placeholder="#2563eb" value={brandForm.primaryColor} onChange={(e) => setBrandForm({ ...brandForm, primaryColor: e.target.value })} />
              <input className="field-input font-mono-num" type="number" placeholder="Trial min" value={brandForm.trialDurationMinutes} onChange={(e) => setBrandForm({ ...brandForm, trialDurationMinutes: Number(e.target.value) })} />
              <input className="field-input font-mono-num" type="number" placeholder="Cooldown h" value={brandForm.trialCooldownHours} onChange={(e) => setBrandForm({ ...brandForm, trialCooldownHours: Number(e.target.value) })} />
            </div>
            <label className="flex items-center gap-2"><input type="checkbox" checked={brandForm.trialEnabled} onChange={(e) => setBrandForm({ ...brandForm, trialEnabled: e.target.checked })} /> Enable free trial for this ISP</label>
            <LiquidButton type="submit" variant="primary" size="sm">Save branding</LiquidButton>
          </form>
        </LiquidCard>
      )}
    </div>
  );
}
