import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hashToken } from './cryptoService.ts';
import { TENANT_ASSIGNABLE_ROLES, normalizeRole, type AppRole } from './rbac.ts';

export interface PersistentAuthAccount {
  id: string;
  tenantId: string | null; // null exclusively for platform_owner
  firebaseUid?: string;
  email: string;
  phone?: string;
  fullName: string;
  role: AppRole;
  accountNumber?: string;
  passwordSalt: string;
  passwordHash: string;
  emailVerified: boolean;
  isActive: boolean;
  failedLoginAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PersistentAuthSession {
  id: string;
  tokenHash: string; // SHA-256 hash — plaintext bearer token never persisted
  accountId: string;
  tenantId: string | null;
  role: AppRole;
  email: string;
  fullName: string;
  phone?: string;
  accountNumber?: string;
  emailVerified: boolean;
  ipAddress?: string;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface HashedOneTimeToken {
  id: string;
  accountId: string;
  tokenHash: string;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

interface AuthStoreState {
  accounts: PersistentAuthAccount[];
  sessions: PersistentAuthSession[];
  emailVerificationTokens: HashedOneTimeToken[];
  passwordResetTokens: HashedOneTimeToken[];
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

const AUTH_STORE_PATH = path.resolve(process.cwd(), '.fleitexlink-auth-store.json');

function emptyState(): AuthStoreState {
  return {
    accounts: [],
    sessions: [],
    emailVerificationTokens: [],
    passwordResetTokens: [],
  };
}

function loadAuthStore(): AuthStoreState {
  try {
    if (fs.existsSync(AUTH_STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(AUTH_STORE_PATH, 'utf8')) as Partial<AuthStoreState>;
      return {
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        emailVerificationTokens: Array.isArray(parsed.emailVerificationTokens) ? parsed.emailVerificationTokens : [],
        passwordResetTokens: Array.isArray(parsed.passwordResetTokens) ? parsed.passwordResetTokens : [],
      };
    }
  } catch {
    // Fall back safely without crashing boot
  }
  return emptyState();
}

let state: AuthStoreState = loadAuthStore();

function persistSync() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Local JSON auth store is forbidden in production. Use PostgreSQL authRepository.');
  }
  try {
    const tmp = `${AUTH_STORE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, AUTH_STORE_PATH);
  } catch {
    // Ignore write error in read-only sandbox
  }
}

export function reloadAuthStoreFromDisk() {
  state = loadAuthStore();
}

export function __resetAuthStoreForTests(next?: AuthStoreState) {
  state = next || emptyState();
}

export function hashPassword(password: string, existingSalt?: string): { salt: string; hash: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  if (!salt || !expectedHash) return false;
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function makeUuidLikeId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

export function sanitizeAccount(account: PersistentAuthAccount) {
  return {
    id: account.id,
    tenantId: account.tenantId,
    email: account.email,
    phone: account.phone,
    fullName: account.fullName,
    role: account.role,
    accountNumber: account.accountNumber,
    emailVerified: account.emailVerified,
    isActive: account.isActive,
    lastLoginAt: account.lastLoginAt,
    createdAt: account.createdAt,
  };
}

/**
 * Bootstraps the first platform_owner account strictly from server environment variables.
 * Never publicly selectable via registration endpoints.
 */
export function bootstrapPlatformOwnerFromEnv(): { created: boolean; email?: string } {
  const envEmail = process.env.PLATFORM_OWNER_EMAIL?.trim().toLowerCase() || '';
  const envPassword = process.env.PLATFORM_OWNER_PASSWORD || '';
  if (!envEmail || envPassword.length < 10) {
    return { created: false };
  }
  const existing = state.accounts.find((a) => a.role === 'platform_owner' || a.email.toLowerCase() === envEmail);
  if (existing) {
    return { created: false, email: existing.email };
  }
  const now = new Date().toISOString();
  const { salt, hash } = hashPassword(envPassword);
  state.accounts.push({
    id: makeUuidLikeId('ACC'),
    tenantId: null,
    email: envEmail,
    fullName: 'Platform Owner',
    role: 'platform_owner',
    passwordSalt: salt,
    passwordHash: hash,
    emailVerified: true,
    isActive: true,
    failedLoginAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    createdAt: now,
    updatedAt: now,
  });
  persistSync();
  return { created: true, email: envEmail };
}

export function findAccountByEmail(email: string): PersistentAuthAccount | undefined {
  const normalized = email.trim().toLowerCase();
  return state.accounts.find((a) => a.email.toLowerCase() === normalized);
}

export function findAccountById(id: string): PersistentAuthAccount | undefined {
  return state.accounts.find((a) => a.id === id);
}

export function listTenantAccounts(tenantId: string) {
  return state.accounts.filter((a) => a.tenantId === tenantId).map(sanitizeAccount);
}

export function createAccount(input: {
  tenantId: string | null;
  email: string;
  phone?: string;
  fullName: string;
  role: AppRole;
  accountNumber?: string;
  password: string;
  emailVerified?: boolean;
  allowPlatformOwner?: boolean;
  persist?: boolean;
}): { ok: true; account: PersistentAuthAccount; verificationToken?: string } | { ok: false; error: string } {
  if (input.role === 'platform_owner' && !input.allowPlatformOwner) {
    return { ok: false, error: 'Cannot assign platform_owner role through this endpoint.' };
  }
  const email = input.email.trim().toLowerCase();
  if (!email || !email.includes('@')) {
    return { ok: false, error: 'A valid email address is required.' };
  }
  if (input.password.length < 8) {
    return { ok: false, error: 'Password must be at least 8 characters long.' };
  }
  if (findAccountByEmail(email)) {
    return { ok: false, error: 'An account with this email already exists.' };
  }
  if (input.role !== 'platform_owner' && !input.tenantId) {
    return { ok: false, error: 'Non-platform accounts must be bound to an ISP tenant.' };
  }

  const now = new Date().toISOString();
  const { salt, hash } = hashPassword(input.password);
  const account: PersistentAuthAccount = {
    id: makeUuidLikeId('ACC'),
    tenantId: input.role === 'platform_owner' ? null : input.tenantId,
    email,
    phone: input.phone?.trim(),
    fullName: input.fullName.trim(),
    role: input.role,
    accountNumber: input.accountNumber?.toUpperCase(),
    passwordSalt: salt,
    passwordHash: hash,
    emailVerified: Boolean(input.emailVerified),
    isActive: true,
    failedLoginAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    createdAt: now,
    updatedAt: now,
  };
  state.accounts.push(account);

  let verificationToken: string | undefined;
  if (!account.emailVerified) {
    verificationToken = crypto.randomBytes(24).toString('hex');
    state.emailVerificationTokens.push({
      id: makeUuidLikeId('EVF'),
      accountId: account.id,
      tokenHash: hashToken(verificationToken),
      expiresAt: new Date(Date.now() + VERIFY_TTL_MS).toISOString(),
      usedAt: null,
      createdAt: now,
    });
  }

  if (input.persist !== false) persistSync();
  return { ok: true, account, verificationToken };
}

export function createTenantStaffAccount(input: {
  actorRole: AppRole;
  actorTenantId: string | null;
  targetTenantId: string;
  email: string;
  fullName: string;
  phone?: string;
  role: string;
  password: string;
}) {
  const normalizedRole = normalizeRole(input.role);
  if (!TENANT_ASSIGNABLE_ROLES.has(normalizedRole)) {
    return {
      ok: false as const,
      error: 'Only manager, technician, billing_staff, or customer roles can be assigned within a tenant.',
    };
  }
  if (input.actorRole !== 'platform_owner' && input.actorTenantId !== input.targetTenantId) {
    return { ok: false as const, error: 'Forbidden: cross-tenant user creation denied.' };
  }
  return createAccount({
    tenantId: input.targetTenantId,
    email: input.email,
    fullName: input.fullName,
    phone: input.phone,
    role: normalizedRole,
    password: input.password,
    emailVerified: false,
  });
}

export function authenticateByPassword(
  identifier: string,
  password: string,
  ipAddress?: string,
  persist = true
): { ok: true; token: string; session: PersistentAuthSession } | { ok: false; error: string; locked?: boolean } {
  const clean = identifier.trim();
  const lower = clean.toLowerCase();
  const upper = clean.toUpperCase();
  const digits = clean.replace(/[\s\-()+]/g, '');
  const normalizedPhone = digits.startsWith('0') ? `254${digits.slice(1)}` : digits;

  const account = state.accounts.find(
    (a) =>
      a.email.toLowerCase() === lower ||
      (a.accountNumber && a.accountNumber.toUpperCase() === upper) ||
      (a.phone && a.phone.replace(/[\s\-()+]/g, '') === normalizedPhone)
  );

  if (!account || !account.isActive) {
    return { ok: false, error: 'Invalid credentials.' };
  }

  if (account.lockedUntil && Date.parse(account.lockedUntil) > Date.now()) {
    return {
      ok: false,
      locked: true,
      error: 'Account temporarily locked due to repeated failed attempts. Try again later.',
    };
  }

  if (!verifyPassword(password, account.passwordSalt, account.passwordHash)) {
    account.failedLoginAttempts += 1;
    if (account.failedLoginAttempts >= MAX_FAILED_ATTEMPTS) {
      account.lockedUntil = new Date(Date.now() + LOCKOUT_MS).toISOString();
    }
    account.updatedAt = new Date().toISOString();
    if (persist) persistSync();
    return { ok: false, error: 'Invalid credentials.' };
  }

  account.failedLoginAttempts = 0;
  account.lockedUntil = null;
  account.lastLoginAt = new Date().toISOString();
  account.updatedAt = account.lastLoginAt;

  const token = crypto.randomBytes(32).toString('hex');
  const nowIso = new Date().toISOString();
  const session: PersistentAuthSession = {
    id: makeUuidLikeId('SES'),
    tokenHash: hashToken(token),
    accountId: account.id,
    tenantId: account.tenantId,
    role: account.role,
    email: account.email,
    fullName: account.fullName,
    phone: account.phone,
    accountNumber: account.accountNumber,
    emailVerified: account.emailVerified,
    ipAddress,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
    revokedAt: null,
    createdAt: nowIso,
  };
  state.sessions.push(session);
  // Trim very old sessions
  if (state.sessions.length > 500) {
    state.sessions = state.sessions.slice(-500);
  }
  if (persist) persistSync();
  return { ok: true, token, session };
}

export function lookupPersistentSession(token: string): PersistentAuthSession | null {
  if (!token) return null;
  const targetHash = hashToken(token);
  const found = state.sessions.find((s) => s.tokenHash === targetHash && !s.revokedAt);
  if (!found) return null;
  if (Date.parse(found.expiresAt) <= Date.now()) {
    return null;
  }
  // Always reflect latest role, tenant, and email verification state from account record
  const account = findAccountById(found.accountId);
  if (!account || !account.isActive) return null;
  return {
    ...found,
    role: account.role,
    tenantId: account.tenantId,
    emailVerified: account.emailVerified,
  };
}

export function revokePersistentSession(token: string, persist = true) {
  const targetHash = hashToken(token);
  const found = state.sessions.find((s) => s.tokenHash === targetHash);
  if (found) {
    found.revokedAt = new Date().toISOString();
    if (persist) persistSync();
  }
}

export function createPasswordResetRequest(email: string, persist = true): { resetToken?: string } {
  const account = findAccountByEmail(email);
  if (!account || !account.isActive) {
    // Do not leak whether email exists
    return {};
  }
  const resetToken = crypto.randomBytes(24).toString('hex');
  state.passwordResetTokens.push({
    id: makeUuidLikeId('RST'),
    accountId: account.id,
    tokenHash: hashToken(resetToken),
    expiresAt: new Date(Date.now() + RESET_TTL_MS).toISOString(),
    usedAt: null,
    createdAt: new Date().toISOString(),
  });
  if (persist) persistSync();
  return { resetToken };
}

export function confirmPasswordResetToken(
  token: string,
  newPassword: string,
  persist = true
): { ok: true } | { ok: false; error: string } {
  if (newPassword.length < 8) {
    return { ok: false, error: 'New password must be at least 8 characters long.' };
  }
  const targetHash = hashToken(token.trim());
  const rec = state.passwordResetTokens.find((t) => t.tokenHash === targetHash && !t.usedAt);
  if (!rec || Date.parse(rec.expiresAt) <= Date.now()) {
    return { ok: false, error: 'Reset token is invalid or has expired.' };
  }
  const account = findAccountById(rec.accountId);
  if (!account) {
    return { ok: false, error: 'Account not found.' };
  }
  const { salt, hash } = hashPassword(newPassword);
  account.passwordSalt = salt;
  account.passwordHash = hash;
  account.failedLoginAttempts = 0;
  account.lockedUntil = null;
  account.updatedAt = new Date().toISOString();
  rec.usedAt = account.updatedAt;

  // Revoke all existing sessions for security after password reset
  for (const s of state.sessions) {
    if (s.accountId === account.id && !s.revokedAt) {
      s.revokedAt = account.updatedAt;
    }
  }
  if (persist) persistSync();
  return { ok: true };
}

export function verifyEmailWithToken(token: string, persist = true): { ok: true; email: string } | { ok: false; error: string } {
  const targetHash = hashToken(token.trim());
  const rec = state.emailVerificationTokens.find((t) => t.tokenHash === targetHash && !t.usedAt);
  if (!rec || Date.parse(rec.expiresAt) <= Date.now()) {
    return { ok: false, error: 'Verification token is invalid or has expired.' };
  }
  const account = findAccountById(rec.accountId);
  if (!account) {
    return { ok: false, error: 'Account not found.' };
  }
  account.emailVerified = true;
  account.updatedAt = new Date().toISOString();
  rec.usedAt = account.updatedAt;
  if (persist) persistSync();
  return { ok: true, email: account.email };
}

export function upsertCustomerCredentialAccount(input: {
  customerId: string;
  tenantId: string | null;
  accountNumber: string;
  phoneNormalized: string;
  fullName: string;
  email?: string;
  password: string;
}) {
  const acct = input.accountNumber.toUpperCase();
  const email = input.email?.trim().toLowerCase() || `${acct.toLowerCase()}@customer.local`;
  const existing = state.accounts.find(
    (a) => a.accountNumber?.toUpperCase() === acct || a.email.toLowerCase() === email
  );
  const { salt, hash } = hashPassword(input.password);
  const now = new Date().toISOString();
  if (existing) {
    existing.passwordSalt = salt;
    existing.passwordHash = hash;
    existing.phone = input.phoneNormalized;
    existing.fullName = input.fullName;
    existing.updatedAt = now;
  } else {
    state.accounts.push({
      id: input.customerId || makeUuidLikeId('ACC'),
      tenantId: input.tenantId,
      email,
      phone: input.phoneNormalized,
      fullName: input.fullName,
      role: 'customer',
      accountNumber: acct,
      passwordSalt: salt,
      passwordHash: hash,
      emailVerified: true,
      isActive: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
    });
  }
  persistSync();
}

export function updateAccountPasswordByAccountNumber(
  accountNumber: string,
  currentPassword: string,
  newPassword: string
): { ok: boolean; error?: string } {
  const account = state.accounts.find((a) => a.accountNumber?.toUpperCase() === accountNumber.toUpperCase());
  if (!account) return { ok: false, error: 'Customer account not found.' };
  if (!verifyPassword(currentPassword, account.passwordSalt, account.passwordHash)) {
    return { ok: false, error: 'Current password is incorrect.' };
  }
  if (newPassword.length < 8) {
    return { ok: false, error: 'New password must be at least 8 characters.' };
  }
  const { salt, hash } = hashPassword(newPassword);
  account.passwordSalt = salt;
  account.passwordHash = hash;
  account.updatedAt = new Date().toISOString();
  persistSync();
  return { ok: true };
}

export function getAuthStoreSummary() {
  return {
    accountsCount: state.accounts.length,
    activeSessionsCount: state.sessions.filter((s) => !s.revokedAt && Date.parse(s.expiresAt) > Date.now()).length,
    pendingResetsCount: state.passwordResetTokens.filter((t) => !t.usedAt && Date.parse(t.expiresAt) > Date.now()).length,
  };
}
