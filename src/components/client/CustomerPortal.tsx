import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  Bell,
  CheckCircle2,
  KeyRound,
  LifeBuoy,
  LogOut,
  Moon,
  Send,
  Smartphone,
  Sun,
  Wifi,
} from 'lucide-react';
import { signInWithPopup, signOut } from 'firebase/auth';
import { auth, googleProvider } from '../../lib/firebase.ts';
import { apiRequest, setCustomerMemoryToken } from '../../lib/apiClient.ts';
import {
  createTicket,
  fetchMyCustomerRecord,
  fetchNotifications,
  fetchPackages,
  fetchPayments,
  fetchTickets,
  markNotificationRead,
} from '../../lib/ispStore.ts';
import {
  LIQUID_SPRING,
  LiquidButton,
  LiquidCard,
  LiquidModal,
  StatusText,
} from '../LiquidPrimitives.tsx';
import { formatKes, formatShortDate, isValidKenyanPhone, normalizeKenyanPhone } from '../../lib/validation.ts';
import type {
  Customer,
  InternetPackage,
  Payment,
  ServiceNotification,
  SupportTicket,
} from '../../types/isp.ts';

interface CustomerSessionInfo {
  userId: string;
  fullName: string;
  accountNumber?: string;
  phone?: string;
  email?: string;
  provider: 'firebase' | 'customer_password';
}

interface CustomerPortalProps {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onNavigatePath: (path: string) => void;
  initialSubPath: string;
}

type PortalTab = 'overview' | 'packages' | 'payments' | 'usage' | 'support' | 'security';

const TAB_TO_PATH: Record<PortalTab, string> = {
  overview: '/client/dashboard',
  packages: '/client/packages',
  payments: '/client/payments',
  usage: '/client/usage',
  support: '/client/support',
  security: '/client/profile',
};

const PATH_TO_TAB: Record<string, PortalTab> = {
  '/client/dashboard': 'overview',
  '/client/packages': 'packages',
  '/client/payments': 'payments',
  '/client/usage': 'usage',
  '/client/support': 'support',
  '/client/profile': 'security',
};

const PROTECTED_CLIENT_PATHS = new Set(Object.keys(PATH_TO_TAB));

export function CustomerPortal({
  darkMode,
  onToggleDarkMode,
  onNavigatePath,
  initialSubPath,
}: CustomerPortalProps) {
  const [session, setSession] = useState<CustomerSessionInfo | null>(null);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [busy, setBusy] = useState(false);

  const [customer, setCustomer] = useState<Customer | null>(null);
  const [packages, setPackages] = useState<InternetPackage[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [notifications, setNotifications] = useState<ServiceNotification[]>([]);
  const [activeTab, setActiveTab] = useState<PortalTab>(() => PATH_TO_TAB[initialSubPath] || 'overview');

  const [payModal, setPayModal] = useState(false);
  const [payPhone, setPayPhone] = useState('');
  const [payAmount, setPayAmount] = useState(2200);
  const [payMessage, setPayMessage] = useState('');
  const [payError, setPayError] = useState('');

  const [ticketForm, setTicketForm] = useState({ subject: '', message: '', category: 'connectivity' as SupportTicket['category'] });
  const [ticketNotice, setTicketNotice] = useState('');

  const [pwdForm, setPwdForm] = useState({ currentPassword: '', newPassword: '' });
  const [pwdNotice, setPwdNotice] = useState('');

  useEffect(() => {
    const normalizedPath = initialSubPath.replace(/\/+$/, '') || '/client';
    if (!session) {
      if (PROTECTED_CLIENT_PATHS.has(normalizedPath)) {
        onNavigatePath('/client/login');
      }
      return;
    }
    if (normalizedPath === '/client' || normalizedPath === '/client/login') {
      setActiveTab('overview');
      onNavigatePath('/client/dashboard');
      return;
    }
    const matchedTab = PATH_TO_TAB[normalizedPath];
    if (matchedTab) {
      setActiveTab(matchedTab);
    }
  }, [initialSubPath, session, onNavigatePath]);

  const loadPortalData = async (info: CustomerSessionInfo) => {
    if (info.provider === 'firebase' && auth.currentUser) {
      const uid = auth.currentUser.uid;
      const [cust, pkgs, pays, tkts, notifs] = await Promise.all([
        fetchMyCustomerRecord(uid).catch(() => null),
        fetchPackages(true).catch(() => []),
        fetchPayments(uid).catch(() => []),
        fetchTickets(uid).catch(() => []),
        fetchNotifications(uid).catch(() => []),
      ]);
      setCustomer(cust);
      setPackages(pkgs);
      setPayments(pays);
      setTickets(tkts);
      setNotifications(notifs);
      if (cust) {
        setPayPhone(cust.phone);
        setPayAmount(cust.balanceKes > 0 ? cust.balanceKes : cust.monthlyAmountKes);
      }
    }
  };

  const handleCredentialLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setBusy(true);
    try {
      const res = await apiRequest<{
        token: string;
        session: {
          userId: string;
          fullName: string;
          accountNumber?: string;
          phone?: string;
          email?: string;
        };
      }>('/api/auth/customer/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password }),
      });
      setCustomerMemoryToken(res.token);
      const nextSession: CustomerSessionInfo = {
        ...res.session,
        provider: 'customer_password',
      };
      setSession(nextSession);
      setPayPhone(res.session.phone || '');
      setPassword('');
      onNavigatePath('/client/dashboard');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleLogin = async () => {
    setAuthError('');
    setBusy(true);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      setCustomerMemoryToken(null);
      const info: CustomerSessionInfo = {
        userId: cred.user.uid,
        fullName: cred.user.displayName || cred.user.email || 'Subscriber',
        email: cred.user.email || '',
        provider: 'firebase',
      };
      setSession(info);
      await loadPortalData(info);
      onNavigatePath('/client/dashboard');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout errors
    }
    setCustomerMemoryToken(null);
    if (auth.currentUser) {
      await signOut(auth).catch(() => undefined);
    }
    setSession(null);
    setCustomer(null);
    onNavigatePath('/client/login');
  };

  const handleStkRenew = async (e: React.FormEvent) => {
    e.preventDefault();
    setPayError('');
    setPayMessage('');
    if (!isValidKenyanPhone(payPhone)) {
      setPayError('Enter a valid Kenyan phone number (07/01/+254/254).');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ customerMessage: string }>('/api/mpesa/stkpush', {
        method: 'POST',
        body: JSON.stringify({
          phone: normalizeKenyanPhone(payPhone),
          amountKes: payAmount,
          accountNumber: customer?.accountNumber || session?.accountNumber || 'SUBSCRIBER',
          description: 'WiFi Renewal',
        }),
      });
      setPayMessage(res.customerMessage);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'Payment request failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleTicketSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ticketForm.subject.trim() || !ticketForm.message.trim()) return;
    setTicketNotice('');
    setBusy(true);
    try {
      if (auth.currentUser) {
        await createTicket({
          customerId: customer?.id || session?.userId || '',
          customerName: customer?.fullName || session?.fullName || 'Customer',
          authUid: auth.currentUser.uid,
          subject: ticketForm.subject.trim(),
          message: ticketForm.message.trim(),
          category: ticketForm.category,
          priority: 'normal',
          status: 'open',
        });
        const next = await fetchTickets(auth.currentUser.uid);
        setTickets(next);
      }
      setTicketForm({ subject: '', message: '', category: 'connectivity' });
      setTicketNotice('Support ticket submitted. Our team will reply shortly.');
    } catch (err) {
      setTicketNotice(err instanceof Error ? err.message : 'Unable to submit ticket.');
    } finally {
      setBusy(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/customer/change-password', {
        method: 'POST',
        body: JSON.stringify(pwdForm),
      });
      setPwdNotice(res.message);
      setPwdForm({ currentPassword: '', newPassword: '' });
    } catch (err) {
      setPwdNotice(err instanceof Error ? err.message : 'Password change failed.');
    } finally {
      setBusy(false);
    }
  };

  const requestPackageChange = async (pkg: InternetPackage) => {
    setTicketNotice('');
    if (!auth.currentUser) {
      setTicketNotice(`Package change requested: ${pkg.name}. Sign in with Google or contact support to finalize.`);
      return;
    }
    try {
      await createTicket({
        customerId: customer?.id || '',
        customerName: customer?.fullName || session?.fullName || 'Customer',
        authUid: auth.currentUser.uid,
        subject: `Package change request: ${pkg.name}`,
        message: `Please switch my internet service to ${pkg.name} (${pkg.downloadMbps}/${pkg.uploadMbps} Mbps at ${formatKes(pkg.priceKes)}).`,
        category: 'package_change',
        priority: 'normal',
        status: 'open',
      });
      setActiveTab('support');
      onNavigatePath('/client/support');
      setTicketNotice(`Requested switch to ${pkg.name}.`);
      setTickets(await fetchTickets(auth.currentUser.uid));
    } catch (err) {
      setTicketNotice(err instanceof Error ? err.message : 'Could not send package request.');
    }
  };

  // Unauthenticated Customer Login Screen (/client/login)
  if (!session) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 sm:p-8 relative overflow-hidden">
        <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
          <div className="ambient-orb-a absolute -top-24 left-12 w-96 h-96 rounded-full bg-blue-500/20 blur-[90px]" />
          <div className="ambient-orb-b absolute bottom-0 right-12 w-[420px] h-[420px] rounded-full bg-sky-400/18 blur-[100px]" />
        </div>

        <motion.div
          initial={{ opacity: 0, y: 18, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={LIQUID_SPRING}
          className="liquid-shell w-full max-w-md rounded-[32px] p-7 sm:p-8 space-y-6"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-full bg-[#2563eb] text-white flex items-center justify-center shadow-md">
                <Wifi className="w-4 h-4" />
              </div>
              <span className="font-display font-bold text-lg tracking-tight">fleitexLink</span>
            </div>
            <LiquidButton variant="ghost" size="icon" onClick={onToggleDarkMode} aria-label="Toggle theme">
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </LiquidButton>
          </div>

          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">Customer portal</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              Sign in to view your Wi-Fi package, renew with M-Pesa, or reach support.
            </p>
          </div>

          {authError && (
            <p className="text-xs text-red-600 dark:text-red-400 px-3.5 py-2.5 rounded-2xl bg-red-500/10">
              {authError}
            </p>
          )}

          <form onSubmit={handleCredentialLogin} className="space-y-3.5">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Account number or phone</span>
              <input
                type="text"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                className="field-input font-mono-num"
                placeholder="STL-0101-K1 or 0712345678"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Password</span>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="field-input"
                placeholder="Enter your portal password"
              />
            </label>
            <LiquidButton type="submit" variant="primary" className="w-full" disabled={busy}>
              {busy ? 'Signing in...' : 'Sign in to account'}
            </LiquidButton>
          </form>

          <div className="relative flex items-center justify-center">
            <span className="h-px w-full bg-[var(--glass-stroke)]" />
            <span className="absolute px-3 text-[11px] text-[var(--text-muted)] bg-transparent backdrop-blur-sm">
              or
            </span>
          </div>

          <LiquidButton variant="glass" className="w-full" onClick={() => void handleGoogleLogin()} disabled={busy}>
            Continue with Google
          </LiquidButton>

          <div className="pt-2 flex items-center justify-center">
            <button
              type="button"
              onClick={() => onNavigatePath('/')}
              className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Administrator sign-in
            </button>
          </div>
        </motion.div>
      </div>
    );
  }

  // Authenticated Customer Dashboard (/client/dashboard)
  return (
    <div className="min-h-screen p-3 sm:p-6 relative">
      <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="ambient-orb-a absolute -top-24 left-12 w-96 h-96 rounded-full bg-blue-500/18 blur-[100px]" />
        <div className="ambient-orb-b absolute bottom-0 right-12 w-[420px] h-[420px] rounded-full bg-sky-400/16 blur-[100px]" />
      </div>

      <div className="max-w-6xl mx-auto liquid-shell rounded-[32px] p-5 sm:p-7 space-y-6">
        {/* Minimal Customer Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[var(--glass-stroke)]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full bg-[#2563eb] text-white flex items-center justify-center shadow-md">
              <Wifi className="w-4 h-4" />
            </div>
            <span className="font-display font-bold text-lg tracking-tight">fleitexLink</span>
          </div>

          <nav className="flex items-center gap-1 p-1 rounded-full liquid-pill-track overflow-x-auto">
            {(
              [
                { id: 'overview', label: 'Overview' },
                { id: 'packages', label: 'Packages' },
                { id: 'payments', label: 'Payments' },
                { id: 'usage', label: 'Usage' },
                { id: 'support', label: 'Support' },
                { id: 'security', label: 'Profile' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  onNavigatePath(TAB_TO_PATH[tab.id]);
                }}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-full whitespace-nowrap cursor-pointer transition-colors ${
                  activeTab === tab.id
                    ? 'bg-[#10141c] text-white dark:bg-white dark:text-[#10141c]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <LiquidButton variant="ghost" size="icon" onClick={onToggleDarkMode} aria-label="Toggle theme">
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </LiquidButton>
            <LiquidButton variant="glass" size="sm" onClick={() => void handleLogout()}>
              <LogOut className="w-3.5 h-3.5" />
              Sign out
            </LiquidButton>
          </div>
        </header>

        {activeTab === 'overview' && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-semibold tracking-tight">
                  Hello, {customer?.fullName || session.fullName}
                </h1>
                <p className="text-xs text-[var(--text-secondary)] font-mono-num mt-0.5">
                  Account: {customer?.accountNumber || session.accountNumber || 'Linked via Google'}
                </p>
              </div>
              <LiquidButton variant="primary" onClick={() => { setPayError(''); setPayMessage(''); setPayModal(true); }}>
                <Smartphone className="w-4 h-4" />
                Pay / Renew with M-Pesa
              </LiquidButton>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <LiquidCard className="p-5">
                <p className="text-xs text-[var(--text-muted)]">Connection status</p>
                <div className="mt-2">
                  <StatusText status={customer?.status || 'active'} />
                </div>
                <p className="text-[11px] font-mono-num text-[var(--text-muted)] mt-1">
                  {customer?.ipAddress || 'Assigned automatically'}
                </p>
              </LiquidCard>
              <LiquidCard className="p-5">
                <p className="text-xs text-[var(--text-muted)]">Current package</p>
                <p className="mt-1.5 font-display text-lg font-semibold">
                  {customer?.packageName || 'Home Broadband'}
                </p>
                <p className="text-[11px] font-mono-num text-[var(--text-muted)] mt-0.5">
                  {customer?.downloadMbps || 10} / {customer?.uploadMbps || 5} Mbps
                </p>
              </LiquidCard>
              <LiquidCard className="p-5">
                <p className="text-xs text-[var(--text-muted)]">Subscription expiry</p>
                <p className="mt-1.5 font-mono-num text-lg font-semibold">
                  {formatShortDate(customer?.expiryDate)}
                </p>
              </LiquidCard>
              <LiquidCard className="p-5">
                <p className="text-xs text-[var(--text-muted)]">Outstanding balance</p>
                <p className="mt-1.5 font-mono-num text-lg font-semibold">
                  {formatKes(customer?.balanceKes ?? 0)}
                </p>
              </LiquidCard>
            </div>

            {/* Notifications */}
            <LiquidCard className="p-5">
              <h2 className="font-display text-sm font-semibold mb-3 flex items-center gap-2">
                <Bell className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Service notifications
              </h2>
              {notifications.length > 0 ? (
                <div className="space-y-2">
                  {notifications.map((n) => (
                    <div
                      key={n.id}
                      className="flex items-start justify-between gap-3 p-3 rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] text-xs"
                    >
                      <div>
                        <p className="font-semibold">{n.title}</p>
                        <p className="text-[var(--text-secondary)] mt-0.5">{n.message}</p>
                      </div>
                      {!n.read && (
                        <button
                          type="button"
                          onClick={async () => {
                            await markNotificationRead(n.id);
                            setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
                          }}
                          className="text-blue-600 dark:text-blue-400 whitespace-nowrap cursor-pointer"
                        >
                          Mark read
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-muted)]">No active service alerts for your account.</p>
              )}
            </LiquidCard>
          </div>
        )}

        {activeTab === 'packages' && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {packages.map((pkg) => (
              <LiquidCard key={pkg.id} className="p-5 flex flex-col justify-between">
                <div>
                  <h3 className="font-display text-base font-semibold">{pkg.name}</h3>
                  <p className="mt-2 font-mono-num text-2xl font-semibold">{formatKes(pkg.priceKes)}</p>
                  <p className="text-xs text-[var(--text-muted)] mt-1">
                    {pkg.downloadMbps} Mbps down · {pkg.uploadMbps} Mbps up
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] mt-3">{pkg.description}</p>
                </div>
                <div className="mt-5">
                  <LiquidButton variant="glass" size="sm" className="w-full" onClick={() => void requestPackageChange(pkg)}>
                    Request this plan
                  </LiquidButton>
                </div>
              </LiquidCard>
            ))}
            {packages.length === 0 && (
              <p className="text-sm text-[var(--text-muted)] col-span-full py-10 text-center">
                Available packages appear here once linked by your ISP administrator.
              </p>
            )}
          </div>
        )}

        {activeTab === 'payments' && (
          <LiquidCard className="p-0 overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--glass-stroke)] flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold">Payment history</h2>
              <LiquidButton variant="primary" size="sm" onClick={() => setPayModal(true)}>
                Renew with M-Pesa
              </LiquidButton>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--glass-stroke)] text-[var(--text-muted)]">
                    <th className="py-3 px-5">Receipt</th>
                    <th className="py-3 px-4">Date</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--glass-stroke)]">
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td className="py-3 px-5 font-mono-num">{p.mpesaReceipt || p.reference || p.method.toUpperCase()}</td>
                      <td className="py-3 px-4 font-mono-num">{formatShortDate(p.createdAt)}</td>
                      <td className="py-3 px-4"><StatusText status={p.status} /></td>
                      <td className="py-3 px-5 text-right font-mono-num font-semibold">{formatKes(p.amountKes)}</td>
                    </tr>
                  ))}
                  {payments.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-[var(--text-muted)]">No payments recorded yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </LiquidCard>
        )}

        {activeTab === 'usage' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <LiquidCard className="p-5">
                <p className="text-xs text-[var(--text-muted)]">Allocated bandwidth</p>
                <p className="mt-1.5 font-mono-num text-xl font-semibold">
                  {customer?.downloadMbps ?? '—'} / {customer?.uploadMbps ?? '—'} Mbps
                </p>
                <p className="text-[11px] text-[var(--text-muted)] mt-1">Download / Upload profile</p>
              </LiquidCard>
              <LiquidCard className="p-5">
                <p className="text-xs text-[var(--text-muted)]">Connection status</p>
                <div className="mt-2">
                  <StatusText status={customer?.status || 'active'} />
                </div>
                <p className="text-[11px] font-mono-num text-[var(--text-muted)] mt-1">
                  IP: {customer?.ipAddress || 'Assigned on connect'}
                </p>
              </LiquidCard>
              <LiquidCard className="p-5">
                <p className="text-xs text-[var(--text-muted)]">Current billing cycle</p>
                <p className="mt-1.5 font-mono-num text-xl font-semibold">
                  {formatShortDate(customer?.expiryDate)}
                </p>
                <p className="text-[11px] text-[var(--text-muted)] mt-1">Next renewal due date</p>
              </LiquidCard>
            </div>
            <LiquidCard className="p-5">
              <h2 className="font-display text-sm font-semibold">Usage telemetry</h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1.5">
                Live byte counters and per-session traffic graphs populate automatically once your ISP links this account to a connected MikroTik Hotspot, PPPoE, or RADIUS accounting session.
              </p>
            </LiquidCard>
          </div>
        )}

        {activeTab === 'support' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <LiquidCard className="p-5">
              <h2 className="font-display text-sm font-semibold mb-3 flex items-center gap-2">
                <LifeBuoy className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Submit support ticket
              </h2>
              {ticketNotice && <p className="text-xs text-blue-600 dark:text-blue-400 mb-3">{ticketNotice}</p>}
              <form onSubmit={handleTicketSubmit} className="space-y-3">
                <select
                  value={ticketForm.category}
                  onChange={(e) => setTicketForm({ ...ticketForm, category: e.target.value as SupportTicket['category'] })}
                  className="field-input"
                >
                  <option value="connectivity">Connectivity issue</option>
                  <option value="billing">Billing question</option>
                  <option value="package_change">Upgrade / downgrade plan</option>
                  <option value="hardware">Router hardware</option>
                </select>
                <input
                  type="text"
                  required
                  placeholder="Subject"
                  value={ticketForm.subject}
                  onChange={(e) => setTicketForm({ ...ticketForm, subject: e.target.value })}
                  className="field-input"
                />
                <textarea
                  rows={4}
                  required
                  placeholder="Describe your issue or request..."
                  value={ticketForm.message}
                  onChange={(e) => setTicketForm({ ...ticketForm, message: e.target.value })}
                  className="field-input"
                />
                <LiquidButton type="submit" variant="primary" disabled={busy}>
                  <Send className="w-3.5 h-3.5" />
                  Submit ticket
                </LiquidButton>
              </form>
            </LiquidCard>

            <LiquidCard className="p-5 space-y-3">
              <h2 className="font-display text-sm font-semibold">Your tickets</h2>
              {tickets.map((t) => (
                <div key={t.id} className="p-3.5 rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{t.subject}</span>
                    <StatusText status={t.status} />
                  </div>
                  <p className="text-[var(--text-secondary)]">{t.message}</p>
                  {t.reply && (
                    <p className="pt-2 mt-2 border-t border-[var(--glass-stroke)] text-blue-600 dark:text-blue-400">
                      Support reply: {t.reply}
                    </p>
                  )}
                </div>
              ))}
              {tickets.length === 0 && (
                <p className="text-xs text-[var(--text-muted)]">No tickets submitted yet.</p>
              )}
            </LiquidCard>
          </div>
        )}

        {activeTab === 'security' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <LiquidCard className="p-6 space-y-3">
              <h2 className="font-display text-sm font-semibold">Subscriber profile</h2>
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between gap-2 py-1.5 border-b border-[var(--glass-stroke)]">
                  <dt className="text-[var(--text-muted)]">Full name</dt>
                  <dd className="font-medium">{customer?.fullName || session.fullName}</dd>
                </div>
                <div className="flex justify-between gap-2 py-1.5 border-b border-[var(--glass-stroke)]">
                  <dt className="text-[var(--text-muted)]">Account number</dt>
                  <dd className="font-mono-num font-medium">{customer?.accountNumber || session.accountNumber || 'Linked via Google'}</dd>
                </div>
                <div className="flex justify-between gap-2 py-1.5 border-b border-[var(--glass-stroke)]">
                  <dt className="text-[var(--text-muted)]">Phone</dt>
                  <dd className="font-mono-num">{customer?.phone || session.phone || 'Not set'}</dd>
                </div>
                <div className="flex justify-between gap-2 py-1.5">
                  <dt className="text-[var(--text-muted)]">Email</dt>
                  <dd>{customer?.email || session.email || 'Not set'}</dd>
                </div>
              </dl>
            </LiquidCard>

            <LiquidCard className="p-6 space-y-4">
              <h2 className="font-display text-sm font-semibold flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Change account password
              </h2>
              {session.provider === 'firebase' ? (
                <p className="text-xs text-[var(--text-secondary)]">
                  You are signed in with Google. Password management is handled through your Google account.
                </p>
              ) : (
                <form onSubmit={handlePasswordChange} className="space-y-3">
                  <input
                    type="password"
                    required
                    placeholder="Current password"
                    value={pwdForm.currentPassword}
                    onChange={(e) => setPwdForm({ ...pwdForm, currentPassword: e.target.value })}
                    className="field-input"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    placeholder="New password (min 8 chars)"
                    value={pwdForm.newPassword}
                    onChange={(e) => setPwdForm({ ...pwdForm, newPassword: e.target.value })}
                    className="field-input"
                  />
                  {pwdNotice && <p className="text-xs text-blue-600 dark:text-blue-400">{pwdNotice}</p>}
                  <LiquidButton type="submit" variant="primary" disabled={busy}>
                    Update password
                  </LiquidButton>
                </form>
              )}
            </LiquidCard>
          </div>
        )}
      </div>

      <LiquidModal
        open={payModal}
        onClose={() => setPayModal(false)}
        title="Renew Wi-Fi via M-Pesa"
        subtitle="Enter your Safaricom M-Pesa phone number to receive an STK Push prompt."
      >
        <form onSubmit={handleStkRenew} className="space-y-4">
          {payError && <p className="text-xs text-red-600 dark:text-red-400 px-3 py-2 rounded-xl bg-red-500/10">{payError}</p>}
          {payMessage && (
            <p className="text-xs text-emerald-700 dark:text-emerald-300 px-3 py-2 rounded-xl bg-emerald-500/10 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {payMessage}
            </p>
          )}
          <input
            type="text"
            required
            placeholder="0712345678"
            value={payPhone}
            onChange={(e) => setPayPhone(e.target.value)}
            className="field-input font-mono-num"
          />
          <input
            type="number"
            min={1}
            required
            value={payAmount}
            onChange={(e) => setPayAmount(Number(e.target.value))}
            className="field-input font-mono-num"
          />
          <div className="flex justify-end gap-2">
            <LiquidButton type="button" variant="ghost" onClick={() => setPayModal(false)}>Cancel</LiquidButton>
            <LiquidButton type="submit" variant="primary" disabled={busy}>
              <Send className="w-3.5 h-3.5" />
              Send STK prompt
            </LiquidButton>
          </div>
        </form>
      </LiquidModal>
    </div>
  );
}
