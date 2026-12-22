import crypto from 'node:crypto';

interface KeyMaterial {
  version: string;
  key: Buffer;
}

function deriveKey(raw: string): Buffer {
  return crypto.createHash('sha256').update(raw).digest();
}

// Dev-only ephemeral fallback is strictly forbidden in NODE_ENV=production.
let devEphemeralKey: Buffer | null = null;

function resolveActiveKeyMaterial(): KeyMaterial {
  const envKey = process.env.SECRETS_ENCRYPTION_KEY?.trim() || '';
  if (envKey) {
    if (process.env.NODE_ENV === 'production' && envKey.length < 32) {
      throw new Error('SECRETS_ENCRYPTION_KEY must be at least 32 characters in production.');
    }
    const version = process.env.SECRETS_ENCRYPTION_KEY_VERSION?.trim() || 'k1';
    return { version, key: deriveKey(envKey) };
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SECRETS_ENCRYPTION_KEY is required in production. Refusing to generate a random key.');
  }
  if (!devEphemeralKey) {
    devEphemeralKey = crypto.randomBytes(32);
  }
  return { version: 'dev-ephemeral', key: devEphemeralKey };
}

function resolveCandidateDecryptionKeys(): KeyMaterial[] {
  const list: KeyMaterial[] = [];
  const active = resolveActiveKeyMaterial();
  list.push(active);

  const prevKey = process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS?.trim() || '';
  if (prevKey) {
    const prevVersion = process.env.SECRETS_ENCRYPTION_KEY_PREVIOUS_VERSION?.trim() || 'prev';
    list.push({ version: prevVersion, key: deriveKey(prevKey) });
  }
  return list;
}

export function isEncryptionKeyPersistent(): boolean {
  return Boolean(process.env.SECRETS_ENCRYPTION_KEY?.trim());
}

export function getActiveKeyVersion(): string {
  return process.env.SECRETS_ENCRYPTION_KEY_VERSION?.trim() || (isEncryptionKeyPersistent() ? 'k1' : 'dev-ephemeral');
}

/**
 * Encrypts secrets with AES-256-GCM using versioned envelope:
 *   v2:<keyVersion>:<iv_b64>:<authTag_b64>:<cipher_b64>
 * Keeps backward-compatible decryption for legacy v1 envelopes.
 */
export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const { version, key } = resolveActiveKeyMaterial();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v2:${version}:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext: string): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  let iv: Buffer;
  let authTag: Buffer;
  let encrypted: Buffer;
  let expectedVersion: string | null = null;

  if (parts.length === 4 && parts[0] === 'v1') {
    iv = Buffer.from(parts[1], 'base64');
    authTag = Buffer.from(parts[2], 'base64');
    encrypted = Buffer.from(parts[3], 'base64');
  } else if (parts.length === 5 && parts[0] === 'v2') {
    expectedVersion = parts[1];
    iv = Buffer.from(parts[2], 'base64');
    authTag = Buffer.from(parts[3], 'base64');
    encrypted = Buffer.from(parts[4], 'base64');
  } else {
    throw new Error('Invalid encrypted secret envelope.');
  }

  const candidates = resolveCandidateDecryptionKeys();
  // Prefer matching key version first when rotating keys
  const ordered = expectedVersion
    ? [
        ...candidates.filter((c) => c.version === expectedVersion),
        ...candidates.filter((c) => c.version !== expectedVersion),
      ]
    : candidates;

  for (const candidate of ordered) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', candidate.key, iv);
      decipher.setAuthTag(authTag);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    } catch {
      // Try next candidate key (e.g., SECRETS_ENCRYPTION_KEY_PREVIOUS during rotation)
    }
  }
  throw new Error('Failed to decrypt secret. Verify SECRETS_ENCRYPTION_KEY matches the encrypting key.');
}

/**
 * Re-encrypts an existing secret envelope with the currently active key without exposing plaintext.
 */
export function rotateEncryptedSecret(ciphertext: string): { ciphertext: string; keyVersion: string } {
  const plaintext = decryptSecret(ciphertext);
  return {
    ciphertext: encryptSecret(plaintext),
    keyVersion: getActiveKeyVersion(),
  };
}

export function maskSecret(ciphertext: string): string {
  if (!ciphertext) return 'Not configured';
  return '•••••••• (encrypted)';
}

export function safeCompareStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// HMAC-SHA256 / SHA-512 webhook signing & STRICT fail-closed verification
export function isCallbackSignatureEnforced(): boolean {
  return Boolean(process.env.MPESA_CALLBACK_SECRET?.trim() || process.env.MPESA_CALLBACK_URL_TOKEN?.trim());
}

export function signPayloadHmac(payload: string, secret?: string, algorithm: 'sha256' | 'sha512' = 'sha256'): string {
  const resolvedSecret = secret ?? process.env.MPESA_CALLBACK_SECRET?.trim() ?? '';
  if (!resolvedSecret) return '';
  return crypto.createHmac(algorithm, resolvedSecret).update(payload).digest('hex');
}

/**
 * STRICT FAIL-CLOSED callback signature verification.
 * Unsigned callbacks or missing secrets are ALWAYS rejected (never returns valid: true without proof).
 */
export function verifyCallbackSignature(
  rawBody: string,
  providedSignature?: string,
  options?: { secret?: string; algorithm?: 'sha256' | 'sha512' }
): {
  valid: boolean;
  enforced: boolean;
  reason: string;
} {
  const secret = (options?.secret ?? process.env.MPESA_CALLBACK_SECRET ?? '').trim();
  if (!secret) {
    return {
      valid: false,
      enforced: true,
      reason: 'Callback verification secret is not configured. Rejecting unverified callback (fail-closed).',
    };
  }
  if (!providedSignature) {
    return { valid: false, enforced: true, reason: 'Missing callback signature header.' };
  }
  const expected = signPayloadHmac(rawBody, secret, options?.algorithm || 'sha256');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(providedSignature.replace(/^sha(256|512)=/i, '').trim(), 'hex');
  if (a.length !== b.length || a.length === 0) {
    return { valid: false, enforced: true, reason: 'Malformed callback signature.' };
  }
  const matches = crypto.timingSafeEqual(a, b);
  return { valid: matches, enforced: true, reason: matches ? 'Signature verified.' : 'Invalid callback HMAC signature.' };
}

export function hashIdentifier(value: string): string {
  return crypto.createHash('sha256').update(value.trim().toLowerCase()).digest('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}
