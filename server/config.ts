export type StorageMode = 'postgresql' | 'json_wal_dev';

export interface StartupValidationResult {
  ok: boolean;
  environment: 'production' | 'development' | 'test';
  storageMode: StorageMode;
  postgresConfigured: boolean;
  encryptionKeyConfigured: boolean;
  mpesaCallbackSecretConfigured: boolean;
  livePaymentsEnabled: boolean;
  warnings: string[];
  errors: string[];
}

export function getRuntimeEnvironment(): 'production' | 'development' | 'test' {
  if (process.env.NODE_ENV === 'production') return 'production';
  if (process.env.NODE_ENV === 'test' || process.env.npm_lifecycle_event === 'test') return 'test';
  return 'development';
}

/**
 * Determines the active authoritative persistence engine.
 * - Production ALWAYS requires PostgreSQL (never falls back to JSON-WAL).
 * - When DATABASE_URL is configured, PostgreSQL is used automatically.
 * - JSON-WAL is permitted ONLY in explicit non-production preview/dev mode.
 */
export function getStorageMode(env: NodeJS.ProcessEnv = process.env): StorageMode {
  const explicit = env.STORAGE_MODE?.trim().toLowerCase();
  const hasDbUrl = Boolean(env.DATABASE_URL?.trim());
  if (env.NODE_ENV === 'production') {
    return 'postgresql';
  }
  if (explicit === 'json_wal_dev' || explicit === 'json') {
    return 'json_wal_dev';
  }
  if (explicit === 'postgresql' || explicit === 'postgres' || hasDbUrl) {
    return 'postgresql';
  }
  return 'json_wal_dev';
}

export function isPostgresAuthoritative(env: NodeJS.ProcessEnv = process.env): boolean {
  return getStorageMode(env) === 'postgresql';
}

export function isLivePaymentsEnabled(): boolean {
  return process.env.ALLOW_LIVE_PAYMENTS === 'true' || process.env.MPESA_ENV === 'production';
}

/**
 * Validates critical security and persistence configuration on server startup.
 * Never logs secret values. Fails closed in production when required secrets are missing.
 */
export function validateStartupConfig(env: NodeJS.ProcessEnv = process.env): StartupValidationResult {
  const isProd = env.NODE_ENV === 'production';
  const errors: string[] = [];
  const warnings: string[] = [];

  const dbUrl = env.DATABASE_URL?.trim() || '';
  const encKey = env.SECRETS_ENCRYPTION_KEY?.trim() || '';
  const mpesaCallbackSecret = env.MPESA_CALLBACK_SECRET?.trim() || '';
  const mpesaCallbackToken = env.MPESA_CALLBACK_URL_TOKEN?.trim() || '';
  const livePayments = env.ALLOW_LIVE_PAYMENTS === 'true' || env.MPESA_ENV === 'production';
  const explicitMode = env.STORAGE_MODE?.trim().toLowerCase() || '';

  const postgresConfigured = Boolean(dbUrl);
  const storageMode = getStorageMode(env);
  const encryptionKeyConfigured = encKey.length >= 32;
  const mpesaCallbackSecretConfigured = Boolean(mpesaCallbackSecret || mpesaCallbackToken);

  if (isProd) {
    if (explicitMode === 'json_wal_dev' || explicitMode === 'json') {
      errors.push('STORAGE_MODE=json_wal_dev is forbidden in production. PostgreSQL must be used.');
    }
    if (!postgresConfigured) {
      errors.push('DATABASE_URL is required in production. PostgreSQL must be configured before starting the server.');
    }
    if (!encryptionKeyConfigured) {
      errors.push('SECRETS_ENCRYPTION_KEY (at least 32 characters) is required in production. Refusing to generate an ephemeral key.');
    }
    if (livePayments && !mpesaCallbackSecretConfigured) {
      errors.push(
        'MPESA_CALLBACK_SECRET or MPESA_CALLBACK_URL_TOKEN is required when live payments are enabled in production.'
      );
    }
    if (livePayments && !env.MPESA_CONSUMER_KEY?.trim()) {
      errors.push('MPESA_CONSUMER_KEY is required when live payments are enabled.');
    }
  } else {
    if (storageMode === 'postgresql' && !postgresConfigured) {
      errors.push('STORAGE_MODE=postgresql was requested, but DATABASE_URL is not set.');
    }
    if (!postgresConfigured && storageMode === 'json_wal_dev') {
      warnings.push(
        'DATABASE_URL not set; running in explicit development preview mode (local JSON-WAL). Set DATABASE_URL to use PostgreSQL as the authoritative database.'
      );
    }
    if (!encKey) {
      warnings.push(
        'SECRETS_ENCRYPTION_KEY not set; development mode will reject encrypting production secrets until configured.'
      );
    } else if (encKey.length < 32) {
      warnings.push('SECRETS_ENCRYPTION_KEY should be at least 32 characters long.');
    }
    if (!mpesaCallbackSecretConfigured) {
      warnings.push(
        'MPESA_CALLBACK_SECRET / MPESA_CALLBACK_URL_TOKEN not set; unsigned M-Pesa callbacks will be REJECTED (fail-closed).'
      );
    }
  }

  return {
    ok: errors.length === 0,
    environment: isProd ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development',
    storageMode,
    postgresConfigured,
    encryptionKeyConfigured,
    mpesaCallbackSecretConfigured,
    livePaymentsEnabled: livePayments,
    warnings,
    errors,
  };
}
