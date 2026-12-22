import fs from 'node:fs';
import path from 'node:path';
import { getApps, getApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import {
  authenticateByPassword,
  bootstrapPlatformOwnerFromEnv,
  lookupPersistentSession,
  revokePersistentSession,
  updateAccountPasswordByAccountNumber,
  upsertCustomerCredentialAccount,
  hashPassword,
  verifyPassword,
} from './authStore.ts';
import { isPostgresAuthoritative } from './config.ts';
import { hashToken } from './cryptoService.ts';
import { authRepository } from './repositories/authRepository.ts';
import { operationsRepository } from './repositories/operationsRepository.ts';
import type { AppRole } from './rbac.ts';

export interface AuthSession {
  userId: string;
  email?: string;
  phone?: string;
  fullName: string;
  role: AppRole;
  tenantId: string | null;
  emailVerified: boolean;
  accountNumber?: string;
  provider: 'firebase' | 'password_session';
}

const BOOTSTRAP_ADMIN_EMAIL = (process.env.PLATFORM_OWNER_EMAIL || 'techgadgetsk@gmail.com').trim().toLowerCase();

// Run idempotent platform_owner env bootstrap when module loads in non-PG dev preview mode (no hardcoded passwords!)
if (!isPostgresAuthoritative()) {
  bootstrapPlatformOwnerFromEnv();
}

/**
 * Idempotent PostgreSQL startup provisioning for the platform_owner account.
 * - Reads PLATFORM_OWNER_EMAIL and PLATFORM_OWNER_PASSWORD exclusively from env.
 * - Never overwrites an existing account's password on restart.
 * - Never escalates a non-owner account silently.
 * - Records provisioning events in audit_logs.
 * - Fails safely when production credentials are invalid or missing.
 */
export async function bootstrapPlatformOwnerInPostgres(env: NodeJS.ProcessEnv = process.env): Promise<{
  status: 'created' | 'already_exists' | 'skipped_no_env' | 'conflict_non_owner';
  email?: string;
}> {
  const email = (env.PLATFORM_OWNER_EMAIL || '').trim().toLowerCase();
  const password = env.PLATFORM_OWNER_PASSWORD || '';
  const isProd = env.NODE_ENV === 'production';

  if (!email && !password) {
    if (isProd) {
      throw new Error('PLATFORM_OWNER_EMAIL and PLATFORM_OWNER_PASSWORD are required to bootstrap platform_owner in production.');
    }
    return { status: 'skipped_no_env' };
  }
  if (!email || !password) {
    throw new Error('Both PLATFORM_OWNER_EMAIL and PLATFORM_OWNER_PASSWORD must be provided together.');
  }
  if (password.length < 12) {
    throw new Error('PLATFORM_OWNER_PASSWORD must be at least 12 characters long.');
  }

  const existing = await authRepository.findByEmail(email);
  if (existing) {
    if (existing.role !== 'platform_owner') {
      await operationsRepository.recordAuditLog({
        tenantId: null,
        actorEmail: 'system',
        actorRole: 'system',
        action: 'platform_owner.bootstrap_conflict',
        targetType: 'auth_account',
        targetId: existing.id,
        summary: `Skipped bootstrap for ${email}: existing account holds role '${existing.role}'.`,
      });
      return { status: 'conflict_non_owner', email };
    }
    // Never overwrite existing platform owner's password on restart
    return { status: 'already_exists', email };
  }

  const { salt, hash } = hashPassword(password);
  const created = await authRepository.create({
    tenantId: null,
    email,
    fullName: env.PLATFORM_OWNER_NAME?.trim() || 'Platform Owner',
    role: 'platform_owner',
    passwordSalt: salt,
    passwordHash: hash,
    emailVerified: true,
  });
  await operationsRepository.recordAuditLog({
    tenantId: null,
    actorEmail: 'system',
    actorRole: 'system',
    action: 'platform_owner.bootstrapped',
    targetType: 'auth_account',
    targetId: created.id,
    summary: `Idempotently provisioned platform_owner account (${email}) from environment variables.`,
  });
  return { status: 'created', email };
}

function loadFirebaseProjectId(): string | null {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
    return parsed.projectId && parsed.projectId !== 'remixed-project-id' ? parsed.projectId : null;
  } catch {
    return null;
  }
}

export function getFirebaseAdminAuth() {
  const projectId = loadFirebaseProjectId();
  if (!projectId) return null;
  try {
    const app = getApps().length ? getApp() : initializeApp({ projectId });
    return getAuth(app);
  } catch {
    return null;
  }
}

export { hashPassword, verifyPassword };

export function registerOrResetCustomerCredential(input: {
  customerId: string;
  tenantId?: string | null;
  accountNumber: string;
  phoneNormalized: string;
  fullName: string;
  email?: string;
  password: string;
}) {
  upsertCustomerCredentialAccount({
    ...input,
    tenantId: input.tenantId ?? null,
  });
}

export function createCustomerSession(identifier: string, password: string): { token: string; session: AuthSession } | null {
  const res = authenticateByPassword(identifier, password);
  if (!res.ok) return null;
  return {
    token: res.token,
    session: {
      userId: res.session.accountId,
      email: res.session.email,
      phone: res.session.phone,
      fullName: res.session.fullName,
      role: res.session.role,
      tenantId: res.session.tenantId,
      emailVerified: res.session.emailVerified,
      accountNumber: res.session.accountNumber,
      provider: 'password_session',
    },
  };
}

export function updateCustomerPassword(accountNumber: string, currentPassword: string, newPassword: string) {
  return updateAccountPasswordByAccountNumber(accountNumber, currentPassword, newPassword);
}

export function revokeSession(token: string) {
  if (isPostgresAuthoritative()) {
    void authRepository.revokeSessionByTokenHash(hashToken(token)).catch((err) => {
      console.error('[auth] Failed to revoke PostgreSQL session:', err instanceof Error ? err.message : err);
    });
    return;
  }
  revokePersistentSession(token);
}

export async function verifyBearerToken(authHeader?: string): Promise<AuthSession | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  // 1. Authoritative PostgreSQL session lookup when configured/production
  if (isPostgresAuthoritative()) {
    const pgSession = await authRepository.lookupSessionByTokenHash(hashToken(token));
    if (pgSession) {
      return {
        userId: pgSession.accountId,
        email: pgSession.email,
        phone: pgSession.phone || undefined,
        fullName: pgSession.fullName,
        role: pgSession.role,
        tenantId: pgSession.tenantId,
        emailVerified: pgSession.emailVerified,
        accountNumber: pgSession.accountNumber || undefined,
        provider: 'password_session',
      };
    }
  } else {
    // Explicit non-production dev preview JSON-WAL session lookup
    const persisted = lookupPersistentSession(token);
    if (persisted) {
      return {
        userId: persisted.accountId,
        email: persisted.email,
        phone: persisted.phone,
        fullName: persisted.fullName,
        role: persisted.role,
        tenantId: persisted.tenantId,
        emailVerified: persisted.emailVerified,
        accountNumber: persisted.accountNumber,
        provider: 'password_session',
      };
    }
  }

  // 2. Verify Firebase ID token for Google sign-in users
  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const email = (decoded.email || '').toLowerCase();
    const isVerified = Boolean(decoded.email_verified);
    const isPlatformOwner = isVerified && email === BOOTSTRAP_ADMIN_EMAIL;
    return {
      userId: decoded.uid,
      email,
      fullName: decoded.name || email.split('@')[0] || 'User',
      role: isPlatformOwner ? 'platform_owner' : 'customer',
      tenantId: null,
      emailVerified: isVerified,
      provider: 'firebase',
    };
  } catch {
    return null;
  }
}
