import React, { useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Moon,
  Plus,
  Send,
  Shield,
  Sun,
  Trash2,
  Database,
  Download,
} from 'lucide-react';
import {
  LiquidButton,
  LiquidCard,
  LiquidModal,
  StatusText,
} from '../LiquidPrimitives.tsx';
import { formatKes, formatRelativeTime, formatShortDate } from '../../lib/validation.ts';
import type {
  ActivityLog,
  Customer,
  Payment,
  StaffMember,
  StaffRole,
  SupportTicket,
} from '../../types/isp.ts';

interface OperationsViewsProps {
  mode: 'reports' | 'tickets' | 'staff' | 'settings';
  logs: ActivityLog[];
  payments: Payment[];
  customers: Customer[];
  tickets: SupportTicket[];
  staff: StaffMember[];
  darkMode: boolean;
  mpesaStatus: { configured: boolean; environment: string } | null;
  onToggleDarkMode: () => void;
  onReplyTicket: (id: string, status: SupportTicket['status'], reply: string, priority: SupportTicket['priority'], category: SupportTicket['category']) => Promise<void>;
  onCreateStaff: (data: Omit<StaffMember, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>) => Promise<void>;
  onDeleteStaff: (id: string) => Promise<void>;
  onSeedStarterData: () => Promise<void>;
  onOpenCustomerPortal: () => void;
  onExportBandwidthCsv: () => Promise<void>;
}

export function OperationsViews({
  mode,
  logs,
  payments,
  customers,
  tickets,
  staff,
  darkMode,
  mpesaStatus,
  onToggleDarkMode,
  onReplyTicket,
  onCreateStaff,
  onDeleteStaff,
  onSeedStarterData,
  onOpenCustomerPortal,
  onExportBandwidthCsv,
}: OperationsViewsProps) {
  const [selectedTicket, setSelectedTicket] = useState<SupportTicket | null>(null);
  const [replyText, setReplyText] = useState('');
  const [ticketStatus, setTicketStatus] = useState<SupportTicket['status']>('in_progress');
  const [staffModal, setStaffModal] = useState(false);
  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    role: 'technician' as StaffRole,
    permissions: ['network', 'mikrotik', 'tickets'],
  });
  const [busy, setBusy] = useState(false);

  if (mode === 'reports') {
    const completedTotal = payments.filter((p) => p.status === 'completed').reduce((s, p) => s + p.amountKes, 0);
    const overdueCount = customers.filter((c) => c.status === 'overdue' || c.status === 'disconnected').length;

    return (
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">Reports & activity log</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Complete operational timeline, financial revenue summary, and router event audit.
            </p>
          </div>
          <LiquidButton variant="primary" size="sm" onClick={() => void onExportBandwidthCsv()}>
            <Download className="w-3.5 h-3.5" />
            Export bandwidth CSV
          </LiquidButton>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <LiquidCard className="p-5">
            <p className="text-xs text-[var(--text-muted)]">Settled revenue</p>
            <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{formatKes(completedTotal)}</p>
          </LiquidCard>
          <LiquidCard className="p-5">
            <p className="text-xs text-[var(--text-muted)]">At-risk / offline</p>
            <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{overdueCount}</p>
          </LiquidCard>
          <LiquidCard className="p-5">
            <p className="text-xs text-[var(--text-muted)]">Recorded events</p>
            <p className="mt-1 font-display text-2xl font-semibold font-mono-num">{logs.length}</p>
          </LiquidCard>
        </div>

        <LiquidCard className="p-0 overflow-hidden">
          <div className="divide-y divide-[var(--glass-stroke)]">
            {logs.map((log) => (
              <div key={log.id} className="px-5 py-4 flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-semibold text-[var(--text-primary)]">{log.title}</span>
                    <span className="text-[var(--text-muted)]">·</span>
                    <span className="capitalize text-[var(--text-muted)]">{log.type}</span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-1">{log.description}</p>
                </div>
                <div className="text-right shrink-0">
                  <StatusText
                    status={
                      log.severity === 'success'
                        ? 'active'
                        : log.severity === 'warning'
                          ? 'pending'
                          : log.severity === 'critical'
                            ? 'disconnected'
                            : 'active'
                    }
                  />
                  <p className="text-[11px] font-mono-num text-[var(--text-muted)] mt-0.5">
                    {formatRelativeTime(log.createdAt)}
                  </p>
                </div>
              </div>
            ))}
            {logs.length === 0 && (
              <p className="py-12 text-center text-sm text-[var(--text-muted)]">No activity events recorded yet.</p>
            )}
          </div>
        </LiquidCard>
      </div>
    );
  }

  if (mode === 'tickets') {
    return (
      <div className="space-y-5">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Support tickets</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Respond to customer connectivity issues, package upgrade requests, and billing questions.
          </p>
        </div>

        <LiquidCard className="p-0 overflow-hidden">
          <div className="divide-y divide-[var(--glass-stroke)]">
            {tickets.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setSelectedTicket(t);
                  setReplyText(t.reply || '');
                  setTicketStatus(t.status);
                }}
                className="w-full text-left px-5 py-4 hover:bg-blue-500/[0.03] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="font-medium text-sm text-[var(--text-primary)] truncate">{t.subject}</p>
                  <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                    {t.customerName} · {t.category.replace(/_/g, ' ')} · {formatShortDate(t.createdAt)}
                  </p>
                </div>
                <div className="flex items-center gap-4 shrink-0">
                  <span className="text-xs capitalize text-[var(--text-muted)]">{t.priority} priority</span>
                  <StatusText status={t.status} />
                </div>
              </button>
            ))}
            {tickets.length === 0 && (
              <p className="py-12 text-center text-sm text-[var(--text-muted)]">No open support tickets.</p>
            )}
          </div>
        </LiquidCard>

        <LiquidModal
          open={Boolean(selectedTicket)}
          onClose={() => setSelectedTicket(null)}
          title={selectedTicket?.subject || 'Ticket'}
          subtitle={selectedTicket ? `${selectedTicket.customerName} · ${selectedTicket.category}` : ''}
        >
          {selectedTicket && (
            <div className="space-y-4">
              <div className="rounded-2xl p-4 bg-black/[0.03] dark:bg-white/[0.04] text-xs leading-relaxed text-[var(--text-primary)]">
                {selectedTicket.message}
              </div>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Status</span>
                <select
                  value={ticketStatus}
                  onChange={(e) => setTicketStatus(e.target.value as SupportTicket['status'])}
                  className="field-input"
                >
                  <option value="open">Open</option>
                  <option value="in_progress">In progress</option>
                  <option value="resolved">Resolved</option>
                  <option value="closed">Closed</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--text-secondary)]">Admin reply</span>
                <textarea
                  rows={4}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  className="field-input"
                  placeholder="Write your response to the customer..."
                />
              </label>
              <div className="flex justify-end gap-2">
                <LiquidButton variant="ghost" onClick={() => setSelectedTicket(null)}>Cancel</LiquidButton>
                <LiquidButton
                  variant="primary"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onReplyTicket(
                        selectedTicket.id,
                        ticketStatus,
                        replyText,
                        selectedTicket.priority,
                        selectedTicket.category
                      );
                      setSelectedTicket(null);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Send className="w-3.5 h-3.5" />
                  Save response
                </LiquidButton>
              </div>
            </div>
          )}
        </LiquidModal>
      </div>
    );
  }

  if (mode === 'staff') {
    return (
      <div className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight">Staff & permissions</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              Role-based access records for technicians, billing agents, and support operators.
            </p>
          </div>
          <LiquidButton variant="primary" onClick={() => setStaffModal(true)}>
            <Plus className="w-4 h-4" />
            Add staff member
          </LiquidButton>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {staff.map((m) => (
            <LiquidCard key={m.id} className="p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-semibold">{m.fullName}</h3>
                    <p className="text-xs text-[var(--text-secondary)]">{m.email}</p>
                  </div>
                  <StatusText status={m.status} />
                </div>
                <p className="mt-3 text-xs font-medium capitalize inline-flex items-center gap-1.5 text-blue-600 dark:text-blue-400">
                  <Shield className="w-3.5 h-3.5" />
                  {m.role.replace(/_/g, ' ')}
                </p>
                <p className="mt-2 text-xs text-[var(--text-muted)]">
                  Access: {(m.permissions || []).join(' · ') || 'Standard'}
                </p>
              </div>
              <div className="mt-4 pt-3 border-t border-[var(--glass-stroke)] flex justify-end">
                <button
                  type="button"
                  onClick={() => void onDeleteStaff(m.id)}
                  className="text-xs text-red-600 dark:text-red-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Remove
                </button>
              </div>
            </LiquidCard>
          ))}
        </div>

        <LiquidModal
          open={staffModal}
          onClose={() => setStaffModal(false)}
          title="Add staff member"
          subtitle="Assign role-based permissions for your ISP operations team."
        >
          <form
            className="space-y-3.5"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                await onCreateStaff({
                  fullName: staffForm.fullName,
                  email: staffForm.email,
                  phone: staffForm.phone,
                  role: staffForm.role,
                  permissions: staffForm.permissions,
                  status: 'active',
                });
                setStaffModal(false);
                setStaffForm({ fullName: '', email: '', phone: '', role: 'technician', permissions: ['network', 'mikrotik', 'tickets'] });
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Full name</span>
              <input
                type="text"
                required
                value={staffForm.fullName}
                onChange={(e) => setStaffForm({ ...staffForm, fullName: e.target.value })}
                className="field-input"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Email</span>
              <input
                type="email"
                required
                value={staffForm.email}
                onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
                className="field-input"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Role</span>
              <select
                value={staffForm.role}
                onChange={(e) => {
                  const role = e.target.value as StaffRole;
                  const permMap: Record<StaffRole, string[]> = {
                    super_admin: ['all'],
                    admin: ['customers', 'billing', 'network', 'reports', 'staff'],
                    technician: ['network', 'mikrotik', 'bandwidth', 'tickets'],
                    billing: ['customers', 'billing', 'payments', 'reports'],
                    support: ['customers', 'tickets'],
                  };
                  setStaffForm({ ...staffForm, role, permissions: permMap[role] });
                }}
                className="field-input"
              >
                <option value="admin">Admin</option>
                <option value="technician">Technician</option>
                <option value="billing">Billing Officer</option>
                <option value="support">Support Agent</option>
              </select>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <LiquidButton type="button" variant="ghost" onClick={() => setStaffModal(false)}>Cancel</LiquidButton>
              <LiquidButton type="submit" variant="primary" disabled={busy}>Save member</LiquidButton>
            </div>
          </form>
        </LiquidModal>
      </div>
    );
  }

  // Settings View
  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-xs text-[var(--text-secondary)] mt-0.5">
          Appearance, Safaricom M-Pesa Daraja integration status, and customer portal access.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <LiquidCard className="p-5 space-y-4">
          <h2 className="font-display text-sm font-semibold">Appearance & Liquid Glass</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Switch between frosted daylight glass (default) and obsidian dark glass across every chart and table.
          </p>
          <LiquidButton variant="glass" onClick={onToggleDarkMode}>
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            Switch to {darkMode ? 'Light' : 'Dark'} Mode
          </LiquidButton>
        </LiquidCard>

        <LiquidCard className="p-5 space-y-4">
          <h2 className="font-display text-sm font-semibold">Customer self-service portal</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Customers use a completely separate interface at <span className="font-mono-num">/client</span> and{' '}
            <span className="font-mono-num">/client/login</span>.
          </p>
          <LiquidButton variant="dark" onClick={onOpenCustomerPortal}>
            <ExternalLink className="w-4 h-4" />
            Open /client portal
          </LiquidButton>
        </LiquidCard>

        <LiquidCard className="p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold">M-Pesa Daraja configuration</h2>
          <p className="text-xs text-[var(--text-secondary)] flex items-center gap-2">
            <CheckCircle2
              className={`w-4 h-4 ${
                mpesaStatus?.configured ? 'text-emerald-600' : 'text-amber-500'
              }`}
            />
            {mpesaStatus?.configured
              ? `Live server credentials active (${mpesaStatus.environment})`
              : 'Preview mode — add MPESA_* secrets on server to send live prompts'}
          </p>
          <p className="text-[11px] font-mono-num text-[var(--text-muted)]">
            Required env vars: MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET, MPESA_SHORTCODE, MPESA_PASSKEY, MPESA_CALLBACK_URL
          </p>
        </LiquidCard>

        <LiquidCard className="p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold">Starter ISP records</h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Populate sample packages (5–50 Mbps), Kenyan subscriber accounts, M-Pesa receipts, and router logs once.
          </p>
          <LiquidButton variant="glass" onClick={() => void onSeedStarterData()}>
            <Database className="w-4 h-4" />
            Load sample ISP dataset
          </LiquidButton>
        </LiquidCard>
      </div>
    </div>
  );
}
