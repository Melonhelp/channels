import type { Channel, ChannelsTheme } from './types';

export interface ResolvedTheme {
  accent: string;
  accentForeground: string;
  background: string;
  foreground: string;
  muted: string;
  border: string;
  radius: string;
  fontFamily: string;
}

export const DEFAULT_THEME: ResolvedTheme = {
  accent: '#111827',
  accentForeground: '#ffffff',
  background: '#ffffff',
  foreground: '#111827',
  muted: '#6b7280',
  border: '#e5e7eb',
  radius: '8px',
  fontFamily:
    'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
};

/** Brand-ish accents used by `<ChannelIcon />` when no `color` is given. */
export const CHANNEL_ACCENTS: Record<Channel, string> = {
  whatsapp: '#25D366',
  instagram: '#E1306C',
  slack: '#4A154B',
  email: '#2563EB',
};

export const CHANNEL_LABELS: Record<Channel, string> = {
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  slack: 'Slack',
  email: 'Email',
};

export function px(value: number | string): string {
  return typeof value === 'number' ? `${value}px` : value;
}

export function resolveTheme(theme?: ChannelsTheme): ResolvedTheme {
  if (!theme) return DEFAULT_THEME;
  const out: ResolvedTheme = { ...DEFAULT_THEME };
  if (theme.accent) out.accent = theme.accent;
  if (theme.accentForeground) out.accentForeground = theme.accentForeground;
  if (theme.background) out.background = theme.background;
  if (theme.foreground) out.foreground = theme.foreground;
  if (theme.muted) out.muted = theme.muted;
  if (theme.border) out.border = theme.border;
  if (theme.radius !== undefined) out.radius = px(theme.radius);
  if (theme.fontFamily) out.fontFamily = theme.fontFamily;
  return out;
}
