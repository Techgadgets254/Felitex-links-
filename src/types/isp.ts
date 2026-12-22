export type CustomerStatus = 'active' | 'suspended' | 'overdue' | 'pending' | 'disconnected';
export type ConnectionMethod = 'PPPoE' | 'Static IP' | 'DHCP' | 'Hotspot';
export type BillingCycle = 'hourly' | 'daily' | 'weekly' | 'monthly' | 'custom';
export type StaffRole = 'super_admin' | 'admin' | 'technician' | 'billing' | 'support';

export type AdminSection =
  | 'dashboard'
  | 'customers'
  | 'subscriptions'
  | 'billing'
  | 'payments'
  | 'network'
  | 'mikrotik'
  | 'bandwidth'
  | 'packages'
  | 'hotspot'
  | 'reports'
  | 'tickets'
  | 'staff'
  | 'settings'
  | 'saas';

export interface InternetPackage {
  id: string;
  name: string;
  downloadMbps: number;
  uploadMbps: number;
  priceKes: number;
  durationDays: number;
  durationMinutes?: number;
  durationLabel?: string;
  billingCycle: BillingCycle;
  description?: string;
  available: boolean;
  dataAllowanceGb?: number;
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface Customer {
  id: string;
  accountNumber: string;
  fullName: string;
  phone: string;
  email?: string;
  location?: string;
  estate?: string;
  installationDate?: string;
  packageId?: string;
  packageName: string;
  monthlyAmountKes: number;
  routerMac?: string;
  ipAddress?: string;
  connectionMethod: ConnectionMethod;
  switchPort?: string;
  status: CustomerStatus;
  balanceKes: number;
  expiryDate?: string;
  dataUsedGb?: number;
  downloadMbps?: number;
  uploadMbps?: number;
  authUid?: string;
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface Subscription {
  id: string;
  customerId: string;
  customerName: string;
  packageId?: string;
  packageName: string;
  amountKes: number;
  startDate: string;
  endDate: string;
  status: 'active' | 'expired' | 'pending' | 'cancelled';
  autoRenew?: boolean;
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface Payment {
  id: string;
  customerId: string;
  customerName: string;
  accountNumber?: string;
  phone?: string;
  amountKes: number;
  mpesaReceipt?: string;
  method: 'mpesa' | 'cash' | 'bank';
  status: 'completed' | 'pending' | 'failed';
  reference?: string;
  authUid?: string;
  ownerId: string;
  createdAt: string;
}

export interface RouterConfig {
  id: string;
  name: string;
  host: string;
  apiPort: number;
  protocol: 'api' | 'api-ssl' | 'rest';
  username?: string;
  location: string;
  wanInterface?: string;
  uplinkProvider?: string;
  status: 'online' | 'offline' | 'degraded' | 'unverified';
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface SupportTicket {
  id: string;
  customerId?: string;
  customerName: string;
  authUid?: string;
  subject: string;
  message: string;
  category: 'connectivity' | 'billing' | 'package_change' | 'hardware' | 'other';
  priority: 'low' | 'normal' | 'high';
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  reply?: string;
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface ActivityLog {
  id: string;
  type: 'payment' | 'activation' | 'disconnection' | 'alert' | 'router' | 'package' | 'ticket';
  title: string;
  description: string;
  severity: 'info' | 'success' | 'warning' | 'critical';
  customerId?: string;
  ownerId: string;
  createdAt: string;
}

export interface StaffMember {
  id: string;
  fullName: string;
  email: string;
  phone?: string;
  role: StaffRole;
  permissions?: string[];
  status: 'active' | 'invited' | 'suspended';
  ownerId: string;
  createdAt: string;
  updatedAt?: string;
}

export interface ServiceNotification {
  id: string;
  customerId?: string;
  authUid?: string;
  title: string;
  message: string;
  type: 'billing' | 'service' | 'maintenance' | 'package';
  read: boolean;
  ownerId: string;
  createdAt: string;
}

export interface InterfaceMetric {
  name: string;
  label: string;
  role: 'wan' | 'lan-switch' | 'lan-local' | 'wlan';
  status: 'up' | 'down';
  rxMbps: number;
  txMbps: number;
  rxBytesTotal: number;
  txBytesTotal: number;
  linkSpeed: string;
  connectedClients?: number;
}

export interface BandwidthPoint {
  timestamp: string;
  label: string;
  interfaceName: string;
  downloadMbps: number;
  uploadMbps: number;
  cpuPercent: number;
  memoryPercent: number;
}

export interface MikrotikStatusPayload {
  mode: 'live' | 'standby';
  connected: boolean;
  latencyMs: number | null;
  message: string;
  router: {
    name: string;
    model: string;
    routerOsVersion: string;
    host: string;
    apiPort: number;
    protocol: string;
    location: string;
    uplinkProvider: string;
    wanIp: string;
    wanStatus: 'up' | 'down';
    cpuPercent: number;
    memoryPercent: number;
    memoryUsedMb: number;
    memoryTotalMb: number;
    uptime: string;
    temperatureC: number;
  };
  interfaces: InterfaceMetric[];
  history: {
    daily: BandwidthPoint[];
    weekly: BandwidthPoint[];
    monthly: BandwidthPoint[];
  };
  queueLog: Array<{
    id: string;
    targetIp: string;
    customerName: string;
    rateLimit: string;
    state: 'active' | 'disabled';
    appliedAt: string;
  }>;
  lastCheckedAt: string;
}
