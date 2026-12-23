import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  Plus,
  Send,
  Smartphone,
  Trash2,
} from 'lucide-react';
import {
  LiquidButton,
  LiquidCard,
  LiquidModal,
  StatusText,
} from '../LiquidPrimitives.tsx';
import {
  formatKes,
  formatShortDate,
  isValidKenyanPhone,
  normalizeKenyanPhone,
} from '../../lib/validation.ts';
import type {
  BillingCycle,
  Customer,
  InternetPackage,
  Payment,
  Subscription,
} from '../../types/isp.ts';

interface BillingPackagesProps {
  mode: 'packages' | 'billing' | 'payments' | 'subscriptions';
  packages: InternetPackage[];
  customers: Customer[];
  payments: Payment[];
  subscriptions: Subscription[];
  onSavePackage: (pkg: Omit<InternetPackage, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>, existingId?: string) => Promise<void>;
  onDeletePackage: (id: string) => Promise<void>;
  onRecordPayment: (payload: {
    customer: Customer;
    amountKes: number;
    method: 'mpesa' | 'cash' | 'bank';
    phone: string;
    reference: string;
    triggerStkPush: boolean;
  }) => Promise<string>;
}

export function BillingAndPackagesView({
  mode,
  packages,
  customers,
  payments,
  subscriptions,
  onSavePackage,
  onDeletePackage,
  onRecordPayment,
}: BillingPackagesProps) {
  const [pkgModal, setPkgModal] = useState(false);
  const [editingPkg, setEditingPkg] = useState<InternetPackage | null>(null);
  const [pkgForm, setPkgForm] = useState({
    name: '',
    downloadMbps: 10,
    uploadMbps: 5,
    priceKes: 2200,
    durationDays: 30,
    durationMinutes: 43200,
    durationLabel: '30 Days',
    billingCycle: 'monthly' as BillingCycle,
    description: '',
    available: true,
    dataAllowanceGb: 0,
  });

  const [payModal, setPayModal] = useState(false);
  const [payForm, setPayForm] = useState({
    customerId: customers[0]?.id || '',
    amountKes: customers[0]?.monthlyAmountKes || 2200,
    phone: customers[0]?.phone || '',
    method: 'mpesa' as 'mpesa' | 'cash' | 'bank',
    reference: 'Monthly Renewal',
    triggerStkPush: true,
  });
  const [payMsg, setPayMsg] = useState('');
  const [payErr, setPayErr] = useState('');
  const [busy, setBusy] = useState(false);

  const revenueStats = useMemo(() => {
    const completed = payments.filter((p) => p.status === 'completed');
    const pending = payments.filter((p) => p.status === 'pending');
    const totalCollected = completed.reduce((s, p) => s + p.amountKes, 0);
    const totalPending = pending.reduce((s, p) => s + p.amountKes, 0);
    const outstandingBalances = customers.reduce((s, c) => s + Math.max(0, c.balanceKes), 0);
    return { totalCollected, totalPending, outstandingBalances, completedCount: completed.length };
  }, [payments, customers]);

  const openNewPackage = () => {
    setEditingPkg(null);
    setPkgForm({
      name: '',
      downloadMbps: 10,
      uploadMbps: 5,
      priceKes: 100,
      durationDays: 1,
      durationMinutes: 1440,
      durationLabel: '24 Hours',
      billingCycle: 'daily',
      description: '',
      available: true,
      dataAllowanceGb: 0,
    });
    setPkgModal(true);
  };

  const openEditPackage = (pkg: InternetPackage) => {
    setEditingPkg(pkg);
    const mins = pkg.durationMinutes || Math.max(60, Math.round((pkg.durationDays || 30) * 1440));
    setPkgForm({
      name: pkg.name,
      downloadMbps: pkg.downloadMbps,
      uploadMbps: pkg.uploadMbps,
      priceKes: pkg.priceKes,
      durationDays: pkg.durationDays,
      durationMinutes: mins,
      durationLabel: pkg.durationLabel || (mins < 1440 ? `${Math.round(mins / 60)} Hours` : `${pkg.durationDays} Days`),
      billingCycle: pkg.billingCycle,
      description: pkg.description || '',
      available: pkg.available,
      dataAllowanceGb: pkg.dataAllowanceGb || 0,
    });
    setPkgModal(true);
  };

  const handleSavePkg = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onSavePackage(pkgForm, editingPkg?.id);
      setPkgModal(false);
    } finally {
      setBusy(false);
    }
  };

  const handlePaySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPayErr('');
    setPayMsg('');
    const customer = customers.find((c) => c.id === payForm.customerId);
    if (!customer) {
      setPayErr('Select a customer account.');
      return;
    }
    if (payForm.method === 'mpesa' && !isValidKenyanPhone(payForm.phone)) {
      setPayErr('Enter a valid Kenyan M-Pesa phone number (07/01/+254/254).');
      return;
    }
    setBusy(true);
    try {
      const msg = await onRecordPayment({
        customer,
        amountKes: Number(payForm.amountKes),
        method: payForm.method,
        phone: normalizeKenyanPhone(payForm.phone || customer.phone),
        reference: payForm.reference,
        triggerStkPush: payForm.method === 'mpesa' && payForm.triggerStkPush,
      });
      setPayMsg(msg);
      setTimeout(() => setPayModal(false), 1200);
    } catch (err) {
      setPayErr(err instanceof Error ? err.message : 'Unable to process payment.');
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'packages') {
    return (
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">Internet packages</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Manage the Wi-Fi packages shown on the customer hotspot portal. Changes save to the shared package database.
            </p>
          </div>
          <LiquidButton variant="primary" onClick={openNewPackage}>
            <Plus className="w-4 h-4" />
            Create package
          </LiquidButton>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {packages.map((pkg) => (
            <LiquidCard key={pkg.id} className="p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-display text-base font-semibold">{pkg.name}</h3>
                    <p className="text-xs text-[var(--text-muted)] capitalize">
                      {pkg.billingCycle} · {pkg.durationDays} days
                    </p>
                  </div>
                  <StatusText status={pkg.available ? 'active' : 'suspended'} />
                </div>

                <p className="mt-4 font-display text-3xl font-semibold tracking-tight font-mono-num">
                  {formatKes(pkg.priceKes)}
                </p>

                <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-xl p-2.5 bg-black/[0.03] dark:bg-white/[0.04]">
                    <span className="text-[var(--text-muted)] block">Download</span>
                    <span className="font-mono-num font-semibold">{pkg.downloadMbps} Mbps</span>
                  </div>
                  <div className="rounded-xl p-2.5 bg-black/[0.03] dark:bg-white/[0.04]">
                    <span className="text-[var(--text-muted)] block">Upload</span>
                    <span className="font-mono-num font-semibold">{pkg.uploadMbps} Mbps</span>
                  </div>
                </div>

                {pkg.description && (
                  <p className="mt-3 text-xs text-[var(--text-secondary)] leading-relaxed">{pkg.description}</p>
                )}
              </div>

              <div className="mt-5 pt-3 border-t border-[var(--glass-stroke)] flex items-center justify-between text-xs">
                <span className="text-[var(--text-muted)]">
                  {pkg.dataAllowanceGb ? `${pkg.dataAllowanceGb} GB cap` : 'Unlimited data'}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openEditPackage(pkg)}
                    className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-[var(--text-secondary)] cursor-pointer"
                    aria-label="Edit package"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeletePackage(pkg.id)}
                    className="p-2 rounded-full hover:bg-red-500/10 text-[var(--text-muted)] hover:text-red-600 cursor-pointer"
                    aria-label="Delete package"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </LiquidCard>
          ))}
        </div>

        <LiquidModal
          open={pkgModal}
          onClose={() => setPkgModal(false)}
          title={editingPkg ? 'Edit internet package' : 'Create internet package'}
          subtitle="Set the speed, price and validity customers see on the hotspot portal. Router provisioning will be enabled after connector verification."
        >
          <form onSubmit={handleSavePkg} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1 sm:col-span-2">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Package name</span>
                <input
                  type="text"
                  required
                  value={pkgForm.name}
                  onChange={(e) => setPkgForm({ ...pkgForm, name: e.target.value })}
                  className="field-input"
                  placeholder="Plus 20 Mbps"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Download (Mbps)</span>
                <input
                  type="number"
                  min={1}
                  required
                  value={pkgForm.downloadMbps}
                  onChange={(e) => setPkgForm({ ...pkgForm, downloadMbps: Number(e.target.value) })}
                  className="field-input font-mono-num"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Upload (Mbps)</span>
                <input
                  type="number"
                  min={1}
                  required
                  value={pkgForm.uploadMbps}
                  onChange={(e) => setPkgForm({ ...pkgForm, uploadMbps: Number(e.target.value) })}
                  className="field-input font-mono-num"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Price (KES)</span>
                <input
                  type="number"
                  min={0}
                  required
                  value={pkgForm.priceKes}
                  onChange={(e) => setPkgForm({ ...pkgForm, priceKes: Number(e.target.value) })}
                  className="field-input font-mono-num"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Billing cycle</span>
                <select
                  value={pkgForm.billingCycle}
                  onChange={(e) => {
                    const cycle = e.target.value as BillingCycle;
                    const preset =
                      cycle === 'hourly'
                        ? { durationMinutes: 60, durationDays: 0, durationLabel: '1 Hour' }
                        : cycle === 'daily'
                          ? { durationMinutes: 1440, durationDays: 1, durationLabel: '24 Hours' }
                          : cycle === 'weekly'
                            ? { durationMinutes: 10080, durationDays: 7, durationLabel: '7 Days' }
                            : cycle === 'monthly'
                              ? { durationMinutes: 43200, durationDays: 30, durationLabel: '30 Days' }
                              : { durationMinutes: pkgForm.durationMinutes, durationDays: pkgForm.durationDays, durationLabel: pkgForm.durationLabel };
                    setPkgForm({ ...pkgForm, billingCycle: cycle, ...preset });
                  }}
                  className="field-input"
                >
                  <option value="hourly">Hourly</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="custom">Custom duration</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Duration label</span>
                <input
                  type="text"
                  required
                  value={pkgForm.durationLabel}
                  onChange={(e) => setPkgForm({ ...pkgForm, durationLabel: e.target.value })}
                  className="field-input"
                  placeholder="1 Hour / 24 Hours / 7 Days"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Duration (minutes)</span>
                <input
                  type="number"
                  min={1}
                  max={527040}
                  required
                  value={pkgForm.durationMinutes}
                  onChange={(e) => {
                    const mins = Number(e.target.value);
                    setPkgForm({
                      ...pkgForm,
                      durationMinutes: mins,
                      durationDays: mins >= 1440 ? Math.round(mins / 1440) : 0,
                    });
                  }}
                  className="field-input font-mono-num"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Data allowance (0 = unlimited)</span>
                <input
                  type="number"
                  min={0}
                  value={pkgForm.dataAllowanceGb}
                  onChange={(e) => setPkgForm({ ...pkgForm, dataAllowanceGb: Number(e.target.value) })}
                  className="field-input font-mono-num"
                />
              </label>
              <label className="block space-y-1 sm:col-span-2">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Description</span>
                <textarea
                  rows={2}
                  value={pkgForm.description}
                  onChange={(e) => setPkgForm({ ...pkgForm, description: e.target.value })}
                  className="field-input"
                  placeholder="Describe ideal household or office use case..."
                />
              </label>
              <label className="flex items-center gap-2 text-xs sm:col-span-2">
                <input
                  type="checkbox"
                  checked={pkgForm.available}
                  onChange={(e) => setPkgForm({ ...pkgForm, available: e.target.checked })}
                />
                Available for new registrations and customer portal upgrades
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-[var(--glass-stroke)]">
              <LiquidButton type="button" variant="ghost" onClick={() => setPkgModal(false)}>
                Cancel
              </LiquidButton>
              <LiquidButton type="submit" variant="primary" disabled={busy}>
                {busy ? 'Saving...' : 'Save package'}
              </LiquidButton>
            </div>
          </form>
        </LiquidModal>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">
            {mode === 'subscriptions' ? 'Subscriptions' : mode === 'payments' ? 'M-Pesa & payments' : 'Billing'}
          </h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Track recurring Wi-Fi plans, trigger Safaricom M-Pesa STK Push prompts, and reconcile accounts.
          </p>
        </div>
        <LiquidButton
          variant="primary"
          onClick={() => {
            const first = customers[0];
            setPayForm({
              customerId: first?.id || '',
              amountKes: first?.monthlyAmountKes || 2200,
              phone: first?.phone || '',
              method: 'mpesa',
              reference: 'Monthly Renewal',
              triggerStkPush: true,
            });
            setPayErr('');
            setPayMsg('');
            setPayModal(true);
          }}
        >
          <Smartphone className="w-4 h-4" />
          New M-Pesa / Payment
        </LiquidButton>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <LiquidCard className="p-5">
          <p className="text-xs text-[var(--text-muted)]">Collected revenue</p>
          <p className="mt-1.5 font-display text-2xl font-semibold font-mono-num">
            {formatKes(revenueStats.totalCollected)}
          </p>
          <p className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-1">
            {revenueStats.completedCount} completed payments
          </p>
        </LiquidCard>
        <LiquidCard className="p-5">
          <p className="text-xs text-[var(--text-muted)]">Pending confirmations</p>
          <p className="mt-1.5 font-display text-2xl font-semibold font-mono-num">
            {formatKes(revenueStats.totalPending)}
          </p>
          <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">Awaiting M-Pesa callback</p>
        </LiquidCard>
        <LiquidCard className="p-5">
          <p className="text-xs text-[var(--text-muted)]">Outstanding balances</p>
          <p className="mt-1.5 font-display text-2xl font-semibold font-mono-num">
            {formatKes(revenueStats.outstandingBalances)}
          </p>
          <p className="text-[11px] text-[var(--text-secondary)] mt-1">Across overdue & pending accounts</p>
        </LiquidCard>
      </div>

      {/* Main Ledger */}
      <LiquidCard className="p-0 overflow-hidden">
        <div className="overflow-x-auto">
          {mode === 'subscriptions' ? (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--glass-stroke)] text-[11px] font-medium text-[var(--text-muted)]">
                  <th className="py-3.5 px-5">Customer</th>
                  <th className="py-3.5 px-4">Package</th>
                  <th className="py-3.5 px-4">Start</th>
                  <th className="py-3.5 px-4">Expiry</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--glass-stroke)] text-xs">
                {(subscriptions.length > 0 ? subscriptions : customers.map((c) => ({
                  id: c.id,
                  customerId: c.id,
                  customerName: c.fullName,
                  packageName: c.packageName,
                  amountKes: c.monthlyAmountKes,
                  startDate: c.installationDate || c.createdAt,
                  endDate: c.expiryDate || '',
                  status: c.status === 'active' ? 'active' : 'expired',
                  ownerId: c.ownerId,
                  createdAt: c.createdAt,
                }))).map((sub) => (
                  <tr key={sub.id} className="hover:bg-blue-500/[0.03]">
                    <td className="py-3.5 px-5 font-medium">{sub.customerName}</td>
                    <td className="py-3.5 px-4">{sub.packageName}</td>
                    <td className="py-3.5 px-4 font-mono-num text-[var(--text-secondary)]">{formatShortDate(sub.startDate)}</td>
                    <td className="py-3.5 px-4 font-mono-num text-[var(--text-secondary)]">{formatShortDate(sub.endDate)}</td>
                    <td className="py-3.5 px-4"><StatusText status={sub.status} /></td>
                    <td className="py-3.5 px-5 text-right font-mono-num font-semibold">{formatKes(sub.amountKes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--glass-stroke)] text-[11px] font-medium text-[var(--text-muted)]">
                  <th className="py-3.5 px-5">Customer</th>
                  <th className="py-3.5 px-4">Method</th>
                  <th className="py-3.5 px-4">Receipt / Ref</th>
                  <th className="py-3.5 px-4">Date</th>
                  <th className="py-3.5 px-4">Status</th>
                  <th className="py-3.5 px-5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--glass-stroke)] text-xs">
                {payments.map((p) => (
                  <tr key={p.id} className="hover:bg-blue-500/[0.03]">
                    <td className="py-3.5 px-5">
                      <p className="font-medium text-[var(--text-primary)]">{p.customerName}</p>
                      <p className="text-[11px] text-[var(--text-muted)] font-mono-num">{p.accountNumber || p.phone}</p>
                    </td>
                    <td className="py-3.5 px-4 uppercase font-medium">{p.method}</td>
                    <td className="py-3.5 px-4 font-mono-num">{p.mpesaReceipt || p.reference || '—'}</td>
                    <td className="py-3.5 px-4 font-mono-num text-[var(--text-secondary)]">{formatShortDate(p.createdAt)}</td>
                    <td className="py-3.5 px-4"><StatusText status={p.status} /></td>
                    <td className="py-3.5 px-5 text-right font-mono-num font-semibold">{formatKes(p.amountKes)}</td>
                  </tr>
                ))}
                {payments.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-sm text-[var(--text-muted)]">
                      No payment records yet. Send an M-Pesa STK prompt or record a manual payment.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </LiquidCard>

      <LiquidModal
        open={payModal}
        onClose={() => setPayModal(false)}
        title="Initiate M-Pesa or record payment"
        subtitle="M-Pesa requests route securely through the backend Daraja integration."
      >
        <form onSubmit={handlePaySubmit} className="space-y-4">
          {payErr && <p className="text-xs text-red-600 dark:text-red-400 px-3 py-2 rounded-xl bg-red-500/10">{payErr}</p>}
          {payMsg && (
            <p className="text-xs text-emerald-700 dark:text-emerald-300 px-3 py-2 rounded-xl bg-emerald-500/10 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {payMsg}
            </p>
          )}
          <label className="block space-y-1">
            <span className="text-xs font-medium text-[var(--text-secondary)]">Subscriber</span>
            <select
              value={payForm.customerId}
              onChange={(e) => {
                const c = customers.find((item) => item.id === e.target.value);
                setPayForm({
                  ...payForm,
                  customerId: e.target.value,
                  amountKes: c?.monthlyAmountKes || payForm.amountKes,
                  phone: c?.phone || payForm.phone,
                });
              }}
              className="field-input"
              required
            >
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.fullName} ({c.accountNumber})
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Payment method</span>
              <select
                value={payForm.method}
                onChange={(e) => setPayForm({ ...payForm, method: e.target.value as 'mpesa' | 'cash' | 'bank' })}
                className="field-input"
              >
                <option value="mpesa">M-Pesa STK Push</option>
                <option value="cash">Cash</option>
                <option value="bank">Bank Transfer</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Amount (KES)</span>
              <input
                type="number"
                min={1}
                required
                value={payForm.amountKes}
                onChange={(e) => setPayForm({ ...payForm, amountKes: Number(e.target.value) })}
                className="field-input font-mono-num"
              />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--text-secondary)]">M-Pesa Phone</span>
              <input
                type="text"
                value={payForm.phone}
                onChange={(e) => setPayForm({ ...payForm, phone: e.target.value })}
                className="field-input font-mono-num"
                placeholder="0712345678"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Reference</span>
              <input
                type="text"
                value={payForm.reference}
                onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })}
                className="field-input"
                placeholder="Monthly Renewal"
              />
            </label>
          </div>
          {payForm.method === 'mpesa' && (
            <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={payForm.triggerStkPush}
                onChange={(e) => setPayForm({ ...payForm, triggerStkPush: e.target.checked })}
              />
              Send Safaricom Daraja STK Push prompt via backend API
            </label>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-[var(--glass-stroke)]">
            <LiquidButton type="button" variant="ghost" onClick={() => setPayModal(false)}>
              Cancel
            </LiquidButton>
            <LiquidButton type="submit" variant="primary" disabled={busy}>
              <Send className="w-3.5 h-3.5" />
              {busy ? 'Processing...' : payForm.method === 'mpesa' && payForm.triggerStkPush ? 'Send STK prompt' : 'Record payment'}
            </LiquidButton>
          </div>
        </form>
      </LiquidModal>
    </div>
  );
}
