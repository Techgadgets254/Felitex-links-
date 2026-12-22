export const ALL_ROLES = [
  'platform_owner',
  'isp_admin',
  'manager',
  'technician',
  'billing_staff',
  'customer',
] as const;

export type AppRole = (typeof ALL_ROLES)[number];

export type Permission =
  | 'platform:manage_tenants'
  | 'platform:manage_plans'
  | 'platform:view_analytics'
  | 'platform:manage_tickets'
  | 'tenant:read'
  | 'tenant:manage_branding'
  | 'tenant:manage_users'
  | 'locations:manage'
  | 'routers:read'
  | 'routers:manage'
  | 'routers:revoke'
  | 'packages:read'
  | 'packages:manage'
  | 'customers:read'
  | 'customers:manage'
  | 'payments:read'
  | 'payments:simulate'
  | 'payments:refund'
  | 'payments:configure_gateways'
  | 'radius:configure'
  | 'sessions:read'
  | 'sessions:terminate'
  | 'audit:read'
  | 'self:read'
  | 'self:purchase';

// Least-privilege permission matrix across all 6 platform roles
export const ROLE_PERMISSIONS: Record<AppRole, ReadonlySet<Permission>> = {
  platform_owner: new Set<Permission>([
    'platform:manage_tenants',
    'platform:manage_plans',
    'platform:view_analytics',
    'platform:manage_tickets',
    'tenant:read',
    'tenant:manage_branding',
    'tenant:manage_users',
    'locations:manage',
    'routers:read',
    'routers:manage',
    'routers:revoke',
    'packages:read',
    'packages:manage',
    'customers:read',
    'customers:manage',
    'payments:read',
    'payments:simulate',
    'payments:refund',
    'payments:configure_gateways',
    'radius:configure',
    'sessions:read',
    'sessions:terminate',
    'audit:read',
  ]),
  isp_admin: new Set<Permission>([
    'tenant:read',
    'tenant:manage_branding',
    'tenant:manage_users',
    'locations:manage',
    'routers:read',
    'routers:manage',
    'routers:revoke',
    'packages:read',
    'packages:manage',
    'customers:read',
    'customers:manage',
    'payments:read',
    'payments:simulate',
    'payments:refund',
    'payments:configure_gateways',
    'radius:configure',
    'sessions:read',
    'sessions:terminate',
    'audit:read',
  ]),
  manager: new Set<Permission>([
    'tenant:read',
    'locations:manage',
    'routers:read',
    'packages:read',
    'packages:manage',
    'customers:read',
    'customers:manage',
    'payments:read',
    'sessions:read',
    'sessions:terminate',
    'audit:read',
  ]),
  technician: new Set<Permission>([
    'tenant:read',
    'routers:read',
    'routers:manage',
    'packages:read',
    'customers:read',
    'sessions:read',
    'sessions:terminate',
  ]),
  billing_staff: new Set<Permission>([
    'tenant:read',
    'packages:read',
    'customers:read',
    'payments:read',
    'payments:refund',
    'sessions:read',
  ]),
  customer: new Set<Permission>(['self:read', 'self:purchase', 'packages:read']),
};

// Roles an ISP administrator is allowed to assign within their own tenant (NEVER platform_owner)
export const TENANT_ASSIGNABLE_ROLES: ReadonlySet<AppRole> = new Set<AppRole>([
  'manager',
  'technician',
  'billing_staff',
  'customer',
]);

export function hasPermission(role: AppRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function isStaffRole(role: AppRole): boolean {
  return role !== 'customer';
}

export function isAdminOrOwner(role: AppRole): boolean {
  return role === 'platform_owner' || role === 'isp_admin';
}

export interface AuthActor {
  userId: string;
  email?: string;
  role: AppRole;
  tenantId: string | null;
  emailVerified: boolean;
}

export function authorizeTenantAction(
  actor: AuthActor | undefined,
  requestedTenantId: string,
  requiredPermission: Permission,
  options?: { requireEmailVerified?: boolean }
): { ok: true } | { ok: false; status: number; error: string } {
  if (!actor) {
    return { ok: false, status: 401, error: 'Authentication required.' };
  }
  if (!requestedTenantId || typeof requestedTenantId !== 'string') {
    return { ok: false, status: 400, error: 'Missing tenant identifier.' };
  }
  if (!hasPermission(actor.role, requiredPermission)) {
    return { ok: false, status: 403, error: `Forbidden: role "${actor.role}" lacks permission "${requiredPermission}".` };
  }
  if (options?.requireEmailVerified && !actor.emailVerified && actor.role !== 'platform_owner') {
    return {
      ok: false,
      status: 403,
      error: 'Email verification is required before performing this sensitive operation.',
    };
  }
  // Strict cross-tenant isolation: only platform_owner may target a different tenant
  if (actor.role !== 'platform_owner') {
    if (!actor.tenantId || actor.tenantId !== requestedTenantId) {
      return { ok: false, status: 403, error: 'Forbidden: cross-tenant access denied.' };
    }
  }
  return { ok: true };
}

export function normalizeRole(raw: unknown): AppRole {
  if (typeof raw === 'string' && (ALL_ROLES as readonly string[]).includes(raw)) {
    return raw as AppRole;
  }
  return 'customer';
}
