import React, { useMemo, useState } from 'react';
import {
  KeyRound,
  Plus,
  Power,
  RefreshCw,
  Search,
  Trash2,
  UserCheck,
  WifiOff,
  Edit3,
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
  generateAccountNumber,
  getInitials,
  isValidKenyanPhone,
  normalizeKenyanPhone,
} from '../../lib/validation.ts';
import type {
  ConnectionMethod,
  Customer,
  CustomerStatus,
  InternetPackage,
  Payment,
} from '../../types/isp.ts';

interface CustomersViewProps {
  customers: Customer[];
  packages: InternetPackage[];
  payments: Payment[];
  onCreateCustomer: (data: Omit<Customer, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>) => Promise<void>;
  onUpdateCustomer: (id: string, patch: Partial<Customer>, applyQueue?: boolean) => Promise<void>;
  onDeleteCustomer: (id: string) => Promise<void>;
  onProvisionPortalLogin: (customer: Customer, password: string) => Promise<void>;
  onOpenModalExternal?: boolean;
  onCloseModalExternal?: () => void;
  selectedCustomer: Customer | null;
  onSelectCustomer: (customer: Customer | null) => void;
}

const FILTER_OPTIONS: Array<{ id: 'all' | CustomerStatus; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'suspended', label: 'Suspended' },
  { id: 'pending', label: 'Pending' },
  { id: 'disconnected', label: 'Disconnected' },
];

export function CustomersView({
  customers,
  packages,
  payments,
  onCreateCustomer,
  onUpdateCustomer,
  onDeleteCustomer,
  onProvisionPortalLogin,
  onOpenModalExternal,
  onCloseModalExternal,
  selectedCustomer,
  onSelectCustomer,
}: CustomersViewProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | CustomerStatus>('all');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [portalPass, setPortalPass] = useState('');
  const [portalMsg, setPortalMsg] = useState('');

  const [form, setForm] = useState({
    fullName: '',
    phone: '',
    email: '',
    location: '',
    estate: '',
    accountNumber: '',
    installationDate: new Date().toISOString().slice(0, 10),
    packageId: '',
    routerMac: '',
    ipAddress: '',
    connectionMethod: 'PPPoE' as ConnectionMethod,
    switchPort: 'Switch A · Port 1',
    status: 'active' as CustomerStatus,
    balanceKes: 0,
  });

  const isModalOpen = showForm || Boolean(onOpenModalExternal);

  const openCreate = () => {
    setEditing(null);
    const defaultPkg = packages[0];
    setForm({
      fullName: '',
      phone: '',
      email: '',
      location: '',
      estate: '',
      accountNumber: generateAccountNumber(customers.length),
      installationDate: new Date().toISOString().slice(0, 10),
      packageId: defaultPkg?.id || '',
      routerMac: '',
      ipAddress: `192.168.88.${Math.min(250, 20 + customers.length * 3)}`,
      connectionMethod: 'PPPoE',
      switchPort: 'Switch A · Port 1',
      status: 'active',
      balanceKes: 0,
    });
    setFormError('');
    setShowForm(true);
  };

  const openEdit = (c: Customer) => {
    setEditing(c);
    setForm({
      fullName: c.fullName,
      phone: c.phone,
      email: c.email || '',
      location: c.location || '',
      estate: c.estate || '',
      accountNumber: c.accountNumber,
      installationDate: c.installationDate || new Date().toISOString().slice(0, 10),
      packageId: c.packageId || '',
      routerMac: c.routerMac || '',
      ipAddress: c.ipAddress || '',
      connectionMethod: c.connectionMethod,
      switchPort: c.switchPort || 'Switch A · Port 1',
      status: c.status,
      balanceKes: c.balanceKes,
    });
    setFormError('');
    setShowForm(true);
  };

  const closeModal = () => {
    setShowForm(false);
    setEditing(null);
    setFormError('');
    onCloseModalExternal?.();
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (filter !== 'all' && c.status !== filter) return false;
      if (!q) return true;
      return (
        c.fullName.toLowerCase().includes(q) ||
        c.accountNumber.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        (c.estate || '').toLowerCase().includes(q) ||
        (c.ipAddress || '').toLowerCase().includes(q) ||
        c.packageName.toLowerCase().includes(q)
      );
    });
  }, [customers, search, filter]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (form.fullName.trim().length < 2) {
      setFormError('Enter the customer full name.');
      return;
    }
    if (!isValidKenyanPhone(form.phone)) {
      setFormError('Use a valid Kenyan phone number (07XXXXXXXX, 01XXXXXXXX, 254XXXXXXXXX, or +254XXXXXXXXX).');
      return;
    }
    const pkg = packages.find((p) => p.id === form.packageId) || packages[0];
    if (!pkg) {
      setFormError('Create at least one internet package before registering customers.');
      return;
    }

    setSaving(true);
    try {
      const normalized = normalizeKenyanPhone(form.phone);
      const payload = {
        accountNumber: (form.accountNumber || generateAccountNumber(customers.length)).toUpperCase(),
        fullName: form.fullName.trim(),
        phone: normalized,
        email: form.email.trim(),
        location: form.location.trim(),
        estate: form.estate.trim(),
        installationDate: form.installationDate,
        packageId: pkg.id,
        packageName: pkg.name,
        monthlyAmountKes: pkg.priceKes,
        routerMac: form.routerMac.trim(),
        ipAddress: form.ipAddress.trim(),
        connectionMethod: form.connectionMethod,
        switchPort: form.switchPort,
        status: form.status,
        balanceKes: Number(form.balanceKes || 0),
        downloadMbps: pkg.downloadMbps,
        uploadMbps: pkg.uploadMbps,
      };
      if (editing) {
        await onUpdateCustomer(editing.id, payload, true);
      } else {
        await onCreateCustomer(payload);
      }
      closeModal();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not save customer.');
    } finally {
      setSaving(false);
    }
  };

  const customerPayments = selectedCustomer
    ? payments.filter((p) => p.customerId === selectedCustomer.id)
    : [];

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Customers</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Register subscribers, assign MikroTik speed profiles, and manage connection status.
          </p>
        </div>
        <LiquidButton variant="primary" onClick={openCreate}>
          <Plus className="w-4 h-4" />
          Add customer
        </LiquidButton>
      </div>

      {/* Search & Segmented Status Filter */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name, phone, account ID, estate, or IP..."
            className="w-full pl-10 pr-4 py-2.5 rounded-full text-sm liquid-pill-track text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-blue-500/40"
          />
        </div>

        <div className="flex items-center gap-1 p-1 rounded-full liquid-pill-track overflow-x-auto">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setFilter(opt.id)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                filter === opt.id
                  ? 'bg-[#10141c] text-white dark:bg-white dark:text-[#10141c]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Subscriber Table Card */}
      <LiquidCard className="p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[var(--glass-stroke)] text-[11px] font-medium text-[var(--text-muted)]">
                <th className="py-3.5 px-5">Subscriber</th>
                <th className="py-3.5 px-4">Phone</th>
                <th className="py-3.5 px-4">Package</th>
                <th className="py-3.5 px-4">IP / Method</th>
                <th className="py-3.5 px-4">Status</th>
                <th className="py-3.5 px-4 text-right">Balance</th>
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--glass-stroke)] text-sm">
              {filtered.map((c) => (
                <tr
                  key={c.id}
                  onClick={() => {
                    onSelectCustomer(c);
                    setPortalMsg('');
                  }}
                  className="hover:bg-blue-500/[0.04] dark:hover:bg-white/[0.03] transition-colors cursor-pointer"
                >
                  <td className="py-3.5 px-5">
                    <div className="flex items-center gap-3">
                      <span className="w-9 h-9 rounded-full bg-gradient-to-br from-blue-600/85 to-sky-400/85 text-white text-xs font-semibold flex items-center justify-center shrink-0">
                        {getInitials(c.fullName)}
                      </span>
                      <div className="min-w-0">
                        <p className="font-medium text-[var(--text-primary)] truncate">{c.fullName}</p>
                        <p className="text-xs text-[var(--text-muted)] font-mono-num">
                          {c.accountNumber} · {c.estate || c.location || 'Nairobi'}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="py-3.5 px-4 font-mono-num text-xs text-[var(--text-secondary)] whitespace-nowrap">
                    {c.phone}
                  </td>
                  <td className="py-3.5 px-4">
                    <p className="text-xs font-medium text-[var(--text-primary)] whitespace-nowrap">{c.packageName}</p>
                    <p className="text-[11px] text-[var(--text-muted)] font-mono-num">
                      {formatKes(c.monthlyAmountKes)}/mo
                    </p>
                  </td>
                  <td className="py-3.5 px-4">
                    <p className="font-mono-num text-xs text-[var(--text-primary)] whitespace-nowrap">
                      {c.ipAddress || 'Unassigned'}
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)]">{c.connectionMethod}</p>
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap">
                    <StatusText status={c.status} />
                  </td>
                  <td
                    className={`py-3.5 px-4 text-right font-mono-num text-xs font-medium whitespace-nowrap ${
                      c.balanceKes > 0
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {formatKes(c.balanceKes)}
                  </td>
                  <td className="py-3.5 px-5 text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEdit(c)}
                        title="Edit customer"
                        className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-[var(--text-secondary)] cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      {c.status === 'active' ? (
                        <button
                          type="button"
                          onClick={() => void onUpdateCustomer(c.id, { status: 'disconnected' }, true)}
                          title="Disconnect subscriber"
                          className="p-2 rounded-full hover:bg-red-500/10 text-red-600 dark:text-red-400 cursor-pointer"
                        >
                          <WifiOff className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void onUpdateCustomer(c.id, { status: 'active' }, true)}
                          title="Activate / reconnect subscriber"
                          className="p-2 rounded-full hover:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 cursor-pointer"
                        >
                          <Power className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void onDeleteCustomer(c.id)}
                        title="Delete customer"
                        className="p-2 rounded-full hover:bg-red-500/10 text-[var(--text-muted)] hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-sm text-[var(--text-muted)]">
                    No customers match your filter. Add a new subscriber to get started.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </LiquidCard>

      {/* Customer Detail Profile Modal */}
      <LiquidModal
        open={Boolean(selectedCustomer)}
        onClose={() => onSelectCustomer(null)}
        title={selectedCustomer?.fullName || 'Customer profile'}
        subtitle={
          selectedCustomer
            ? `${selectedCustomer.accountNumber} · ${selectedCustomer.estate || selectedCustomer.location || 'Kenya'}`
            : ''
        }
        maxWidth="max-w-2xl"
      >
        {selectedCustomer && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                <p className="text-[var(--text-muted)]">Status</p>
                <div className="mt-1">
                  <StatusText status={selectedCustomer.status} />
                </div>
              </div>
              <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                <p className="text-[var(--text-muted)]">Package</p>
                <p className="font-medium mt-1">{selectedCustomer.packageName}</p>
              </div>
              <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                <p className="text-[var(--text-muted)]">Balance</p>
                <p className="font-mono-num font-semibold mt-1">{formatKes(selectedCustomer.balanceKes)}</p>
              </div>
              <div className="rounded-2xl p-3 bg-black/[0.03] dark:bg-white/[0.04]">
                <p className="text-[var(--text-muted)]">Expiry</p>
                <p className="font-mono-num font-medium mt-1">{formatShortDate(selectedCustomer.expiryDate)}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs py-3 border-y border-[var(--glass-stroke)]">
              <InfoRow label="Phone" value={selectedCustomer.phone} mono />
              <InfoRow label="Email" value={selectedCustomer.email || 'Not provided'} />
              <InfoRow label="IP Address" value={selectedCustomer.ipAddress || 'Unassigned'} mono />
              <InfoRow label="Router MAC" value={selectedCustomer.routerMac || 'Not recorded'} mono />
              <InfoRow label="Switch Port" value={selectedCustomer.switchPort || 'Switch A'} />
              <InfoRow label="Method" value={selectedCustomer.connectionMethod} />
              <InfoRow label="Installed" value={formatShortDate(selectedCustomer.installationDate)} />
              <InfoRow label="Data Used" value={`${selectedCustomer.dataUsedGb || 0} GB`} mono />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <LiquidButton
                variant="primary"
                size="sm"
                onClick={() => void onUpdateCustomer(selectedCustomer.id, { status: 'active' }, true)}
              >
                <UserCheck className="w-3.5 h-3.5" />
                Activate / Reconnect
              </LiquidButton>
              <LiquidButton
                variant="glass"
                size="sm"
                onClick={() => void onUpdateCustomer(selectedCustomer.id, { status: 'suspended' }, true)}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Suspend
              </LiquidButton>
              <LiquidButton
                variant="danger"
                size="sm"
                onClick={() => void onUpdateCustomer(selectedCustomer.id, { status: 'disconnected' }, true)}
              >
                <WifiOff className="w-3.5 h-3.5" />
                Disconnect
              </LiquidButton>
              <LiquidButton variant="ghost" size="sm" onClick={() => { onSelectCustomer(null); openEdit(selectedCustomer); }}>
                Edit details
              </LiquidButton>
            </div>

            {/* Provision Customer Portal Password */}
            <div className="rounded-2xl p-4 bg-black/[0.03] dark:bg-white/[0.04] space-y-2.5">
              <p className="text-xs font-semibold flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                Customer portal login password (/client/login)
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  value={portalPass}
                  onChange={(e) => setPortalPass(e.target.value)}
                  placeholder="Set password (min 8 characters)"
                  className="flex-1 px-3.5 py-2 rounded-full text-xs liquid-pill-track focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                />
                <LiquidButton
                  variant="dark"
                  size="sm"
                  onClick={async () => {
                    if (portalPass.length < 8) {
                      setPortalMsg('Password must be at least 8 characters.');
                      return;
                    }
                    try {
                      await onProvisionPortalLogin(selectedCustomer, portalPass);
                      setPortalPass('');
                      setPortalMsg(`Portal access ready for ${selectedCustomer.accountNumber}`);
                    } catch (err) {
                      setPortalMsg(err instanceof Error ? err.message : 'Failed to set portal password.');
                    }
                  }}
                >
                  Save portal password
                </LiquidButton>
              </div>
              {portalMsg && <p className="text-xs text-blue-600 dark:text-blue-400">{portalMsg}</p>}
            </div>

            {/* Payment History */}
            <div>
              <h4 className="text-xs font-semibold mb-2">Payment history</h4>
              {customerPayments.length > 0 ? (
                <div className="space-y-2">
                  {customerPayments.slice(0, 5).map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between text-xs px-3 py-2 rounded-xl bg-black/[0.02] dark:bg-white/[0.03]"
                    >
                      <div>
                        <span className="font-mono-num font-medium">{p.mpesaReceipt || p.reference || p.method.toUpperCase()}</span>
                        <span className="text-[var(--text-muted)] ml-2">{formatShortDate(p.createdAt)}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <StatusText status={p.status} />
                        <span className="font-mono-num font-semibold">{formatKes(p.amountKes)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-muted)]">No payments recorded for this subscriber yet.</p>
              )}
            </div>
          </div>
        )}
      </LiquidModal>

      {/* Create / Edit Customer Modal */}
      <LiquidModal
        open={isModalOpen}
        onClose={closeModal}
        title={editing ? 'Edit customer' : 'Register new customer'}
        subtitle="Kenyan phone formats accepted: 07XXXXXXXX, 01XXXXXXXX, 254XXXXXXXXX, +254XXXXXXXXX."
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {formError && (
            <p className="text-xs text-red-600 dark:text-red-400 px-3 py-2 rounded-xl bg-red-500/10">{formError}</p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Full name" required>
              <input
                type="text"
                value={form.fullName}
                onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                className="field-input"
                placeholder="Jane Njeri"
                required
              />
            </Field>
            <Field label="Phone number" required>
              <input
                type="text"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="field-input font-mono-num"
                placeholder="0712345678"
                required
              />
            </Field>
            <Field label="Email address">
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="field-input"
                placeholder="jane@example.co.ke"
              />
            </Field>
            <Field label="Account number">
              <input
                type="text"
                value={form.accountNumber}
                onChange={(e) => setForm({ ...form, accountNumber: e.target.value.toUpperCase() })}
                className="field-input font-mono-num"
                readOnly={Boolean(editing)}
              />
            </Field>
            <Field label="Estate / Area">
              <input
                type="text"
                value={form.estate}
                onChange={(e) => setForm({ ...form, estate: e.target.value })}
                className="field-input"
                placeholder="Kilimani"
              />
            </Field>
            <Field label="Physical location">
              <input
                type="text"
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                className="field-input"
                placeholder="Apartment 3A, Ring Road"
              />
            </Field>
            <Field label="Internet package" required>
              <select
                value={form.packageId}
                onChange={(e) => setForm({ ...form, packageId: e.target.value })}
                className="field-input"
              >
                {packages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({formatKes(p.priceKes)})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Connection method">
              <select
                value={form.connectionMethod}
                onChange={(e) => setForm({ ...form, connectionMethod: e.target.value as ConnectionMethod })}
                className="field-input"
              >
                <option value="PPPoE">PPPoE</option>
                <option value="Static IP">Static IP</option>
                <option value="DHCP">DHCP</option>
                <option value="Hotspot">Hotspot</option>
              </select>
            </Field>
            <Field label="Assigned IP address">
              <input
                type="text"
                value={form.ipAddress}
                onChange={(e) => setForm({ ...form, ipAddress: e.target.value })}
                className="field-input font-mono-num"
                placeholder="192.168.88.50"
              />
            </Field>
            <Field label="Router MAC address">
              <input
                type="text"
                value={form.routerMac}
                onChange={(e) => setForm({ ...form, routerMac: e.target.value.toUpperCase() })}
                className="field-input font-mono-num"
                placeholder="C4:AD:34:8B:12:A1"
              />
            </Field>
            <Field label="Switch port">
              <select
                value={form.switchPort}
                onChange={(e) => setForm({ ...form, switchPort: e.target.value })}
                className="field-input"
              >
                {['Switch A · Port 1', 'Switch A · Port 2', 'Switch A · Port 3', 'Switch A · Port 4', 'Switch B · Port 1', 'Switch B · Port 2', 'Switch B · Port 3', 'Switch B · Port 4'].map((sp) => (
                  <option key={sp} value={sp}>{sp}</option>
                ))}
              </select>
            </Field>
            <Field label="Account status">
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as CustomerStatus })}
                className="field-input"
              >
                <option value="active">Active</option>
                <option value="pending">Pending</option>
                <option value="overdue">Overdue</option>
                <option value="suspended">Suspended</option>
                <option value="disconnected">Disconnected</option>
              </select>
            </Field>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-[var(--glass-stroke)]">
            <LiquidButton type="button" variant="ghost" onClick={closeModal}>
              Cancel
            </LiquidButton>
            <LiquidButton type="submit" variant="primary" disabled={saving}>
              {saving ? 'Saving...' : editing ? 'Save changes' : 'Register customer'}
            </LiquidButton>
          </div>
        </form>
      </LiquidModal>
    </div>
  );
}

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-[var(--text-secondary)]">
        {label} {required && <span className="text-red-500">*</span>}
      </span>
      {children}
    </label>
  );
}

function InfoRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[var(--text-muted)]">{label}</span>
      <span className={`font-medium text-[var(--text-primary)] truncate ${mono ? 'font-mono-num' : ''}`}>{value}</span>
    </div>
  );
}
