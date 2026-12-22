import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, CheckCircle2, KeyRound, Mail, Moon, ShieldCheck, Sun, Wifi } from 'lucide-react';
import { apiRequest, setCustomerMemoryToken } from '../../lib/apiClient.ts';
import { LIQUID_SPRING, LiquidButton } from '../LiquidPrimitives.tsx';

interface PublicAuthPagesProps {
  mode: 'register' | 'login' | 'forgot-password';
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onNavigatePath: (path: string) => void;
  onAuthenticated?: (session: {
    userId: string;
    email: string;
    fullName: string;
    role: string;
    tenantId: string | null;
    emailVerified: boolean;
  }) => void;
}

export function PublicAuthPages({
  mode,
  darkMode,
  onToggleDarkMode,
  onNavigatePath,
  onAuthenticated,
}: PublicAuthPagesProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Register state
  const [reg, setReg] = useState({
    businessName: '',
    ownerEmail: '',
    ownerName: '',
    phone: '',
    countryCode: 'KE',
    defaultCurrency: 'KES',
    password: '',
  });
  const [verifyToken, setVerifyToken] = useState('');

  // Login state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loggedInUser, setLoggedInUser] = useState<{
    fullName: string;
    email: string;
    role: string;
    tenantId: string | null;
    emailVerified: boolean;
  } | null>(null);

  // Forgot / Reset state
  const [resetEmail, setResetEmail] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [resetStep, setResetStep] = useState<'request' | 'confirm'>('request');

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{
        tenant: { id: string; businessName: string; slug: string };
        devVerificationToken?: string;
      }>('/api/saas/auth/register', {
        method: 'POST',
        body: JSON.stringify(reg),
      });
      if (res.devVerificationToken) {
        setVerifyToken(res.devVerificationToken);
      }
      setNotice(
        `Registered "${res.tenant.businessName}" on a trial plan. Verify your email before enabling production payments or sensitive actions.`
      );
      setReg({ businessName: '', ownerEmail: '', ownerName: '', phone: '', countryCode: 'KE', defaultCurrency: 'KES', password: '' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete registration.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await apiRequest('/api/saas/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: verifyToken }),
      });
      setNotice('Email verified successfully. You can now sign in with full ISP administrator access.');
      setVerifyToken('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Email verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{
        token: string;
        session: {
          userId: string;
          email: string;
          fullName: string;
          role: string;
          tenantId: string | null;
          emailVerified: boolean;
        };
      }>('/api/saas/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: loginEmail, password: loginPassword }),
      });
      // Token kept strictly in JS memory — never stored in localStorage
      setCustomerMemoryToken(res.token);
      setLoggedInUser(res.session);
      setLoginPassword('');
      onAuthenticated?.(res.session);
      setNotice(`Signed in as ${res.session.fullName} (${res.session.role}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid credentials.');
    } finally {
      setBusy(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{ message: string; devResetToken?: string }>('/api/saas/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: resetEmail }),
      });
      if (res.devResetToken) setResetToken(res.devResetToken);
      setNotice(res.message);
      setResetStep('confirm');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not request password reset.');
    } finally {
      setBusy(false);
    }
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/saas/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: resetToken, newPassword }),
      });
      setNotice(res.message);
      setNewPassword('');
      setResetToken('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 sm:p-8 relative overflow-hidden">
      <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="ambient-orb-a absolute -top-24 left-12 w-96 h-96 rounded-full bg-blue-500/20 blur-[90px]" />
        <div className="ambient-orb-b absolute bottom-0 right-12 w-[420px] h-[420px] rounded-full bg-sky-400/18 blur-[100px]" />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={LIQUID_SPRING}
        className="liquid-shell w-full max-w-md rounded-[32px] p-7 sm:p-8 space-y-5"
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

        {/* Route Switcher */}
        <div className="flex items-center gap-1 p-1 rounded-full liquid-pill-track text-xs">
          {(
            [
              { id: 'login', path: '/login', label: 'Sign in' },
              { id: 'register', path: '/register', label: 'Register ISP' },
              { id: 'forgot-password', path: '/forgot-password', label: 'Reset' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setError('');
                setNotice('');
                onNavigatePath(item.path);
              }}
              className={`flex-1 py-1.5 px-3 rounded-full font-medium cursor-pointer transition-colors ${
                mode === item.id
                  ? 'bg-[#10141c] text-white dark:bg-white dark:text-[#10141c]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {error && (
          <p className="text-xs text-red-600 dark:text-red-400 px-3.5 py-2.5 rounded-2xl bg-red-500/10">{error}</p>
        )}
        {notice && (
          <p className="text-xs text-emerald-700 dark:text-emerald-300 px-3.5 py-2.5 rounded-2xl bg-emerald-500/10 flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{notice}</span>
          </p>
        )}

        {mode === 'register' && (
          <div className="space-y-4">
            <div>
              <h1 className="font-display text-xl font-semibold tracking-tight">Register your ISP business</h1>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                Creates an isolated tenant workspace with an ISP administrator account on a trial plan.
              </p>
            </div>
            <form onSubmit={handleRegister} className="space-y-3 text-xs">
              <input
                className="field-input"
                required
                placeholder="Business name"
                value={reg.businessName}
                onChange={(e) => setReg({ ...reg, businessName: e.target.value })}
              />
              <input
                className="field-input"
                required
                placeholder="Administrator full name"
                value={reg.ownerName}
                onChange={(e) => setReg({ ...reg, ownerName: e.target.value })}
              />
              <input
                className="field-input"
                required
                type="email"
                placeholder="Business email"
                value={reg.ownerEmail}
                onChange={(e) => setReg({ ...reg, ownerEmail: e.target.value })}
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  className="field-input"
                  required
                  placeholder="Phone number"
                  value={reg.phone}
                  onChange={(e) => setReg({ ...reg, phone: e.target.value })}
                />
                <input
                  className="field-input uppercase"
                  required
                  maxLength={2}
                  placeholder="Country (KE)"
                  value={reg.countryCode}
                  onChange={(e) => setReg({ ...reg, countryCode: e.target.value.toUpperCase() })}
                />
              </div>
              <input
                className="field-input"
                required
                type="password"
                minLength={8}
                placeholder="Password (min 8 characters)"
                value={reg.password}
                onChange={(e) => setReg({ ...reg, password: e.target.value })}
              />
              <LiquidButton type="submit" variant="primary" className="w-full" disabled={busy}>
                {busy ? 'Creating workspace...' : 'Create ISP Account'}
              </LiquidButton>
            </form>

            {verifyToken && (
              <form onSubmit={handleVerifyEmail} className="pt-3 border-t border-[var(--glass-stroke)] space-y-2 text-xs">
                <p className="text-[var(--text-secondary)] flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  Confirm email verification token (preview mode):
                </p>
                <input
                  className="field-input font-mono-num"
                  value={verifyToken}
                  onChange={(e) => setVerifyToken(e.target.value)}
                />
                <LiquidButton type="submit" variant="glass" size="sm" className="w-full" disabled={busy}>
                  Verify Email Address
                </LiquidButton>
              </form>
            )}
          </div>
        )}

        {mode === 'login' && (
          <div className="space-y-4">
            <div>
              <h1 className="font-display text-xl font-semibold tracking-tight">ISP Operator Sign-in</h1>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                Sign in with your tenant administrator, staff, or customer credentials.
              </p>
            </div>
            <form onSubmit={handleLogin} className="space-y-3 text-xs">
              <input
                className="field-input"
                required
                type="email"
                placeholder="Email address"
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
              />
              <input
                className="field-input"
                required
                type="password"
                placeholder="Password"
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
              />
              <LiquidButton type="submit" variant="primary" className="w-full" disabled={busy}>
                <KeyRound className="w-3.5 h-3.5" />
                {busy ? 'Signing in...' : 'Sign in'}
              </LiquidButton>
            </form>
            {loggedInUser && (
              <div className="p-3.5 rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] text-xs space-y-1">
                <p className="font-semibold">{loggedInUser.fullName}</p>
                <p className="text-[var(--text-secondary)]">
                  Role: <span className="font-mono-num">{loggedInUser.role}</span> · Verified:{' '}
                  {loggedInUser.emailVerified ? 'Yes' : 'Pending'}
                </p>
                {loggedInUser.tenantId && (
                  <p className="text-[var(--text-muted)] font-mono-num">Tenant: {loggedInUser.tenantId}</p>
                )}
              </div>
            )}
          </div>
        )}

        {mode === 'forgot-password' && (
          <div className="space-y-4">
            <div>
              <h1 className="font-display text-xl font-semibold tracking-tight">Reset password</h1>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                Request a one-time reset token. Completing a reset revokes all prior sessions.
              </p>
            </div>

            {resetStep === 'request' ? (
              <form onSubmit={handleForgotSubmit} className="space-y-3 text-xs">
                <input
                  className="field-input"
                  required
                  type="email"
                  placeholder="Account email address"
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                />
                <LiquidButton type="submit" variant="primary" className="w-full" disabled={busy}>
                  <Mail className="w-3.5 h-3.5" />
                  Request reset token
                </LiquidButton>
              </form>
            ) : (
              <form onSubmit={handleResetSubmit} className="space-y-3 text-xs">
                <input
                  className="field-input font-mono-num"
                  required
                  placeholder="Reset token"
                  value={resetToken}
                  onChange={(e) => setResetToken(e.target.value)}
                />
                <input
                  className="field-input"
                  required
                  type="password"
                  minLength={8}
                  placeholder="New password (min 8 chars)"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
                <LiquidButton type="submit" variant="primary" className="w-full" disabled={busy}>
                  Set new password
                </LiquidButton>
                <button
                  type="button"
                  onClick={() => setResetStep('request')}
                  className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Request another token
                </button>
              </form>
            )}
          </div>
        )}

        <div className="pt-2 border-t border-[var(--glass-stroke)] flex items-center justify-between text-xs text-[var(--text-muted)]">
          <button
            type="button"
            onClick={() => onNavigatePath('/')}
            className="inline-flex items-center gap-1 hover:text-[var(--text-primary)] cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Home
          </button>
          <button
            type="button"
            onClick={() => onNavigatePath('/client/login')}
            className="hover:text-[var(--text-primary)] cursor-pointer"
          >
            Customer Portal
          </button>
        </div>
      </motion.div>
    </div>
  );
}
