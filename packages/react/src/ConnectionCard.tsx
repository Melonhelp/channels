import { useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';

import { ChannelIcon } from './ChannelIcon';
import { CHANNEL_LABELS, resolveTheme } from './theme';
import { WindowBadge } from './WindowBadge';
import type {
  ChannelsTheme,
  Connection,
  ConnectionStatus,
  MessagingWindow,
} from './types';

export interface ConnectionCardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onError'> {
  connection: Connection;
  /** Overrides `connection.status` — handy while an optimistic update is in flight. */
  status?: ConnectionStatus;
  /** When provided, renders a "Disconnect" button. */
  onDisconnect?: (connection: Connection) => void | Promise<void>;
  disconnectLabel?: ReactNode;
  /** Optional messaging window for the contact you are looking at. */
  window?: MessagingWindow | null;
  /** Anything extra to render under the header (usage, last message, actions…). */
  children?: ReactNode;
  theme?: ChannelsTheme;
}

const STATUS_COLORS: Record<string, { fg: string; bg: string }> = {
  active: { fg: '#065f46', bg: '#d1fae5' },
  pending: { fg: '#92400e', bg: '#fef3c7' },
  disconnected: { fg: '#374151', bg: '#f3f4f6' },
  revoked: { fg: '#374151', bg: '#f3f4f6' },
  expired: { fg: '#991b1b', bg: '#fee2e2' },
  error: { fg: '#991b1b', bg: '#fee2e2' },
};

const NEUTRAL = { fg: '#374151', bg: '#f3f4f6' };

const CARD_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  padding: '14px 16px',
  borderWidth: '1px',
  borderStyle: 'solid',
};

/**
 * Presentational card for one connection. It renders what you give it and calls
 * `onDisconnect` — it never talks to the API itself, so it works the same in a
 * server-rendered list or behind your own data layer.
 */
export function ConnectionCard({
  connection,
  status,
  onDisconnect,
  disconnectLabel = 'Disconnect',
  window: messagingWindow,
  children,
  theme,
  className,
  style,
  ...rest
}: ConnectionCardProps) {
  const tokens = resolveTheme(theme);
  const [busy, setBusy] = useState(false);
  const effectiveStatus = (status ?? connection.status ?? 'ACTIVE') as string;
  const palette = STATUS_COLORS[effectiveStatus.toLowerCase()] ?? NEUTRAL;
  const title = connection.displayName || connection.externalId || CHANNEL_LABELS[connection.channel];

  async function handleDisconnect() {
    if (!onDisconnect || busy) return;
    setBusy(true);
    try {
      await onDisconnect(connection);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      {...rest}
      className={className ?? 'melon-channels-connection-card'}
      data-channel={connection.channel}
      data-status={effectiveStatus}
      style={{
        ...CARD_STYLE,
        fontFamily: tokens.fontFamily,
        color: tokens.foreground,
        background: tokens.background,
        borderColor: tokens.border,
        borderRadius: tokens.radius,
        ...style,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <ChannelIcon channel={connection.channel} size={22} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div
            style={{
              fontSize: '14px',
              fontWeight: 600,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {title}
          </div>
          <div style={{ fontSize: '12px', color: tokens.muted }}>
            {CHANNEL_LABELS[connection.channel]}
            {connection.externalId && connection.displayName ? ` · ${connection.externalId}` : ''}
            {connection.provider ? ` · ${connection.provider}` : ''}
          </div>
        </div>
        <span
          data-testid="connection-status"
          style={{
            padding: '2px 8px',
            borderRadius: '999px',
            fontSize: '12px',
            fontWeight: 600,
            color: palette.fg,
            background: palette.bg,
          }}
        >
          {effectiveStatus.toLowerCase()}
        </span>
      </div>

      {messagingWindow ? <WindowBadge window={messagingWindow} theme={theme} /> : null}
      {children}

      {onDisconnect ? (
        <div>
          <button
            type="button"
            onClick={handleDisconnect}
            disabled={busy}
            className="melon-channels-disconnect-button"
            style={{
              padding: '6px 12px',
              fontSize: '13px',
              fontWeight: 600,
              fontFamily: tokens.fontFamily,
              color: tokens.foreground,
              background: 'transparent',
              border: `1px solid ${tokens.border}`,
              borderRadius: tokens.radius,
              cursor: busy ? 'not-allowed' : 'pointer',
              opacity: busy ? 0.6 : 1,
            }}
          >
            {busy ? 'Disconnecting…' : disconnectLabel}
          </button>
        </div>
      ) : null}
    </div>
  );
}
