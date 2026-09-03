import { spawn } from 'node:child_process';

/** Opens a URL in the default browser. Best effort: never throws. */
export function openUrl(url: string): void {
  const platform = process.platform;
  const [command, args] =
    platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    spawn(command as string, args as string[], { stdio: 'ignore', detached: true }).unref();
  } catch {
    // The URL is always printed too, so a failure here is not fatal.
  }
}

export function truncate(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function toNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Formats milliseconds for the `listen` log. */
export function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

export function shortId(value: unknown, keep = 14): string {
  if (typeof value !== 'string') return '—';
  return truncate(value, keep);
}

export function isoOrDash(value: unknown): string {
  return typeof value === 'string' && value ? value : '—';
}

/** Guesses the attachment type Meta/WhatsApp expect from a media URL. */
export function guessMediaType(url: string): 'image' | 'video' | 'audio' | 'file' {
  const clean = url.split('?')[0] ?? url;
  const ext = (clean.split('.').pop() ?? '').toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'].includes(ext)) return 'image';
  if (['mp4', 'mov', 'webm', 'mkv', 'avi', '3gp'].includes(ext)) return 'video';
  if (['mp3', 'ogg', 'oga', 'wav', 'm4a', 'aac', 'amr'].includes(ext)) return 'audio';
  return 'file';
}
