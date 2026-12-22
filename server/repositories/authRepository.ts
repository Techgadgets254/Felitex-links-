import type { PoolClient } from 'pg';
import { withPlatformOwnerTransaction, withTenantTransaction } from '../db/postgres.ts';
import { toDeterministicUuid, isUuid, newUuid } from '../db/ids.ts';
import { normalizeRole, type AppRole } from '../rbac.ts';
import { clampPagination, toIso, toNullableIso, type PageParams, type PaginatedResult } from './types.ts';

export interface DbAuthAccount {
  id: string;
  tenantId: string | null;
  firebaseUid: string | null;
  email: string;
  phone: string | null;
  fullName: string;
  role: AppRole;
  permissions: string[];
  accountNumber: string | null;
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

export interface DbAuthSession {
  id: string;
  tokenHash: string;
  accountId: string;
  tenantId: string | null;
  role: AppRole;
  email: string;
  fullName: string;
  phone: string | null;
  accountNumber: string | null;
  emailVerified: boolean;
  ipAddress: string | null;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

function mapAccount(row: Record<string, unknown>): DbAuthAccount {
  return {
    id: String(row.id),
    tenantId: row.tenant_id ? String(row.tenant_id) : null,
    firebaseUid: row.firebase_uid ? String(row.firebase_uid) : null,
    email: String(row.email),
    phone: row.phone ? String(row.phone) : null,
    fullName: String(row.full_name),
    role: normalizeRole(row.role),
    permissions: Array.isArray(row.permissions) ? (row.permissions as string[]) : [],
    accountNumber: row.account_number ? String(row.account_number) : null,
    passwordSalt: String(row.password_salt || ''),
    passwordHash: String(row.password_hash || ''),
    emailVerified: Boolean(row.email_verified),
    isActive: Boolean(row.is_active),
    failedLoginAttempts: Number(row.failed_login_attempts || 0),
    lockedUntil: toNullableIso(row.locked_until),
    lastLoginAt: toNullableIso(row.last_login_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function resolveAccountId(id?: string): string {
  if (!id) return newUuid();
  return isUuid(id) ? id : toDeterministicUuid(`auth_account:${id}`);
}

export const authRepository = {
  async findByEmail(email: string): Promise<DbAuthAccount | null> {
    const normalized = email.trim().toLowerCase();
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(`SELECT * FROM auth_accounts WHERE LOWER(email) = $1 LIMIT 1`, [normalized]);
      return res.rows[0] ? mapAccount(res.rows[0]) : null;
    });
  },

  async findByIdentifier(identifier: string): Promise<DbAuthAccount | null> {
    const clean = identifier.trim();
    const lower = clean.toLowerCase();
    const upper = clean.toUpperCase();
    const digits = clean.replace(/[\s\-()+]/g, '');
    const normalizedPhone = digits.startsWith('0') ? `254${digits.slice(1)}` : digits;
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(
        `SELECT * FROM auth_accounts
         WHERE LOWER(email) = $1
            OR (account_number IS NOT NULL AND UPPER(account_number) = $2)
            OR (phone IS NOT NULL AND regexp_replace(phone, '[\\s\\-()+]', '', 'g') = $3)
         LIMIT 1`,
        [lower, upper, normalizedPhone]
      );
      return res.rows[0] ? mapAccount(res.rows[0]) : null;
    });
  },

  async findById(id: string): Promise<DbAuthAccount | null> {
    const uuid = resolveAccountId(id);
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(`SELECT * FROM auth_accounts WHERE id = $1 LIMIT 1`, [uuid]);
      return res.rows[0] ? mapAccount(res.rows[0]) : null;
    });
  },

  async listByTenant(tenantId: string, page?: PageParams): Promise<PaginatedResult<DbAuthAccount>> {
    const tenantUuid = toDeterministicUuid(tenantId);
    const { limit, offset } = clampPagination(page);
    return withTenantTransaction({ tenantId: tenantUuid }, async (client) => {
      const countRes = await client.query(`SELECT COUNT(*)::int AS total FROM auth_accounts WHERE tenant_id = $1`, [tenantUuid]);
      const res = await client.query(
        `SELECT * FROM auth_accounts WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
        [tenantUuid, limit, offset]
      );
      const total = Number(countRes.rows[0]?.total || 0);
      return {
        items: res.rows.map(mapAccount),
        total,
        limit,
        offset,
        hasMore: offset + res.rows.length < total,
      };
    });
  },

  async create(
    input: {
      id?: string;
      legacyId?: string;
      tenantId: string | null;
      email: string;
      phone?: string;
      fullName: string;
      role: AppRole;
      permissions?: string[];
      accountNumber?: string;
      passwordSalt: string;
      passwordHash: string;
      emailVerified?: boolean;
      verificationTokenHash?: string;
      verificationExpiresAt?: string;
    },
    txClient?: PoolClient
  ): Promise<DbAuthAccount> {
    const run = async (client: PoolClient) => {
      const id = resolveAccountId(input.id || input.legacyId);
      const tenantUuid = input.role === 'platform_owner' || !input.tenantId ? null : toDeterministicUuid(input.tenantId);
      const res = await client.query(
        `INSERT INTO auth_accounts (
           id, legacy_id, tenant_id, email, phone, full_name, role, permissions,
           account_number, password_salt, password_hash, email_verified, is_active
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,TRUE)
         RETURNING *`,
        [
          id,
          input.legacyId || null,
          tenantUuid,
          input.email.trim().toLowerCase(),
          input.phone?.trim() || null,
          input.fullName.trim(),
          input.role,
          JSON.stringify(input.permissions || []),
          input.accountNumber?.toUpperCase() || null,
          input.passwordSalt,
          input.passwordHash,
          Boolean(input.emailVerified),
        ]
      );
      if (input.verificationTokenHash && input.verificationExpiresAt) {
        await client.query(
          `INSERT INTO email_verification_tokens (account_id, token_hash, expires_at)
           VALUES ($1, $2, $3)`,
          [id, input.verificationTokenHash, input.verificationExpiresAt]
        );
      }
      return mapAccount(res.rows[0]);
    };

    if (txClient) return run(txClient);
    return withPlatformOwnerTransaction(run);
  },

  async recordLoginAttempt(input: {
    accountId: string;
    success: boolean;
    lockedUntil?: string | null;
    failedAttempts?: number;
  }): Promise<void> {
    const uuid = resolveAccountId(input.accountId);
    await withPlatformOwnerTransaction(async (client) => {
      if (input.success) {
        await client.query(
          `UPDATE auth_accounts
           SET failed_login_attempts = 0, locked_until = NULL, last_login_at = NOW(), updated_at = NOW()
           WHERE id = $1`,
          [uuid]
        );
      } else {
        await client.query(
          `UPDATE auth_accounts
           SET failed_login_attempts = $2, locked_until = $3, updated_at = NOW()
           WHERE id = $1`,
          [uuid, input.failedAttempts ?? 1, input.lockedUntil || null]
        );
      }
    });
  },

  async createSession(input: {
    tokenHash: string;
    accountId: string;
    tenantId: string | null;
    role: AppRole;
    userAgent?: string;
    ipAddress?: string;
    expiresAt: string;
  }): Promise<void> {
    const accUuid = resolveAccountId(input.accountId);
    const tenantUuid = input.tenantId ? toDeterministicUuid(input.tenantId) : null;
    await withPlatformOwnerTransaction(async (client) => {
      await client.query(
        `INSERT INTO auth_sessions (token_hash, account_id, tenant_id, role, user_agent, ip_address, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          input.tokenHash,
          accUuid,
          tenantUuid,
          input.role,
          input.userAgent?.slice(0, 240) || null,
          input.ipAddress || null,
          input.expiresAt,
        ]
      );
    });
  },

  async lookupSessionByTokenHash(tokenHash: string): Promise<DbAuthSession | null> {
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(
        `SELECT s.id, s.token_hash, s.account_id, a.tenant_id, a.role, a.email, a.full_name,
                a.phone, a.account_number, a.email_verified, s.ip_address, s.expires_at,
                s.revoked_at, s.created_at
         FROM auth_sessions s
         JOIN auth_accounts a ON a.id = s.account_id
         WHERE s.token_hash = $1
           AND s.revoked_at IS NULL
           AND s.expires_at > NOW()
           AND a.is_active = TRUE
         LIMIT 1`,
        [tokenHash]
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        id: String(r.id),
        tokenHash: String(r.token_hash),
        accountId: String(r.account_id),
        tenantId: r.tenant_id ? String(r.tenant_id) : null,
        role: normalizeRole(r.role),
        email: String(r.email),
        fullName: String(r.full_name),
        phone: r.phone ? String(r.phone) : null,
        accountNumber: r.account_number ? String(r.account_number) : null,
        emailVerified: Boolean(r.email_verified),
        ipAddress: r.ip_address ? String(r.ip_address) : null,
        expiresAt: toIso(r.expires_at),
        revokedAt: toNullableIso(r.revoked_at),
        createdAt: toIso(r.created_at),
      };
    });
  },

  async revokeSessionByTokenHash(tokenHash: string): Promise<void> {
    await withPlatformOwnerTransaction(async (client) => {
      await client.query(`UPDATE auth_sessions SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL`, [
        tokenHash,
      ]);
    });
  },

  async createPasswordResetToken(accountId: string, tokenHash: string, expiresAt: string): Promise<void> {
    const accUuid = resolveAccountId(accountId);
    await withPlatformOwnerTransaction(async (client) => {
      await client.query(
        `INSERT INTO password_reset_tokens (account_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
        [accUuid, tokenHash, expiresAt]
      );
    });
  },

  async consumePasswordResetToken(
    tokenHash: string,
    newSalt: string,
    newHash: string
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    return withPlatformOwnerTransaction(async (client) => {
      const rec = await client.query(
        `SELECT id, account_id FROM password_reset_tokens
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
         FOR UPDATE`,
        [tokenHash]
      );
      if (!rec.rows[0]) {
        return { ok: false as const, error: 'Reset token is invalid or has expired.' };
      }
      const tokenId = String(rec.rows[0].id);
      const accountId = String(rec.rows[0].account_id);
      await client.query(
        `UPDATE auth_accounts
         SET password_salt = $2, password_hash = $3, failed_login_attempts = 0, locked_until = NULL, updated_at = NOW()
         WHERE id = $1`,
        [accountId, newSalt, newHash]
      );
      await client.query(`UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1`, [tokenId]);
      await client.query(`UPDATE auth_sessions SET revoked_at = NOW() WHERE account_id = $1 AND revoked_at IS NULL`, [
        accountId,
      ]);
      return { ok: true as const };
    });
  },

  async consumeEmailVerificationToken(tokenHash: string): Promise<{ ok: true; email: string } | { ok: false; error: string }> {
    return withPlatformOwnerTransaction(async (client) => {
      const rec = await client.query(
        `SELECT id, account_id FROM email_verification_tokens
         WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
         FOR UPDATE`,
        [tokenHash]
      );
      if (!rec.rows[0]) {
        return { ok: false as const, error: 'Verification token is invalid or has expired.' };
      }
      const tokenId = String(rec.rows[0].id);
      const accountId = String(rec.rows[0].account_id);
      const accRes = await client.query(
        `UPDATE auth_accounts SET email_verified = TRUE, updated_at = NOW() WHERE id = $1 RETURNING email`,
        [accountId]
      );
      if (!accRes.rows[0]) {
        return { ok: false as const, error: 'Account not found.' };
      }
      await client.query(`UPDATE email_verification_tokens SET used_at = NOW() WHERE id = $1`, [tokenId]);
      return { ok: true as const, email: String(accRes.rows[0].email) };
    });
  },

  async upsertCustomerCredential(input: {
    customerId: string;
    tenantId: string | null;
    accountNumber: string;
    phoneNormalized: string;
    fullName: string;
    email?: string;
    passwordSalt: string;
    passwordHash: string;
  }): Promise<void> {
    const acct = input.accountNumber.toUpperCase();
    const email = input.email?.trim().toLowerCase() || `${acct.toLowerCase()}@customer.local`;
    const tenantUuid = input.tenantId ? toDeterministicUuid(input.tenantId) : null;
    await withPlatformOwnerTransaction(async (client) => {
      const existing = await client.query(
        `SELECT id, tenant_id, role FROM auth_accounts
         WHERE UPPER(account_number) = $1 OR LOWER(email) = $2
         LIMIT 1 FOR UPDATE`,
        [acct, email]
      );
      if (existing.rows[0]) {
        if (String(existing.rows[0].tenant_id || '') !== String(tenantUuid || '') || existing.rows[0].role !== 'customer') {
          throw new Error('This account number or email is already assigned to another ISP tenant or account type.');
        }
        await client.query(
          `UPDATE auth_accounts
           SET password_salt = $2, password_hash = $3, phone = $4, full_name = $5, updated_at = NOW()
           WHERE id = $1 AND tenant_id IS NOT DISTINCT FROM $6 AND role = 'customer'`,
          [existing.rows[0].id, input.passwordSalt, input.passwordHash, input.phoneNormalized, input.fullName, tenantUuid]
        );
      } else {
        await client.query(
          `INSERT INTO auth_accounts (id, legacy_id, tenant_id, email, phone, full_name, role, account_number, password_salt, password_hash, email_verified, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,'customer',$7,$8,$9,TRUE,TRUE)`,
          [
            resolveAccountId(input.customerId),
            input.customerId,
            tenantUuid,
            email,
            input.phoneNormalized,
            input.fullName,
            acct,
            input.passwordSalt,
            input.passwordHash,
          ]
        );
      }
    });
  },

  async updatePasswordByAccountNumber(
    accountNumber: string,
    verifyFn: (salt: string, hash: string) => boolean,
    newSalt: string,
    newHash: string
  ): Promise<{ ok: boolean; error?: string }> {
    return withPlatformOwnerTransaction(async (client) => {
      const res = await client.query(
        `SELECT id, password_salt, password_hash FROM auth_accounts WHERE UPPER(account_number) = $1 LIMIT 1 FOR UPDATE`,
        [accountNumber.toUpperCase()]
      );
      if (!res.rows[0]) return { ok: false, error: 'Customer account not found.' };
      if (!verifyFn(String(res.rows[0].password_salt), String(res.rows[0].password_hash))) {
        return { ok: false, error: 'Current password is incorrect.' };
      }
      await client.query(
        `UPDATE auth_accounts SET password_salt = $2, password_hash = $3, updated_at = NOW() WHERE id = $1`,
        [res.rows[0].id, newSalt, newHash]
      );
      return { ok: true };
    });
  },
};
