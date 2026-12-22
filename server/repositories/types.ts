export interface PageParams {
  limit?: number;
  offset?: number;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export function clampPagination(params?: PageParams, defaultLimit = 50, maxLimit = 200): { limit: number; offset: number } {
  const limit = Math.max(1, Math.min(maxLimit, Math.floor(Number(params?.limit ?? defaultLimit) || defaultLimit)));
  const offset = Math.max(0, Math.floor(Number(params?.offset ?? 0) || 0));
  return { limit, offset };
}

export function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export function toNullableIso(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return null;
}

export function toNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}
