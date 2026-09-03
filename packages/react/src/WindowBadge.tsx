import { useEffect, useState, type CSSProperties, type HTMLAttributes } from 'react';

import { resolveTheme } from './theme';
import type { ChannelsTheme, MessagingWindow, WindowState } from './types';

export interface WindowBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  /** The `window` object from `message.received` or `GET …/contacts/:peerId`. */
  window: MessagingWindow | null | undefined;
  theme?: ChannelsTheme;
  /** Hide the "3h 12m left" countdown. */
  hideCountdown?: boolean;
  /** Milliseconds between countdown ticks. Default 1000. Set 0 to freeze. */
  tickMs?: number;
  /** Freeze "now" — for tests and stories. */
  now?: number;
}

const COLORS: Record<WindowState, { fg: string; bg: string; label: string }> = {
  open: { fg: '#065f46', bg: '#d1fae5', label: 'Open' },
  human_agent: { fg: '#1e40af', bg: '#dbeafe', label: 'Human agent' },
  closed: { fg: '#991b1b', bg: '#fee2e2', label: 'Closed' },
};

const BASE_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '2px 8px',
  fontSize: '12px',
  fontWeight: 600,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
};

/** `"2d 3h"`, `"3h 12m"`, `"12m 30s"`, or `null` once the deadline has passed. */
export function formatCountdown(msLeft: number): string | null {
  if (!Number.isFinite(msLeft) || msLeft <= 0) return null;
  const totalSeconds = Math.floor(msLeft / 1000);
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

/** The deadline that matters for a given window state. */
export function windowDeadline(window: MessagingWindow | null | undefined): number | null {
  if (!window) return null;
  const raw = window.state === 'human_agent' ? window.humanAgentExpiresAt : window.expiresAt;
  if (!raw) return null;
  const time = Date.parse(raw);
  return Number.isNaN(time) ? null : time;
}

/**
 * Shows whether you can still reply to a contact, and for how long.
 *
 * ```tsx
 * <WindowBadge window={event.data.window} />
 * ```
 */
export function WindowBadge({
  window: messagingWindow,
  theme,
  hideCountdown = false,
  tickMs = 1000,
  now,
  className,
  style,
  ...rest
}: WindowBadgeProps) {
  const frozen = typeof now === 'number';
  const [tick, setTick] = useState(() => now ?? Date.now());

  useEffect(() => {
    if (frozen || tickMs <= 0) return;
    const timer = setInterval(() => setTick(Date.now()), tickMs);
    return () => clearInterval(timer);
  }, [frozen, tickMs]);

  if (!messagingWindow) return null;

  const tokens = resolveTheme(theme);
  const state: WindowState = messagingWindow.state ?? (messagingWindow.open ? 'open' : 'closed');
  const palette = COLORS[state] ?? COLORS.closed;
  const deadline = windowDeadline(messagingWindow);
  const current = frozen ? (now as number) : tick;
  const countdown =
    hideCountdown || state === 'closed' || deadline === null
      ? null
      : formatCountdown(deadline - current);

  return (
    <span
      {...rest}
      className={className ?? 'melon-channels-window-badge'}
      data-state={state}
      title={deadline ? new Date(deadline).toISOString() : undefined}
      style={{
        ...BASE_STYLE,
        fontFamily: tokens.fontFamily,
        borderRadius: '999px',
        color: palette.fg,
        background: palette.bg,
        ...style,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: '6px',
          height: '6px',
          borderRadius: '999px',
          background: palette.fg,
          opacity: 0.7,
        }}
      />
      {palette.label}
      {countdown ? (
        <span style={{ fontWeight: 500, opacity: 0.8 }}>{countdown} left</span>
      ) : null}
    </span>
  );
}
