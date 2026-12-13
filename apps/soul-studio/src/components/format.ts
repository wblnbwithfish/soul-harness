export function formatTime(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

export function text(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return '—';
}

export function objectText(value: unknown, key: string): string {
  if (typeof value !== 'object' || value === null) return '—';
  return text((value as Record<string, unknown>)[key]);
}
