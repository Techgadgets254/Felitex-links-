import crypto from 'node:crypto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_NAMESPACE = 'fleitexlink-pg-id-v1:';

export function isUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

/**
 * Generates a deterministic RFC-4122 v5-like UUID from any string/legacy ID
 * so JSON migrations and string IDs map idempotently onto UUID primary/foreign keys.
 * If the value is already a valid UUID, it is returned normalized in lowercase.
 */
export function toDeterministicUuid(raw: string): string {
  const clean = raw.trim();
  if (isUuid(clean)) return clean.toLowerCase();
  const hash = crypto.createHash('sha256').update(`${ID_NAMESPACE}${clean}`).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  // RFC 4122 variant & version 5 bits
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function newUuid(): string {
  return crypto.randomUUID();
}
