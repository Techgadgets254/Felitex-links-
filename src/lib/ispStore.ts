import { apiRequest } from './apiClient.ts';
import type {
  ActivityLog,
  Customer,
  InternetPackage,
  Payment,
  RouterConfig,
  ServiceNotification,
  StaffMember,
  Subscription,
  SupportTicket,
} from '../types/isp.ts';

/**
 * Authoritative Business-Data Client (Phase 2B).
 *
 * ALL ISP business data (packages, customers, subscriptions, payments,
 * router configurations, tickets, activity logs, staff, notifications)
 * is routed exclusively through authenticated backend APIs backed by PostgreSQL.
 *
 * Firestore is NO LONGER used as storage for application business data.
 * Tenant scope is resolved strictly on the server from verified auth identity.
 */

export function newDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

// --- Read operations ---

export async function fetchPackages(availableOnly = false): Promise<InternetPackage[]> {
  const res = await apiRequest<{ items: InternetPackage[] }>(
    `/api/dashboard/packages${availableOnly ? '?availableOnly=true' : ''}`
  );
  return res.items || [];
}

export async function fetchCustomers(): Promise<Customer[]> {
  const res = await apiRequest<{ items: Customer[] }>('/api/dashboard/customers');
  return res.items || [];
}

export async function fetchMyCustomerRecord(_uid: string): Promise<Customer | null> {
  const res = await apiRequest<{ item: Customer | null }>('/api/dashboard/customers/me');
  return res.item || null;
}

export async function fetchSubscriptions(): Promise<Subscription[]> {
  const res = await apiRequest<{ items: Subscription[] }>('/api/dashboard/subscriptions');
  return res.items || [];
}

export async function fetchPayments(authUid?: string): Promise<Payment[]> {
  const qs = authUid ? `?authUid=${encodeURIComponent(authUid)}` : '';
  const res = await apiRequest<{ items: Payment[] }>(`/api/dashboard/payments${qs}`);
  return res.items || [];
}

export async function fetchRouterConfigs(): Promise<RouterConfig[]> {
  const res = await apiRequest<{ items: RouterConfig[] }>('/api/dashboard/routers');
  return res.items || [];
}

export async function fetchTickets(authUid?: string): Promise<SupportTicket[]> {
  const qs = authUid ? `?authUid=${encodeURIComponent(authUid)}` : '';
  const res = await apiRequest<{ items: SupportTicket[] }>(`/api/dashboard/tickets${qs}`);
  return res.items || [];
}

export async function fetchActivityLogs(): Promise<ActivityLog[]> {
  const res = await apiRequest<{ items: ActivityLog[] }>('/api/dashboard/activity-logs');
  return res.items || [];
}

export async function fetchStaffMembers(): Promise<StaffMember[]> {
  const res = await apiRequest<{ items: StaffMember[] }>('/api/dashboard/staff');
  return res.items || [];
}

export async function fetchNotifications(authUid?: string): Promise<ServiceNotification[]> {
  const qs = authUid ? `?authUid=${encodeURIComponent(authUid)}` : '';
  const res = await apiRequest<{ items: ServiceNotification[] }>(`/api/dashboard/notifications${qs}`);
  return res.items || [];
}

// --- Write operations ---

export async function savePackage(
  pkg: Omit<InternetPackage, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  existingId?: string
) {
  const path = existingId ? `/api/dashboard/packages/${encodeURIComponent(existingId)}` : '/api/dashboard/packages';
  const method = existingId ? 'PUT' : 'POST';
  const res = await apiRequest<{ id: string }>(path, {
    method,
    body: JSON.stringify(pkg),
  });
  return res.id;
}

export async function deletePackage(id: string) {
  await apiRequest(`/api/dashboard/packages/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function createCustomer(data: Omit<Customer, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>) {
  const res = await apiRequest<{ id: string }>('/api/dashboard/customers', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.id;
}

export async function updateCustomer(
  id: string,
  patch: Partial<Omit<Customer, 'id' | 'ownerId' | 'createdAt' | 'accountNumber'>>
) {
  await apiRequest(`/api/dashboard/customers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export async function deleteCustomer(id: string) {
  await apiRequest(`/api/dashboard/customers/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function createPayment(data: Omit<Payment, 'id' | 'ownerId' | 'createdAt'>) {
  const res = await apiRequest<{ id: string }>('/api/dashboard/payments', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.id;
}

export async function createSubscription(data: Omit<Subscription, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>) {
  const res = await apiRequest<{ id: string }>('/api/dashboard/subscriptions', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.id;
}

export async function saveRouterConfig(
  data: Omit<RouterConfig, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  existingId?: string
) {
  const res = await apiRequest<{ id: string }>('/api/dashboard/routers', {
    method: 'POST',
    body: JSON.stringify({ ...data, id: existingId || 'mikrotik-hap-lite-main' }),
  });
  return res.id;
}

export async function createActivityLog(data: Omit<ActivityLog, 'id' | 'ownerId' | 'createdAt'>) {
  const res = await apiRequest<{ id: string }>('/api/dashboard/activity-logs', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.id;
}

export async function createTicket(data: Omit<SupportTicket, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>) {
  const res = await apiRequest<{ id: string }>('/api/dashboard/tickets', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.id;
}

export async function updateTicket(
  id: string,
  patch: Pick<SupportTicket, 'status' | 'priority' | 'reply' | 'category'>
) {
  await apiRequest(`/api/dashboard/tickets/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
}

export async function createStaffMember(data: Omit<StaffMember, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>) {
  const res = await apiRequest<{ id: string }>('/api/dashboard/staff', {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return res.id;
}

export async function deleteStaffMember(id: string) {
  await apiRequest(`/api/dashboard/staff/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function markNotificationRead(id: string) {
  await apiRequest(`/api/dashboard/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
}

export async function seedStarterIspData() {
  await apiRequest('/api/dashboard/seed-starter', { method: 'POST' });
}
