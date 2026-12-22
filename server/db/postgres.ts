import fs from 'node:fs';
import path from 'node:path';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { isUuid } from './ids.ts';

let pool: Pool | null = null;
let lastPgError: string | null = null;
let lastConnectedAt: string | null = null;
let shuttingDown = false;

const DEFAULT_POOL_MAX = 3;
const DEFAULT_QUERY_TIMEOUT_MS = 10_000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 15_000;
const DEFAULT_IDLE_TX_TIMEOUT_MS = 15_000;

export interface PostgresPoolStats {
  configured: boolean;
  connected: boolean;
  totalCount: number;
  idleCount: number;
  waitingCount: number;
  maxConnections: number;
  queryTimeoutMs: number;
  statementTimeoutMs: number;
  lastConnectedAt: string | null;
  lastError: string | null;
}

export function isPostgresConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getPostgresPool(): Pool | null {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString || shuttingDown) return null;

  if (!pool) {
    const useSsl =
      process.env.PG_SSL === 'true' ||
      (process.env.NODE_ENV === 'production' && process.env.PG_SSL !== 'false');
    const configuredPoolMax = Number(process.env.PG_POOL_MAX || DEFAULT_POOL_MAX);
    const max = Math.max(1, Math.min(20, configuredPoolMax));
    const queryTimeoutMs = Math.max(1000, Number(process.env.PG_QUERY_TIMEOUT_MS || DEFAULT_QUERY_TIMEOUT_MS));
    const statementTimeoutMs = Math.max(
      1000,
      Number(process.env.PG_STATEMENT_TIMEOUT_MS || DEFAULT_STATEMENT_TIMEOUT_MS)
    );
    const idleTxTimeoutMs = Math.max(
      1000,
      Number(process.env.PG_IDLE_TX_TIMEOUT_MS || DEFAULT_IDLE_TX_TIMEOUT_MS)
    );

    pool = new Pool({
      connectionString,
      max,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: Math.max(1000, Number(process.env.PG_CONNECT_TIMEOUT_MS || 5_000)),
      query_timeout: queryTimeoutMs,
      statement_timeout: statementTimeoutMs,
      idle_in_transaction_session_timeout: idleTxTimeoutMs,
      application_name: 'fleitexlink-api',
      ssl: useSsl
        ? { rejectUnauthorized: process.env.PG_SSL_REJECT_UNAUTHORIZED !== 'false' }
        : undefined,
    });
    pool.on('error', (err) => {
      lastPgError = safeDbError(err);
      console.error('[postgres] Unexpected idle client error:', lastPgError);
    });
  }
  return pool;
}

export function requirePostgresPool(): Pool {
  const p = getPostgresPool();
  if (!p) {
    throw new Error('PostgreSQL is unavailable or DATABASE_URL is not configured.');
  }
  return p;
}

export function getPoolStats(): PostgresPoolStats {
  const configured = isPostgresConfigured();
  const max = Math.max(1, Math.min(100, Number(process.env.PG_POOL_MAX || DEFAULT_POOL_MAX)));
  const queryTimeoutMs = Math.max(1000, Number(process.env.PG_QUERY_TIMEOUT_MS || DEFAULT_QUERY_TIMEOUT_MS));
  const statementTimeoutMs = Math.max(
    1000,
    Number(process.env.PG_STATEMENT_TIMEOUT_MS || DEFAULT_STATEMENT_TIMEOUT_MS)
  );
  if (!pool) {
    return {
      configured,
      connected: false,
      totalCount: 0,
      idleCount: 0,
      waitingCount: 0,
      maxConnections: max,
      queryTimeoutMs,
      statementTimeoutMs,
      lastConnectedAt,
      lastError: lastPgError,
    };
  }
  return {
    configured,
    connected: lastConnectedAt !== null && lastPgError === null,
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
    maxConnections: max,
    queryTimeoutMs,
    statementTimeoutMs,
    lastConnectedAt,
    lastError: lastPgError,
  };
}

export function safeDbError(err: unknown): string {
  if (!(err instanceof Error)) return 'Database operation failed.';
  const pgErr = err as Error & { code?: string };
  if (pgErr.code === '23505') return 'A record with that unique value already exists.';
  if (pgErr.code === '23503') return 'Referenced record does not exist.';
  if (pgErr.code === '22P02') return 'Invalid identifier or value format.';
  if (pgErr.code === '42501') return 'Permission denied by database row-level security policy.';
  if (pgErr.code === '57014') return 'Database query timed out.';
  if (pgErr.code === '53300') return 'Database connection limit reached.';
  if (process.env.NODE_ENV === 'production') {
    return 'Database operation failed. Check server logs for details.';
  }
  return pgErr.message;
}

export function isUniqueViolation(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: string }).code === '23505');
}

export async function checkDatabaseHealth(): Promise<{
  configured: boolean;
  connected: boolean;
  latencyMs: number | null;
  error?: string;
  lastConnectedAt: string | null;
  pool: PostgresPoolStats;
}> {
  const p = getPostgresPool();
  if (!p) {
    return {
      configured: isPostgresConfigured(),
      connected: false,
      latencyMs: null,
      lastConnectedAt,
      pool: getPoolStats(),
    };
  }
  const start = Date.now();
  try {
    await p.query('SELECT 1');
    lastPgError = null;
    lastConnectedAt = new Date().toISOString();
    return {
      configured: true,
      connected: true,
      latencyMs: Date.now() - start,
      lastConnectedAt,
      pool: getPoolStats(),
    };
  } catch (err) {
    lastPgError = safeDbError(err);
    return {
      configured: true,
      connected: false,
      latencyMs: null,
      error: lastPgError,
      lastConnectedAt,
      pool: getPoolStats(),
    };
  }
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  const p = requirePostgresPool();
  return p.query<T>(text, params);
}

export async function withDbTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const p = requirePostgresPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes a callback inside a PostgreSQL transaction scoped strictly to one tenant via RLS.
 * Uses parameterized set_config(..., true) so session context clears automatically on COMMIT/ROLLBACK.
 * Rejects missing or malformed tenant IDs when isPlatformOwner is false.
 */
export async function withTenantTransaction<T>(
  ctx: { tenantId: string | null; isPlatformOwner?: boolean },
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const isOwner = Boolean(ctx.isPlatformOwner);
  if (!isOwner && !isUuid(ctx.tenantId)) {
    throw new Error('Tenant context is required for tenant-scoped database transactions.');
  }
  return withDbTransaction(async (client) => {
    await client.query(`SELECT set_config('app.is_platform_owner', $1, true)`, [isOwner ? 'true' : 'false']);
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [ctx.tenantId || '']);
    return fn(client);
  });
}

/**
 * Explicit, intentionally named helper for platform_owner or system-level DB transactions
 * (auth lookups, webhook signature lookup, migrations).
 */
export async function withPlatformOwnerTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  return withTenantTransaction({ tenantId: null, isPlatformOwner: true }, fn);
}

/**
 * Idempotent SQL migration runner reading db/migrations/*.sql in lexical order.
 * Never runs destructive down-migrations.
 */
export async function runMigrations(migrationsDir?: string): Promise<{
  skipped: boolean;
  applied: string[];
  alreadyApplied: string[];
}> {
  const p = getPostgresPool();
  if (!p) {
    return { skipped: true, applied: [], alreadyApplied: [] };
  }

  const dir = migrationsDir || path.resolve(process.cwd(), 'db', 'migrations');
  if (!fs.existsSync(dir)) {
    return { skipped: true, applied: [], alreadyApplied: [] };
  }

  const files = fs
    .readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/i.test(f))
    .sort();

  const client = await p.connect();
  const applied: string[] = [];
  const alreadyApplied: string[] = [];

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const existingRows = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
    const done = new Set(existingRows.rows.map((r) => r.version));

    for (const file of files) {
      if (done.has(file)) {
        alreadyApplied.push(file);
        continue;
      }
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        const body = sql.replace(/^\s*BEGIN\s*;/im, '').replace(/COMMIT\s*;\s*$/im, '');
        await client.query(body);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING', [
          file,
        ]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(`Migration ${file} failed: ${safeDbError(err)}`);
      }
    }
    return { skipped: false, applied, alreadyApplied };
  } finally {
    client.release();
  }
}

export async function closePostgresPool() {
  shuttingDown = true;
  if (pool) {
    await pool.end().catch(() => undefined);
    pool = null;
  }
  shuttingDown = false;
}
