import crypto from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { verifyBearerToken, type AuthSession } from './authService.ts';
import { isPostgresAuthoritative } from './config.ts';
import { isAdminOrOwner, hasPermission, type Permission } from './rbac.ts';
import {
  DEFAULT_PLATFORM_TENANT_KEY,
  ensureTenantRowExists,
  legacyRepository,
  type LegacyActivityLogRow,
  type LegacyCustomerRow,
  type LegacyNotificationRow,
  type LegacyPackageRow,
  type LegacyPaymentRow,
  type LegacyRouterConfigRow,
  type LegacyStaffRow,
  type LegacySubscriptionRow,
  type LegacyTicketRow,
} from './repositories/legacyRepository.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';

export const dashboardRouter = express.Router();

// Dev-preview only non-production store (never used when PostgreSQL is authoritative / in production)
interface DevDashboardBucket {
  packages: LegacyPackageRow[];
  customers: LegacyCustomerRow[];
  subscriptions: LegacySubscriptionRow[];
  payments: LegacyPaymentRow[];
  routers: LegacyRouterConfigRow[];
  tickets: LegacyTicketRow[];
  activityLogs: LegacyActivityLogRow[];
  staff: LegacyStaffRow[];
  notifications: LegacyNotificationRow[];
}

const devBuckets = new Map<string, DevDashboardBucket>();

function getDevBucket(tenantId: string): DevDashboardBucket {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('In-memory dashboard storage is forbidden in production. Configure DATABASE_URL.');
  }
  let bucket = devBuckets.get(tenantId);
  if (!bucket) {
    bucket = {
      packages: [],
      customers: [],
      subscriptions: [],
      payments: [],
      routers: [],
      tickets: [],
      activityLogs: [],
      staff: [],
      notifications: [],
    };
    devBuckets.set(tenantId, bucket);
  }
  return bucket;
}

/**
 * Resolves authoritative tenant scope ONLY from authenticated server-side session identity.
 * Never trusts client-supplied tenantId in request body or query for non-platform_owner roles.
 */
export function resolveAuthorizedTenantId(session: AuthSession, requestedTenantHeader?: string): string {
  if (session.role === 'platform_owner') {
    const candidate = (requestedTenantHeader || '').trim();
    if (candidate && /^[a-zA-Z0-9_-]{3,80}$/.test(candidate)) {
      return candidate;
    }
    return session.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
  }
  return session.tenantId || DEFAULT_PLATFORM_TENANT_KEY;
}

async function requireDashboardAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const session = await verifyBearerToken(req.headers.authorization);
  if (!session) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  req.authSession = session;
  next();
}

function requirePerm(permission: Permission) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const session = req.authSession;
    if (!session) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (session.role === 'platform_owner' || hasPermission(session.role, permission)) {
      next();
      return;
    }
    res.status(403).json({ error: 'Insufficient permissions for this action.' });
  };
}

function getTenant(req: express.Request): string {
  const headerVal = typeof req.headers['x-tenant-id'] === 'string' ? req.headers['x-tenant-id'] : undefined;
  return resolveAuthorizedTenantId(req.authSession!, headerVal);
}

function actorOwnerId(req: express.Request): string {
  return req.authSession!.userId;
}

function makeShortId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

function safeErr(err: unknown): string {
  if (err instanceof Error) return err.message;
  return 'Database operation failed.';
}

dashboardRouter.use(requireDashboardAuth);

// --- Packages ---
dashboardRouter.get('/packages', async (req, res) => {
  try {
    const tenantId = getTenant(req);
    const availableOnly = req.query.availableOnly === 'true';
    const items = isPostgresAuthoritative()
      ? await legacyRepository.listPackages(tenantId, availableOnly)
      : getDevBucket(tenantId).packages.filter((p) => !availableOnly || p.available);
    res.json({ items });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

const pkgSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  name: z.string().min(2).max(80),
  downloadMbps: z.coerce.number().min(1).max(10000),
  uploadMbps: z.coerce.number().min(1).max(10000),
  priceKes: z.coerce.number().min(0).max(10_000_000),
  durationDays: z.coerce.number().min(0).max(3650).default(30),
  durationMinutes: z.coerce.number().min(1).max(527040).optional(),
  durationLabel: z.string().max(40).optional(),
  billingCycle: z.enum(['hourly', 'daily', 'weekly', 'monthly', 'custom']),
  description: z.string().max(400).default(''),
  available: z.boolean().default(true),
  dataAllowanceGb: z.coerce.number().min(0).max(100000).default(0),
});

dashboardRouter.post('/packages', requirePerm('packages:manage'), async (req, res) => {
  const parsed = pkgSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid package fields.' });
    return;
  }
  try {
    const tenantId = getTenant(req);
    const ownerId = actorOwnerId(req);
    const id = parsed.data.id || makeShortId('pkg');
    const durationMinutes = parsed.data.durationMinutes || Math.max(60, Math.round(parsed.data.durationDays * 1440));
    const durationLabel =
      parsed.data.durationLabel ||
      (durationMinutes < 1440
        ? `${Math.round(durationMinutes / 60)} Hour${Math.round(durationMinutes / 60) === 1 ? '' : 's'}`
        : `${parsed.data.durationDays} Day${parsed.data.durationDays === 1 ? '' : 's'}`);
    const payload = { ...parsed.data, id, durationMinutes, durationLabel };
    const saved = isPostgresAuthoritative()
      ? await legacyRepository.upsertPackage(tenantId, ownerId, payload)
      : (() => {
          const b = getDevBucket(tenantId);
          const row: LegacyPackageRow = { ...payload, ownerId, createdAt: new Date().toISOString() };
          b.packages = [row, ...b.packages.filter((x) => x.id !== id)];
          return row;
        })();
    res.status(201).json({ item: saved, id: saved.id });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.put('/packages/:id', requirePerm('packages:manage'), async (req, res) => {
  const parsed = pkgSchema.safeParse({ ...req.body, id: req.params.id });
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid package fields.' });
    return;
  }
  try {
    const tenantId = getTenant(req);
    const ownerId = actorOwnerId(req);
    const durationMinutes = parsed.data.durationMinutes || Math.max(60, Math.round(parsed.data.durationDays * 1440));
    const durationLabel =
      parsed.data.durationLabel ||
      (durationMinutes < 1440
        ? `${Math.round(durationMinutes / 60)} Hour${Math.round(durationMinutes / 60) === 1 ? '' : 's'}`
        : `${parsed.data.durationDays} Day${parsed.data.durationDays === 1 ? '' : 's'}`);
    const payload = { ...parsed.data, id: req.params.id, durationMinutes, durationLabel };
    const saved = isPostgresAuthoritative()
      ? await legacyRepository.upsertPackage(tenantId, ownerId, payload)
      : (() => {
          const b = getDevBucket(tenantId);
          const row: LegacyPackageRow = { ...payload, ownerId, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
          b.packages = [row, ...b.packages.filter((x) => x.id !== req.params.id)];
          return row;
        })();
    res.json({ item: saved, id: saved.id });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.delete('/packages/:id', requirePerm('packages:manage'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    if (isPostgresAuthoritative()) {
      await legacyRepository.deletePackage(tenantId, req.params.id);
    } else {
      const b = getDevBucket(tenantId);
      b.packages = b.packages.filter((x) => x.id !== req.params.id);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

// --- Customers ---
dashboardRouter.get('/customers/me', async (req, res) => {
  try {
    const tenantId = getTenant(req);
    const uid = req.authSession!.userId;
    const item = isPostgresAuthoritative()
      ? await legacyRepository.getCustomerByAuthUid(tenantId, uid)
      : getDevBucket(tenantId).customers.find((c) => c.authUid === uid) || null;
    res.json({ item });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.get('/customers', requirePerm('customers:manage'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    const items = isPostgresAuthoritative()
      ? await legacyRepository.listCustomers(tenantId)
      : getDevBucket(tenantId).customers;
    res.json({ items });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

const customerSchema = z.object({
  accountNumber: z.string().min(2).max(40),
  fullName: z.string().min(2).max(120),
  phone: z.string().min(5).max(32),
  email: z.string().max(160).default(''),
  location: z.string().max(160).default(''),
  estate: z.string().max(120).default(''),
  installationDate: z.string().max(32).optional(),
  packageId: z.string().max(120).default(''),
  packageName: z.string().max(120).default(''),
  monthlyAmountKes: z.coerce.number().min(0).max(10_000_000).default(0),
  routerMac: z.string().max(40).default(''),
  ipAddress: z.string().max(45).default(''),
  connectionMethod: z.enum(['PPPoE', 'Static IP', 'DHCP', 'Hotspot']).default('Hotspot'),
  switchPort: z.string().max(80).default('Switch A · Port 1'),
  status: z.enum(['active', 'suspended', 'overdue', 'pending', 'disconnected']).default('active'),
  balanceKes: z.coerce.number().min(0).max(10_000_000).default(0),
  expiryDate: z.string().optional(),
  dataUsedGb: z.coerce.number().min(0).default(0),
  downloadMbps: z.coerce.number().min(1).default(10),
  uploadMbps: z.coerce.number().min(1).default(5),
  authUid: z.string().max(128).default(''),
});

dashboardRouter.post('/customers', requirePerm('customers:manage'), async (req, res) => {
  const parsed = customerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid customer fields.' });
    return;
  }
  try {
    const tenantId = getTenant(req);
    const ownerId = actorOwnerId(req);
    const rowInput = {
      ...parsed.data,
      installationDate: parsed.data.installationDate || new Date().toISOString().slice(0, 10),
      expiryDate: parsed.data.expiryDate || new Date(Date.now() + 30 * 86400_000).toISOString(),
    };
    const item = isPostgresAuthoritative()
      ? await legacyRepository.createCustomer(tenantId, ownerId, rowInput)
      : (() => {
          const b = getDevBucket(tenantId);
          const row: LegacyCustomerRow = { id: makeShortId('cust'), ...rowInput, ownerId, createdAt: new Date().toISOString() };
          b.customers.unshift(row);
          return row;
        })();
    res.status(201).json({ item, id: item.id });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.put('/customers/:id', requirePerm('customers:manage'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    const patch = req.body as Partial<LegacyCustomerRow>;
    delete (patch as Record<string, unknown>).id;
    delete (patch as Record<string, unknown>).ownerId;
    delete (patch as Record<string, unknown>).accountNumber;
    delete (patch as Record<string, unknown>).tenantId;
    const updated = isPostgresAuthoritative()
      ? await legacyRepository.updateCustomer(tenantId, req.params.id, patch)
      : (() => {
          const b = getDevBucket(tenantId);
          const idx = b.customers.findIndex((c) => c.id === req.params.id);
          if (idx === -1) return null;
          b.customers[idx] = { ...b.customers[idx], ...patch, updatedAt: new Date().toISOString() };
          return b.customers[idx];
        })();
    if (!updated) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }
    res.json({ item: updated });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.delete('/customers/:id', requirePerm('customers:manage'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    if (isPostgresAuthoritative()) {
      await legacyRepository.deleteCustomer(tenantId, req.params.id);
    } else {
      const b = getDevBucket(tenantId);
      b.customers = b.customers.filter((c) => c.id !== req.params.id);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

// --- Subscriptions ---
dashboardRouter.get('/subscriptions', requirePerm('customers:manage'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    const items = isPostgresAuthoritative()
      ? await legacyRepository.listSubscriptions(tenantId)
      : getDevBucket(tenantId).subscriptions;
    res.json({ items });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.post('/subscriptions', requirePerm('customers:manage'), async (req, res) => {
  const schema = z.object({
    customerId: z.string().min(1),
    customerName: z.string().min(1),
    packageId: z.string().default(''),
    packageName: z.string().min(1),
    amountKes: z.coerce.number().min(0),
    startDate: z.string().min(1),
    endDate: z.string().min(1),
    status: z.enum(['active', 'expired', 'pending', 'cancelled']).default('active'),
    autoRenew: z.boolean().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid subscription fields.' });
    return;
  }
  try {
    const tenantId = getTenant(req);
    const ownerId = actorOwnerId(req);
    const item = isPostgresAuthoritative()
      ? await legacyRepository.createSubscription(tenantId, ownerId, parsed.data)
      : (() => {
          const b = getDevBucket(tenantId);
          const row: LegacySubscriptionRow = { id: makeShortId('sub'), ...parsed.data, ownerId, createdAt: new Date().toISOString() };
          b.subscriptions.unshift(row);
          return row;
        })();
    res.status(201).json({ item, id: item.id });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

// --- Payments ---
dashboardRouter.get('/payments', async (req, res) => {
  try {
    const session = req.authSession!;
    const tenantId = getTenant(req);
    const isPrivileged = isAdminOrOwner(session.role) || hasPermission(session.role, 'payments:read');
    // Customers ALWAYS see only their own payment records
    const authUid = isPrivileged ? (typeof req.query.authUid === 'string' ? req.query.authUid : undefined) : session.userId;
    const items = isPostgresAuthoritative()
      ? await legacyRepository.listPayments(tenantId, { authUid })
      : getDevBucket(tenantId).payments.filter((p) => !authUid || p.authUid === authUid);
    res.json({ items });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.post('/payments', requirePerm('payments:simulate'), async (req, res) => {
  const schema = z.object({
    customerId: z.string().min(1),
    customerName: z.string().min(1),
    accountNumber: z.string().default(''),
    phone: z.string().default(''),
    amountKes: z.coerce.number().min(0).max(10_000_000),
    mpesaReceipt: z.string().default(''),
    method: z.enum(['mpesa', 'cash', 'bank']).default('mpesa'),
    status: z.enum(['completed', 'pending', 'failed']).default('pending'),
    reference: z.string().default(''),
    authUid: z.string().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid payment fields.' });
    return;
  }
  try {
    const tenantId = getTenant(req);
    const ownerId = actorOwnerId(req);
    const item = isPostgresAuthoritative()
      ? await legacyRepository.createPayment(tenantId, ownerId, parsed.data)
      : (() => {
          const b = getDevBucket(tenantId);
          const row: LegacyPaymentRow = { id: makeShortId('pay'), ...parsed.data, ownerId, createdAt: new Date().toISOString() };
          b.payments.unshift(row);
          return row;
        })();
    res.status(201).json({ item, id: item.id });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

// --- Routers ---
dashboardRouter.get('/routers', requirePerm('routers:read'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    const items = isPostgresAuthoritative()
      ? await legacyRepository.listDashboardRouters(tenantId)
      : getDevBucket(tenantId).routers;
    res.json({ items });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.post('/routers', requirePerm('routers:manage'), async (req, res) => {
  const schema = z.object({
    id: z.string().max(120).optional(),
    name: z.string().min(2).max(80),
    host: z.string().min(3).max(120),
    apiPort: z.coerce.number().int().min(1).max(65535),
    protocol: z.enum(['api', 'api-ssl', 'rest']),
    username: z.string().max(64).default('fleitexlink-api'),
    location: z.string().max(120).default('Main Distribution Rack'),
    wanInterface: z.string().max(64).default('ether1'),
    uplinkProvider: z.string().max(120).default(''),
    status: z.enum(['online', 'offline', 'degraded', 'unverified']).default('unverified'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid router configuration.' });
    return;
  }
  try {
    const tenantId = getTenant(req);
    const ownerId = actorOwnerId(req);
    const id = parsed.data.id || 'mikrotik-hap-lite-main';
    // Platform-owner sessions may not have a tenant yet. Initialise the
    // deterministic default workspace before inserting its first router so
    // routers.tenant_id always references a real tenants.id row.
    if (isPostgresAuthoritative()) {
      await ensureTenantRowExists(tenantId);
    }
    const item = isPostgresAuthoritative()
      ? await legacyRepository.upsertDashboardRouter(tenantId, ownerId, { ...parsed.data, id })
      : (() => {
          const b = getDevBucket(tenantId);
          const row: LegacyRouterConfigRow = { ...parsed.data, id, ownerId, createdAt: new Date().toISOString() };
          b.routers = [row, ...b.routers.filter((r) => r.id !== id)];
          return row;
        })();
    res.json({ item, id: item.id });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

// --- Support Tickets ---
dashboardRouter.get('/tickets', async (req, res) => {
  try {
    const session = req.authSession!;
    const tenantId = getTenant(req);
    const isPrivileged = isAdminOrOwner(session.role) || hasPermission(session.role, 'customers:manage');
    const authUid = isPrivileged ? (typeof req.query.authUid === 'string' ? req.query.authUid : undefined) : session.userId;
    const items = isPostgresAuthoritative()
      ? await legacyRepository.listTickets(tenantId, { authUid })
      : getDevBucket(tenantId).tickets.filter((t) => !authUid || t.authUid === authUid);
    res.json({ items });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.post('/tickets', async (req, res) => {
  const schema = z.object({
    customerId: z.string().default(''),
    customerName: z.string().min(1).max(120),
    subject: z.string().min(2).max(160),
    message: z.string().min(2).max(2000),
    category: z.enum(['connectivity', 'billing', 'package_change', 'hardware', 'other']).default('other'),
    priority: z.enum(['low', 'normal', 'high']).default('normal'),
    status: z.enum(['open', 'in_progress', 'resolved', 'closed']).default('open'),
    reply: z.string().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ticket fields.' });
    return;
  }
  try {
    const session = req.authSession!;
    const tenantId = getTenant(req);
    const rowData = { ...parsed.data, authUid: session.userId };
    const item = isPostgresAuthoritative()
      ? await legacyRepository.createTicket(tenantId, session.userId, rowData)
      : (() => {
          const b = getDevBucket(tenantId);
          const row: LegacyTicketRow = { id: makeShortId('tkt'), ...rowData, ownerId: session.userId, createdAt: new Date().toISOString() };
          b.tickets.unshift(row);
          return row;
        })();
    res.status(201).json({ item, id: item.id });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.put('/tickets/:id', requirePerm('customers:manage'), async (req, res) => {
  const schema = z.object({
    status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(),
    priority: z.enum(['low', 'normal', 'high']).optional(),
    reply: z.string().max(2000).optional(),
    category: z.enum(['connectivity', 'billing', 'package_change', 'hardware', 'other']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ticket update.' });
    return;
  }
  try {
    const tenantId = getTenant(req);
    const item = isPostgresAuthoritative()
      ? await legacyRepository.updateTicket(tenantId, req.params.id, parsed.data)
      : (() => {
          const b = getDevBucket(tenantId);
          const idx = b.tickets.findIndex((t) => t.id === req.params.id);
          if (idx === -1) return null;
          b.tickets[idx] = { ...b.tickets[idx], ...parsed.data, updatedAt: new Date().toISOString() };
          return b.tickets[idx];
        })();
    if (!item) {
      res.status(404).json({ error: 'Ticket not found.' });
      return;
    }
    res.json({ item });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

// --- Activity Logs ---
dashboardRouter.get('/activity-logs', requirePerm('audit:read'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    const items = isPostgresAuthoritative()
      ? await legacyRepository.listActivityLogs(tenantId)
      : getDevBucket(tenantId).activityLogs;
    res.json({ items });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.post('/activity-logs', requirePerm('customers:manage'), async (req, res) => {
  const schema = z.object({
    type: z.enum(['payment', 'activation', 'disconnection', 'alert', 'router', 'package', 'ticket']),
    title: z.string().min(2).max(160),
    description: z.string().max(500).default(''),
    severity: z.enum(['info', 'success', 'warning', 'critical']).default('info'),
    customerId: z.string().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid log fields.' });
    return;
  }
  try {
    const session = req.authSession!;
    const tenantId = getTenant(req);
    const item = isPostgresAuthoritative()
      ? await legacyRepository.createActivityLog(tenantId, session.email || 'admin', session.role, parsed.data)
      : (() => {
          const b = getDevBucket(tenantId);
          const row: LegacyActivityLogRow = { id: makeShortId('log'), ...parsed.data, ownerId: session.userId, createdAt: new Date().toISOString() };
          b.activityLogs.unshift(row);
          return row;
        })();
    res.status(201).json({ item, id: item.id });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

// --- Staff ---
dashboardRouter.get('/staff', requirePerm('tenant:manage_users'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    const items = isPostgresAuthoritative()
      ? await legacyRepository.listStaffMembers(tenantId)
      : getDevBucket(tenantId).staff;
    res.json({ items });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.post('/staff', requirePerm('tenant:manage_users'), async (req, res) => {
  const schema = z.object({
    fullName: z.string().min(2).max(120),
    email: z.string().email().max(160),
    phone: z.string().max(32).default(''),
    role: z.enum(['super_admin', 'admin', 'technician', 'billing', 'support']).default('technician'),
    permissions: z.array(z.string()).max(10).default([]),
    status: z.enum(['active', 'invited', 'suspended']).default('active'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid staff fields.' });
    return;
  }
  try {
    const tenantId = getTenant(req);
    const ownerId = actorOwnerId(req);
    const item = isPostgresAuthoritative()
      ? await legacyRepository.createStaffMember(tenantId, ownerId, parsed.data)
      : (() => {
          const b = getDevBucket(tenantId);
          const row: LegacyStaffRow = { id: makeShortId('stf'), ...parsed.data, ownerId, createdAt: new Date().toISOString() };
          b.staff.unshift(row);
          return row;
        })();
    res.status(201).json({ item, id: item.id });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.delete('/staff/:id', requirePerm('tenant:manage_users'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    if (isPostgresAuthoritative()) {
      await legacyRepository.deleteStaffMember(tenantId, req.params.id);
    } else {
      const b = getDevBucket(tenantId);
      b.staff = b.staff.filter((s) => s.id !== req.params.id);
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

// --- Notifications ---
dashboardRouter.get('/notifications', async (req, res) => {
  try {
    const session = req.authSession!;
    const tenantId = getTenant(req);
    const isPrivileged = isAdminOrOwner(session.role);
    const authUid = isPrivileged ? (typeof req.query.authUid === 'string' ? req.query.authUid : undefined) : session.userId;
    const items = isPostgresAuthoritative()
      ? await legacyRepository.listDashboardNotifications(tenantId, { authUid })
      : getDevBucket(tenantId).notifications.filter((n) => !authUid || n.authUid === authUid);
    res.json({ items });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

dashboardRouter.post('/notifications/:id/read', async (req, res) => {
  try {
    const tenantId = getTenant(req);
    if (isPostgresAuthoritative()) {
      await legacyRepository.markNotificationRead(tenantId, req.params.id);
    } else {
      const b = getDevBucket(tenantId);
      const n = b.notifications.find((x) => x.id === req.params.id);
      if (n) n.read = true;
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});

// --- Idempotent Starter Workspace Seed (Admin Only, PostgreSQL-backed) ---
dashboardRouter.post('/seed-starter', requirePerm('packages:manage'), async (req, res) => {
  try {
    const tenantId = getTenant(req);
    const ownerId = actorOwnerId(req);
    const ts = new Date().toISOString();
    const expiryActive = new Date(Date.now() + 21 * 86400_000).toISOString();
    const expirySoon = new Date(Date.now() + 3 * 86400_000).toISOString();
    const expiryPast = new Date(Date.now() - 4 * 86400_000).toISOString();

    if (isPostgresAuthoritative()) {
      await ensureTenantRowExists(tenantId);
    }

    const pkgs: Array<Omit<LegacyPackageRow, 'ownerId' | 'createdAt' | 'updatedAt'>> = [
      { id: 'pkg-5m', name: 'Basic 5 Mbps', downloadMbps: 5, uploadMbps: 3, priceKes: 1500, durationDays: 30, durationMinutes: 43200, durationLabel: '30 Days', billingCycle: 'monthly', description: 'Reliable browsing, email, and WhatsApp for single rooms.', available: true, dataAllowanceGb: 0 },
      { id: 'pkg-10m', name: 'Home 10 Mbps', downloadMbps: 10, uploadMbps: 5, priceKes: 2200, durationDays: 30, durationMinutes: 43200, durationLabel: '30 Days', billingCycle: 'monthly', description: 'Smooth HD streaming and remote work for households.', available: true, dataAllowanceGb: 0 },
      { id: 'pkg-15m', name: 'Family 15 Mbps', downloadMbps: 15, uploadMbps: 8, priceKes: 2900, durationDays: 30, durationMinutes: 43200, durationLabel: '30 Days', billingCycle: 'monthly', description: 'Multi-device home broadband with low latency.', available: true, dataAllowanceGb: 0 },
      { id: 'pkg-20m', name: 'Plus 20 Mbps', downloadMbps: 20, uploadMbps: 10, priceKes: 3500, durationDays: 30, durationMinutes: 43200, durationLabel: '30 Days', billingCycle: 'monthly', description: 'High-speed Wi-Fi for smart TVs, Zoom calls, and offices.', available: true, dataAllowanceGb: 0 },
    ];

    const custs: Array<Omit<LegacyCustomerRow, 'ownerId' | 'createdAt' | 'updatedAt'>> = [
      { id: 'cust-1', accountNumber: 'STL-0101-K1', fullName: 'Brian Kamau', phone: '0712345678', email: 'brian.kamau@example.co.ke', location: 'Plot 14, Ring Road', estate: 'Kilimani', installationDate: '2026-08-12', packageId: 'pkg-20m', packageName: 'Plus 20 Mbps', monthlyAmountKes: 3500, routerMac: 'C4:AD:34:8B:12:A1', ipAddress: '192.168.88.21', connectionMethod: 'PPPoE', switchPort: 'Switch A · Port 2', status: 'active', balanceKes: 0, expiryDate: expiryActive, dataUsedGb: 214, downloadMbps: 20, uploadMbps: 10, authUid: '' },
      { id: 'cust-2', accountNumber: 'STL-0102-M2', fullName: 'Faith Wanjiku', phone: '0722987654', email: 'faith.wanjiku@example.co.ke', location: 'Apartment 4B, Acacia Ct', estate: 'Kileleshwa', installationDate: '2026-09-02', packageId: 'pkg-10m', packageName: 'Home 10 Mbps', monthlyAmountKes: 2200, routerMac: 'D8:0D:17:4C:9E:04', ipAddress: '192.168.88.24', connectionMethod: 'PPPoE', switchPort: 'Switch A · Port 5', status: 'active', balanceKes: 0, expiryDate: expirySoon, dataUsedGb: 138, downloadMbps: 10, uploadMbps: 5, authUid: '' },
      { id: 'cust-3', accountNumber: 'STL-0103-O3', fullName: 'David Ochieng', phone: '0110445566', email: 'david.ochieng@example.co.ke', location: 'Block C, Valley View', estate: 'Lavington', installationDate: '2026-07-19', packageId: 'pkg-15m', packageName: 'Family 15 Mbps', monthlyAmountKes: 2900, routerMac: 'B8:69:F4:7A:33:11', ipAddress: '192.168.88.31', connectionMethod: 'Static IP', switchPort: 'Switch B · Port 1', status: 'overdue', balanceKes: 2900, expiryDate: expiryPast, dataUsedGb: 392, downloadMbps: 15, uploadMbps: 8, authUid: '' },
    ];

    if (isPostgresAuthoritative()) {
      for (const p of pkgs) await legacyRepository.upsertPackage(tenantId, ownerId, p);
      for (const c of custs) await legacyRepository.createCustomer(tenantId, ownerId, c);
      await legacyRepository.createPayment(tenantId, ownerId, {
        id: 'pay-1',
        customerId: 'cust-1',
        customerName: 'Brian Kamau',
        accountNumber: 'STL-0101-K1',
        phone: '254712345678',
        amountKes: 3500,
        mpesaReceipt: 'ULM8K42P1X',
        method: 'mpesa',
        status: 'completed',
        reference: 'Monthly Renewal',
        authUid: '',
      });
      await operationsRepository.recordAuditLog({
        tenantId,
        actorEmail: req.authSession?.email || 'admin',
        actorRole: req.authSession?.role || 'admin',
        action: 'workspace.seeded',
        targetType: 'tenant',
        targetId: tenantId,
        summary: 'Idempotently populated starter ISP workspace records.',
      });
    } else {
      const b = getDevBucket(tenantId);
      for (const p of pkgs) {
        if (!b.packages.some((x) => x.id === p.id)) b.packages.push({ ...p, ownerId, createdAt: ts });
      }
      for (const c of custs) {
        if (!b.customers.some((x) => x.id === c.id)) b.customers.push({ ...c, ownerId, createdAt: ts });
      }
      if (!b.payments.some((x) => x.id === 'pay-1')) {
        b.payments.push({
          id: 'pay-1',
          customerId: 'cust-1',
          customerName: 'Brian Kamau',
          accountNumber: 'STL-0101-K1',
          phone: '254712345678',
          amountKes: 3500,
          mpesaReceipt: 'ULM8K42P1X',
          method: 'mpesa',
          status: 'completed',
          reference: 'Monthly Renewal',
          authUid: '',
          ownerId,
          createdAt: ts,
        });
      }
    }

    res.json({ ok: true, packagesSeeded: pkgs.length, customersSeeded: custs.length });
  } catch (err) {
    res.status(503).json({ error: safeErr(err) });
  }
});
