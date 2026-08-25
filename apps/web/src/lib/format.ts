/** Presentation helpers shared across the UI. */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

export function formatBytes(bytes: number, precision = 1): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';

  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // Whole bytes never need a decimal point.
  return `${unit === 0 ? value : value.toFixed(precision)} ${UNITS[unit]}`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

/** "3 minutes ago" / "in 2 days", falling back to an absolute date past a week. */
export function formatRelative(iso: string): string {
  const target = new Date(iso).getTime();
  const deltaSeconds = Math.round((target - Date.now()) / 1000);
  const absolute = Math.abs(deltaSeconds);

  if (absolute > 60 * 60 * 24 * 7) return formatDate(iso);

  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const divisions: Array<[number, Intl.RelativeTimeFormatUnit]> = [
    [60, 'second'],
    [60, 'minute'],
    [24, 'hour'],
    [7, 'day'],
  ];

  let value = deltaSeconds;
  for (const [step, unit] of divisions) {
    if (Math.abs(value) < step) return formatter.format(Math.round(value), unit);
    value /= step;
  }
  return formatDate(iso);
}

/** Coarse category used to pick an icon and a colour. */
export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'archive' | 'text' | 'code' | 'file';

export function fileKind(mimeType: string, extension: string | null): FileKind {
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('video/')) return 'video';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType === 'application/pdf') return 'pdf';
  if (/zip|tar|gzip|compressed|x-7z|rar/.test(mimeType)) return 'archive';
  if (mimeType.startsWith('text/')) return 'text';

  switch (extension) {
    case 'zip':
    case 'tar':
    case 'gz':
    case 'rar':
    case '7z':
      return 'archive';
    case 'json':
    case 'ts':
    case 'tsx':
    case 'py':
    case 'go':
    case 'rs':
    case 'java':
      return 'code';
    case 'md':
    case 'txt':
    case 'csv':
      return 'text';
    default:
      return 'file';
  }
}

export function percentage(part: number, whole: number): number {
  if (whole <= 0) return 0;
  return Math.min(100, Math.max(0, (part / whole) * 100));
}
