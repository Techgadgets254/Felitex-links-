export const KENYAN_PHONE_REGEX = /^(\+?254|0)[17][0-9]{8}$/;

export function normalizeKenyanPhone(raw: string): string {
  const cleaned = raw.replace(/[\s\-()]/g, '');
  if (/^\+254[17]\d{8}$/.test(cleaned)) return cleaned.slice(1);
  if (/^254[17]\d{8}$/.test(cleaned)) return cleaned;
  if (/^0[17]\d{8}$/.test(cleaned)) return `254${cleaned.slice(1)}`;
  return cleaned;
}

export function isValidKenyanPhone(raw: string): boolean {
  const cleaned = raw.replace(/[\s\-()]/g, '');
  return KENYAN_PHONE_REGEX.test(cleaned);
}

export function generateAccountNumber(existingCount = 0): string {
  const seq = String(existingCount + 101).padStart(4, '0');
  const suffix = Math.random().toString(36).slice(2, 4).toUpperCase();
  return `STL-${seq}-${suffix}`;
}

export function formatKes(amount: number): string {
  return `KES ${Math.round(amount || 0).toLocaleString('en-KE')}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

export function formatShortDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function formatRelativeTime(iso?: string): string {
  if (!iso) return 'Just now';
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  return `${day}d ago`;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'SL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
