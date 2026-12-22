import React, { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion, MotionConfig } from 'framer-motion';
import {
  Activity,
  BarChart3,
  ChevronDown,
  CreditCard,
  ExternalLink,
  FileText,
  Layers,
  LifeBuoy,
  LogOut,
  Menu,
  Moon,
  Network,
  Plus,
  Router,
  Settings,
  Shield,
  Sun,
  Users,
  Wallet,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, BOOTSTRAP_ADMIN_EMAIL, googleProvider } from './lib/firebase.ts';
import { apiRequest, downloadAuthenticatedCsv, setCustomerMemoryToken } from './lib/apiClient.ts';
import {
  createActivityLog,
  createCustomer,
  createPayment,
  createStaffMember,
  deleteCustomer,
  deletePackage,
  deleteStaffMember,
  fetchActivityLogs,
  fetchCustomers,
  fetchPackages,
  fetchPayments,
  fetchRouterConfigs,
  fetchStaffMembers,
  fetchSubscriptions,
  fetchTickets,
  savePackage,
  saveRouterConfig,
  seedStarterIspData,
  updateCustomer,
  updateTicket,
} from './lib/ispStore.ts';
import {
  AmbientLiquidBackdrop,
  ErrorBoundary,
  LIQUID_SPRING,
  LiquidButton,
} from './components/LiquidPrimitives.tsx';
import { DashboardHome } from './components/admin/DashboardHome.tsx';
import { CustomersView } from './components/admin/CustomersView.tsx';
import { BillingAndPackagesView } from './components/admin/BillingAndPackagesView.tsx';
import { NetworkMikrotikView } from './components/admin/NetworkMikrotikView.tsx';
import { OperationsViews } from './components/admin/OperationsViews.tsx';
import { HotspotAdminView } from './components/admin/HotspotAdminView.tsx';
import { SaasPlatformView } from './components/admin/SaasPlatformView.tsx';
import { HotspotPortal } from './components/hotspot/HotspotPortal.tsx';
import { CustomerPortal } from './components/client/CustomerPortal.tsx';
import { PublicAuthPages } from './components/auth/PublicAuthPages.tsx';
import { getInitials } from './lib/validation.ts';
import type {
  ActivityLog,
  AdminSection,
  Customer,
  InternetPackage,
  MikrotikStatusPayload,
  Payment,
  RouterConfig,
  StaffMember,
  Subscription,
  SupportTicket,
} from './types/isp.ts';

const PRIMARY_NAV: Array<{ id: AdminSection; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'customers', label: 'Customers' },
  { id: 'billing', label: 'Billing' },
  { id: 'network', label: 'Network' },
];

const MORE_NAV: Array<{ id: AdminSection; label: string; icon: React.ReactNode }> = [
  { id: 'subscriptions', label: 'Subscriptions', icon: <Layers className="w-4 h-4" /> },
  { id: 'payments', label: 'Payments', icon: <CreditCard className="w-4 h-4" /> },
  { id: 'mikrotik', label: 'MikroTik Router', icon: <Router className="w-4 h-4" /> },
  { id: 'bandwidth', label: 'Bandwidth', icon: <Activity className="w-4 h-4" /> },
  { id: 'hotspot', label: 'Hotspot & Trial', icon: <Zap className="w-4 h-4" /> },
  { id: 'packages', label: 'Packages', icon: <Wallet className="w-4 h-4" /> },
  { id: 'reports', label: 'Reports', icon: <FileText className="w-4 h-4" /> },
  { id: 'tickets', label: 'Support Tickets', icon: <LifeBuoy className="w-4 h-4" /> },
  { id: 'staff', label: 'Staff & Permissions', icon: <Shield className="w-4 h-4" /> },
  { id: 'saas', label: 'SaaS Platform', icon: <Layers className="w-4 h-4" /> },
  { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
];

const ALL_NAV_MOBILE: Array<{ id: AdminSection; label: string; icon: React.ReactNode }> = [
  { id: 'dashboard', label: 'Dashboard', icon: <BarChart3 className="w-4 h-4" /> },
  { id: 'customers', label: 'Customers', icon: <Users className="w-4 h-4" /> },
  { id: 'billing', label: 'Billing', icon: <Wallet className="w-4 h-4" /> },
  { id: 'network', label: 'Network', icon: <Network className="w-4 h-4" /> },
  ...MORE_NAV,
];

function getInitialDarkMode(): boolean {
  try {
    return localStorage.getItem('fleitexlink-theme') === 'dark';
  } catch {
    return false;
  }
}

export default function App() {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname || '/');
  const [darkMode, setDarkMode] = useState<boolean>(getInitialDarkMode);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [authError, setAuthError] = useState('');
  const [toast, setToast] = useState<{ text: string; tone?: 'info' | 'error' } | null>(null);

  const [section, setSection] = useState<AdminSection>('dashboard');
  const [moreOpen, setMoreOpen] = useState(false);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [packages, setPackages] = useState<InternetPackage[]>([]);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [routerConfigs, setRouterConfigs] = useState<RouterConfig[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [mikrotik, setMikrotik] = useState<MikrotikStatusPayload | null>(null);
  const [mpesaStatus, setMpesaStatus] = useState<{ configured: boolean; environment: string } | null>(null);

  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [quickAddCustomer, setQuickAddCustomer] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [seeding, setSeeding] = useState(false);

  const showToast = useCallback((text: string, tone: 'info' | 'error' = 'info') => {
    setToast({ text, tone });
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  const navigatePath = useCallback((nextPath: string) => {
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
    setPathname(nextPath);
  }, []);

  useEffect(() => {
    const onPop = () => setPathname(window.location.pathname || '/');
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem('fleitexlink-theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage quota errors
    }
  }, [darkMode]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsub;
  }, []);

  const isHotspotRoute = pathname.startsWith('/hotspot');
  const isClientRoute = pathname.startsWith('/client');
  const isPublicAuthRoute =
    pathname === '/register' || pathname === '/login' || pathname === '/forgot-password';
  const isAdminUser = Boolean(
    user && user.emailVerified && (user.email || '').toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase()
  );

  const loadAllAdminData = useCallback(async () => {
    if (!auth.currentUser) return;
    setLoadingData(true);
    try {
      const [custs, pkgs, subs, pays, rcs, tkts, actLogs, stf] = await Promise.all([
        fetchCustomers(),
        fetchPackages(),
        fetchSubscriptions(),
        fetchPayments(),
        fetchRouterConfigs(),
        fetchTickets(),
        fetchActivityLogs(),
        fetchStaffMembers(),
      ]);
      setCustomers(custs);
      setPackages(pkgs);
      setSubscriptions(subs);
      setPayments(pays);
      setRouterConfigs(rcs);
      setTickets(tkts);
      setLogs(actLogs);
      setStaff(stf);

      const [mkStatus, mpStatus] = await Promise.all([
        apiRequest<MikrotikStatusPayload>('/api/mikrotik/status').catch(() => null),
        apiRequest<{ configured: boolean; environment: string }>('/api/mpesa/status').catch(() => null),
      ]);
      if (mkStatus) setMikrotik(mkStatus);
      if (mpStatus) setMpesaStatus(mpStatus);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not load workspace data.', 'error');
    } finally {
      setLoadingData(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (authReady && isAdminUser && !isClientRoute && !isHotspotRoute) {
      setCustomerMemoryToken(null);
      void loadAllAdminData();
    }
  }, [authReady, isAdminUser, isClientRoute, isHotspotRoute, loadAllAdminData]);

  // Public Wi-Fi Hotspot Captive Portal (/hotspot)
  if (isHotspotRoute) {
    return (
      <MotionConfig reducedMotion="user">
        <ErrorBoundary>
          <HotspotPortal
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onNavigatePath={navigatePath}
          />
        </ErrorBoundary>
      </MotionConfig>
    );
  }

  // Separate Customer Portal route (/client, /client/login, /client/dashboard)
  if (isClientRoute) {
    return (
      <MotionConfig reducedMotion="user">
        <ErrorBoundary>
          <CustomerPortal
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onNavigatePath={navigatePath}
            initialSubPath={pathname}
          />
        </ErrorBoundary>
      </MotionConfig>
    );
  }

  // Public ISP Registration / Login / Forgot-Password routes
  if (isPublicAuthRoute) {
    const authMode =
      pathname === '/register' ? 'register' : pathname === '/forgot-password' ? 'forgot-password' : 'login';
    return (
      <MotionConfig reducedMotion="user">
        <ErrorBoundary>
          <PublicAuthPages
            mode={authMode}
            darkMode={darkMode}
            onToggleDarkMode={() => setDarkMode((d) => !d)}
            onNavigatePath={navigatePath}
          />
        </ErrorBoundary>
      </MotionConfig>
    );
  }

  const handleAdminGoogleSignIn = async () => {
    setAuthError('');
    try {
      setCustomerMemoryToken(null);
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    }
  };

  const handleSignOut = async () => {
    await signOut(auth).catch(() => undefined);
    setCustomers([]);
    setPackages([]);
    setPayments([]);
    setLogs([]);
    setAvatarOpen(false);
  };

  const handleSeedStarterData = async () => {
    setSeeding(true);
    try {
      await seedStarterIspData();
      await loadAllAdminData();
      showToast('Starter ISP dataset loaded.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not populate sample data.', 'error');
    } finally {
      setSeeding(false);
    }
  };

  // Show sleek Liquid Glass Admin Auth Gate if not signed in as admin
  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <div className="liquid-card rounded-full px-6 py-3 text-xs font-medium">Loading fleitexLink...</div>
      </div>
    );
  }

  if (!user || !isAdminUser) {
    return (
      <MotionConfig reducedMotion="user">
        <ErrorBoundary>
          <div className="min-h-screen flex items-center justify-center p-4 sm:p-8 relative overflow-hidden">
            <AmbientLiquidBackdrop />

            <motion.div
              initial={{ opacity: 0, y: 18, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={LIQUID_SPRING}
              className="liquid-shell w-full max-w-md rounded-[32px] p-8 space-y-6 text-center"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-full bg-[#2563eb] text-white flex items-center justify-center shadow-md">
                    <Wifi className="w-4 h-4" />
                  </div>
                  <span className="font-display font-bold text-lg tracking-tight">fleitexLink</span>
                </div>
                <LiquidButton variant="ghost" size="icon" onClick={() => setDarkMode((d) => !d)} aria-label="Toggle theme">
                  {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                </LiquidButton>
              </div>

              <div className="text-left space-y-2">
                <h1 className="font-display text-2xl font-semibold tracking-tight">
                  ISP command workspace
                </h1>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  Sign in with your administrator Google account to manage JTL fiber distribution, MikroTik hAP lite queues, subscribers, and M-Pesa billing.
                </p>
              </div>

              {user && !isAdminUser && (
                <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-500/10 rounded-2xl p-3 text-left">
                  Signed in as <span className="font-medium">{user.email}</span>. Administrator routes require{' '}
                  <span className="font-mono-num">{BOOTSTRAP_ADMIN_EMAIL}</span>. Customers can use the separate portal below.
                </div>
              )}

              {authError && (
                <p className="text-xs text-red-600 dark:text-red-400 bg-red-500/10 rounded-2xl p-3">{authError}</p>
              )}

              <div className="space-y-2.5">
                <LiquidButton variant="primary" className="w-full" onClick={() => void handleAdminGoogleSignIn()}>
                  Sign in as Administrator
                </LiquidButton>
                <LiquidButton variant="glass" className="w-full" onClick={() => navigatePath('/hotspot')}>
                  <Zap className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  Public Wi-Fi Captive Portal (/hotspot)
                </LiquidButton>
                <LiquidButton variant="ghost" className="w-full" onClick={() => navigatePath('/client/login')}>
                  <ExternalLink className="w-4 h-4" />
                  Customer Portal (/client)
                </LiquidButton>
                <div className="flex items-center justify-center gap-4 pt-1 text-xs text-[var(--text-muted)]">
                  <button
                    type="button"
                    onClick={() => navigatePath('/register')}
                    className="hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Register ISP (/register)
                  </button>
                  <span>·</span>
                  <button
                    type="button"
                    onClick={() => navigatePath('/login')}
                    className="hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    Operator Login (/login)
                  </button>
                </div>
                {user && (
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] pt-2 cursor-pointer"
                  >
                    Sign out of {user.email}
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        </ErrorBoundary>
      </MotionConfig>
    );
  }

  const isMoreActive = MORE_NAV.some((item) => item.id === section);

  return (
    <MotionConfig reducedMotion="user">
      <ErrorBoundary>
        <div className="min-h-screen p-2.5 sm:p-5 lg:p-6 relative overflow-x-clip">
          <AmbientLiquidBackdrop />

        {/* Large Rounded Liquid Glass Workspace Sheet (Reference Video 1) */}
        <div className="max-w-[1440px] mx-auto liquid-shell rounded-[30px] sm:rounded-[36px] px-4 sm:px-7 py-5 min-h-[calc(100vh-3rem)] flex flex-col">
          {/* Minimal 1-Row Floating Top Navigation Bar */}
          <header className="relative z-40 flex items-center justify-between gap-4 sm:gap-8 mb-6">
            {/* Zone 1: Brand Wordmark */}
            <button
              type="button"
              onClick={() => setSection('dashboard')}
              className="flex items-center gap-2.5 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none"
            >
              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#2563eb] to-[#0ea5e9] text-white flex items-center justify-center shadow-[0_6px_16px_-4px_rgba(37,99,235,0.55)]">
                <Wifi className="w-4 h-4" />
              </div>
              <span className="font-display text-[17px] font-bold tracking-tight text-[var(--text-primary)] whitespace-nowrap shrink-0">
                fleitexLink
              </span>
            </button>

            {/* Zone 2: Floating Refractive Pill Navigation (Reference Video 2 Lens) */}
            <nav className="hidden lg:flex items-center gap-1 p-1 rounded-full liquid-pill-track relative">
              {PRIMARY_NAV.map((item) => {
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSection(item.id);
                      setMoreOpen(false);
                    }}
                    className={`relative px-4 py-1.5 text-[13px] font-medium rounded-full whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      active
                        ? 'text-white dark:text-[#10141c]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="topNavLens"
                        transition={LIQUID_SPRING}
                        className="absolute inset-0 rounded-full liquid-lens-active"
                      />
                    )}
                    <span className="relative z-10">{item.label}</span>
                  </button>
                );
              })}

              {/* Frosted More Popover for remaining admin modules */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMoreOpen((o) => !o)}
                  className={`relative inline-flex items-center gap-1 px-4 py-1.5 text-[13px] font-medium rounded-full whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    isMoreActive
                      ? 'text-white dark:text-[#10141c]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {isMoreActive && (
                    <motion.span
                      layoutId="topNavLens"
                      transition={LIQUID_SPRING}
                      className="absolute inset-0 rounded-full liquid-lens-active"
                    />
                  )}
                  <span className="relative z-10">
                    {isMoreActive ? MORE_NAV.find((m) => m.id === section)?.label : 'More'}
                  </span>
                  <ChevronDown className={`relative z-10 w-3.5 h-3.5 transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
                </button>

                <AnimatePresence>
                  {moreOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 8, scale: 0.94 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 6, scale: 0.94 }}
                      transition={LIQUID_SPRING}
                      className="liquid-popover absolute right-0 top-12 w-56 rounded-[24px] p-2 z-50"
                    >
                      {MORE_NAV.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setSection(item.id);
                            setMoreOpen(false);
                          }}
                          className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-2xl text-xs font-medium cursor-pointer transition-colors ${
                            section === item.id
                              ? 'bg-blue-600 text-white'
                              : 'text-[var(--text-primary)] hover:bg-black/5 dark:hover:bg-white/10'
                          }`}
                        >
                          {item.icon}
                          <span>{item.label}</span>
                        </button>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </nav>

            {/* Zone 3: Primary Action Icons matching Reference Video 1 */}
            <div className="flex items-center gap-2 shrink-0 relative">
              <LiquidButton
                variant="dark"
                size="icon"
                className="w-9 h-9"
                onClick={() => {
                  setSection('customers');
                  setQuickAddCustomer(true);
                }}
                aria-label="Quick add customer"
                title="Add customer"
              >
                <Plus className="w-4 h-4" />
              </LiquidButton>

              <LiquidButton
                variant="glass"
                size="icon"
                className="w-9 h-9"
                onClick={() => setDarkMode((d) => !d)}
                aria-label="Toggle light and dark mode"
                title="Toggle theme"
              >
                {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </LiquidButton>

              <button
                type="button"
                onClick={() => setAvatarOpen((o) => !o)}
                className="w-9 h-9 rounded-full bg-gradient-to-br from-slate-800 to-slate-600 dark:from-white dark:to-slate-200 text-white dark:text-slate-900 font-display font-semibold text-xs flex items-center justify-center shadow-md cursor-pointer shrink-0"
                aria-label="Account menu"
              >
                {getInitials(user.displayName || user.email || 'AD')}
              </button>

              <LiquidButton
                variant="glass"
                size="icon"
                className="w-9 h-9 lg:hidden"
                onClick={() => setMobileMenuOpen((o) => !o)}
                aria-label="Open navigation menu"
              >
                {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
              </LiquidButton>

              <AnimatePresence>
                {avatarOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.94 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 6, scale: 0.94 }}
                    transition={LIQUID_SPRING}
                    className="liquid-popover absolute right-0 top-12 w-60 rounded-[24px] p-3 z-50 space-y-2"
                  >
                    <div className="px-2 pb-2 border-b border-[var(--glass-stroke)]">
                      <p className="text-xs font-semibold truncate">{user.displayName || 'Administrator'}</p>
                      <p className="text-[11px] text-[var(--text-muted)] truncate">{user.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setAvatarOpen(false);
                        navigatePath('/hotspot');
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    >
                      <Zap className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      Captive Portal (/hotspot)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAvatarOpen(false);
                        navigatePath('/client');
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Customer Portal (/client)
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSignOut()}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs text-red-600 dark:text-red-400 hover:bg-red-500/10 cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign out
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </header>

          {/* Mobile Slide-Down Liquid Navigation Drawer */}
          <AnimatePresence>
            {mobileMenuOpen && (
              <motion.nav
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                transition={LIQUID_SPRING}
                className="lg:hidden overflow-hidden mb-5"
              >
                <div className="liquid-popover rounded-[24px] p-2.5 grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {ALL_NAV_MOBILE.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSection(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`flex items-center gap-2 px-3 py-2 rounded-2xl text-xs font-medium cursor-pointer ${
                        section === item.id
                          ? 'bg-[#10141c] text-white dark:bg-white dark:text-[#10141c]'
                          : 'text-[var(--text-secondary)] hover:bg-black/5 dark:hover:bg-white/10'
                      }`}
                    >
                      {item.icon}
                      <span className="truncate">{item.label}</span>
                    </button>
                  ))}
                </div>
              </motion.nav>
            )}
          </AnimatePresence>

          {/* Main View Canvas with Spring Section Transitions */}
          <main className="flex-1">
            {loadingData && customers.length === 0 && packages.length === 0 ? (
              <div className="py-20 text-center text-sm text-[var(--text-muted)]">
                Syncing ISP workspace...
              </div>
            ) : (
              <AnimatePresence mode="wait">
                <motion.div
                  key={section}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                >
                  {section === 'dashboard' && (
                    <DashboardHome
                      customers={customers}
                      payments={payments}
                      logs={logs}
                      mikrotik={mikrotik}
                      darkMode={darkMode}
                      onNavigate={setSection}
                      onSelectCustomer={(c) => {
                        setSelectedCustomer(c);
                        setSection('customers');
                      }}
                      onOpenAddCustomer={() => {
                        setSection('customers');
                        setQuickAddCustomer(true);
                      }}
                      onSeedStarterData={handleSeedStarterData}
                      seeding={seeding}
                    />
                  )}

                  {section === 'customers' && (
                    <CustomersView
                      customers={customers}
                      packages={packages}
                      payments={payments}
                      selectedCustomer={selectedCustomer}
                      onSelectCustomer={setSelectedCustomer}
                      onOpenModalExternal={quickAddCustomer}
                      onCloseModalExternal={() => setQuickAddCustomer(false)}
                      onCreateCustomer={async (payload) => {
                        const id = await createCustomer(payload);
                        await apiRequest('/api/mikrotik/queue/apply', {
                          method: 'POST',
                          body: JSON.stringify({
                            customerId: id,
                            customerName: payload.fullName,
                            targetIp: payload.ipAddress || '192.168.88.100',
                            downloadMbps: payload.downloadMbps || 10,
                            uploadMbps: payload.uploadMbps || 5,
                            enabled: payload.status === 'active',
                          }),
                        }).catch(() => undefined);
                        await createActivityLog({
                          type: 'activation',
                          title: 'Subscriber registered',
                          description: `${payload.fullName} added on ${payload.packageName}.`,
                          severity: 'success',
                          customerId: id,
                        });
                        await loadAllAdminData();
                        showToast(`Registered ${payload.fullName}.`);
                      }}
                      onUpdateCustomer={async (id, patch, applyQueue) => {
                        await updateCustomer(id, patch);
                        const existing = customers.find((c) => c.id === id);
                        if (applyQueue && existing) {
                          const merged = { ...existing, ...patch };
                          await apiRequest('/api/mikrotik/queue/apply', {
                            method: 'POST',
                            body: JSON.stringify({
                              customerId: id,
                              customerName: merged.fullName,
                              targetIp: merged.ipAddress || '192.168.88.100',
                              downloadMbps: merged.downloadMbps || 10,
                              uploadMbps: merged.uploadMbps || 5,
                              enabled: merged.status === 'active',
                            }),
                          }).catch(() => undefined);
                          if (patch.status) {
                            await createActivityLog({
                              type: patch.status === 'active' ? 'activation' : 'disconnection',
                              title: `Subscriber ${patch.status}`,
                              description: `${merged.fullName} (${merged.accountNumber}) set to ${patch.status}.`,
                              severity: patch.status === 'active' ? 'success' : 'warning',
                              customerId: id,
                            });
                          }
                        }
                        await loadAllAdminData();
                        if (selectedCustomer?.id === id) {
                          setSelectedCustomer((prev) => (prev ? { ...prev, ...patch } : prev));
                        }
                        showToast('Customer updated and MikroTik queue synced.');
                      }}
                      onDeleteCustomer={async (id) => {
                        await deleteCustomer(id);
                        setSelectedCustomer(null);
                        await loadAllAdminData();
                        showToast('Customer removed.');
                      }}
                      onProvisionPortalLogin={async (customer, password) => {
                        await apiRequest('/api/auth/customer/provision', {
                          method: 'POST',
                          body: JSON.stringify({
                            customerId: customer.id,
                            accountNumber: customer.accountNumber,
                            phone: customer.phone,
                            fullName: customer.fullName,
                            email: customer.email || '',
                            password,
                          }),
                        });
                        showToast(`Portal password saved for ${customer.accountNumber}.`);
                      }}
                    />
                  )}

                  {(section === 'packages' || section === 'billing' || section === 'payments' || section === 'subscriptions') && (
                    <BillingAndPackagesView
                      mode={section}
                      packages={packages}
                      customers={customers}
                      payments={payments}
                      subscriptions={subscriptions}
                      onSavePackage={async (pkg, existingId) => {
                        await savePackage(pkg, existingId);
                        await createActivityLog({
                          type: 'package',
                          title: existingId ? 'Package updated' : 'Package created',
                          description: `${pkg.name} (${pkg.downloadMbps}/${pkg.uploadMbps} Mbps · KES ${pkg.priceKes}).`,
                          severity: 'info',
                        });
                        await loadAllAdminData();
                        showToast(existingId ? 'Package updated.' : 'Package created.');
                      }}
                      onDeletePackage={async (id) => {
                        await deletePackage(id);
                        await loadAllAdminData();
                        showToast('Package deleted.');
                      }}
                      onRecordPayment={async ({ customer, amountKes, method, phone, reference, triggerStkPush }) => {
                        let receipt = '';
                        let status: Payment['status'] = 'completed';
                        let msg = `Recorded KES ${amountKes.toLocaleString()} for ${customer.fullName}.`;

                        if (method === 'mpesa' && triggerStkPush) {
                          const stk = await apiRequest<{
                            mode: string;
                            checkoutRequestId: string;
                            customerMessage: string;
                          }>('/api/mpesa/stkpush', {
                            method: 'POST',
                            body: JSON.stringify({
                              phone,
                              amountKes,
                              accountNumber: customer.accountNumber,
                              description: reference || 'WiFi Renewal',
                            }),
                          });
                          receipt = stk.checkoutRequestId;
                          status = stk.mode === 'live' ? 'pending' : 'pending';
                          msg = stk.customerMessage;
                        }

                        await createPayment({
                          customerId: customer.id,
                          customerName: customer.fullName,
                          accountNumber: customer.accountNumber,
                          phone,
                          amountKes,
                          mpesaReceipt: receipt,
                          method,
                          status,
                          reference,
                          authUid: customer.authUid || '',
                        });

                        if (status === 'completed') {
                          const nextBalance = Math.max(0, customer.balanceKes - amountKes);
                          const nextExpiry = new Date(Date.now() + 30 * 86400_000).toISOString();
                          await updateCustomer(customer.id, {
                            balanceKes: nextBalance,
                            status: 'active',
                            expiryDate: nextExpiry,
                          });
                        }

                        await createActivityLog({
                          type: 'payment',
                          title: method === 'mpesa' ? 'M-Pesa payment initiated' : 'Payment recorded',
                          description: `${customer.fullName} · KES ${amountKes.toLocaleString()} (${status}).`,
                          severity: status === 'completed' ? 'success' : 'info',
                          customerId: customer.id,
                        });

                        await loadAllAdminData();
                        showToast(msg);
                        return msg;
                      }}
                    />
                  )}

                  {(section === 'network' || section === 'mikrotik' || section === 'bandwidth') && (
                    <NetworkMikrotikView
                      mode={section}
                      mikrotik={mikrotik}
                      routerConfig={routerConfigs[0] || null}
                      customers={customers}
                      darkMode={darkMode}
                      onRefreshStatus={async () => {
                        const fresh = await apiRequest<MikrotikStatusPayload>('/api/mikrotik/status');
                        setMikrotik(fresh);
                        showToast('Router telemetry refreshed.');
                      }}
                      onTestConnection={async (payload) => {
                        const result = await apiRequest<{
                          connected: boolean;
                          latencyMs: number | null;
                          message: string;
                        }>('/api/mikrotik/test-connection', {
                          method: 'POST',
                          body: JSON.stringify(payload),
                        });
                        await saveRouterConfig(
                          {
                            name: payload.name,
                            host: payload.host,
                            apiPort: payload.apiPort,
                            protocol: payload.protocol,
                            username: payload.username,
                            location: payload.location,
                            wanInterface: 'ether1-JTL',
                            uplinkProvider: 'JTL (Jamii Telecommunications)',
                            status: result.connected ? 'online' : 'unverified',
                          },
                          routerConfigs[0]?.id
                        );
                        await createActivityLog({
                          type: 'router',
                          title: result.connected ? 'MikroTik connected' : 'MikroTik probe standby',
                          description: result.message,
                          severity: result.connected ? 'success' : 'warning',
                        });
                        await loadAllAdminData();
                        return result;
                      }}
                      onExportCsv={async (iface) => {
                        await downloadAuthenticatedCsv(
                          `/api/mikrotik/bandwidth/export?interface=${encodeURIComponent(iface)}`,
                          `fleitexlink-${iface}.csv`
                        );
                        showToast(`Exported ${iface} CSV log.`);
                      }}
                    />
                  )}

                  {section === 'hotspot' && (
                    <HotspotAdminView
                      packages={packages}
                      onOpenPortal={() => navigatePath('/hotspot')}
                    />
                  )}

                  {section === 'saas' && <SaasPlatformView />}

                  {(section === 'reports' || section === 'tickets' || section === 'staff' || section === 'settings') && (
                    <OperationsViews
                      mode={section}
                      logs={logs}
                      payments={payments}
                      customers={customers}
                      tickets={tickets}
                      staff={staff}
                      darkMode={darkMode}
                      mpesaStatus={mpesaStatus}
                      onToggleDarkMode={() => setDarkMode((d) => !d)}
                      onReplyTicket={async (id, status, reply, priority, category) => {
                        await updateTicket(id, { status, reply, priority, category });
                        await loadAllAdminData();
                        showToast('Support ticket updated.');
                      }}
                      onCreateStaff={async (data) => {
                        await createStaffMember(data);
                        await loadAllAdminData();
                        showToast('Staff member added.');
                      }}
                      onDeleteStaff={async (id) => {
                        await deleteStaffMember(id);
                        await loadAllAdminData();
                        showToast('Staff member removed.');
                      }}
                      onSeedStarterData={handleSeedStarterData}
                      onOpenCustomerPortal={() => navigatePath('/client')}
                      onExportBandwidthCsv={async () => {
                        await downloadAuthenticatedCsv('/api/mikrotik/bandwidth/export?interface=all', 'fleitexlink-bandwidth-all.csv');
                        showToast('Downloaded full bandwidth CSV log.');
                      }}
                    />
                  )}
                </motion.div>
              </AnimatePresence>
            )}
          </main>
        </div>

        {/* Floating Liquid Glass Toast */}
        <AnimatePresence>
          {toast && (
            <motion.div
              initial={{ opacity: 0, y: 20, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.95 }}
              transition={LIQUID_SPRING}
              className={`fixed bottom-5 right-5 z-50 liquid-popover rounded-full px-5 py-2.5 text-xs font-medium ${
                toast.tone === 'error' ? 'text-red-600 dark:text-red-400' : 'text-[var(--text-primary)]'
              }`}
            >
              {toast.text}
            </motion.div>
          )}
        </AnimatePresence>
        </div>
      </ErrorBoundary>
    </MotionConfig>
  );
}
