import {
  useCallback,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';

import { ChannelIcon } from './ChannelIcon';
import { CHANNEL_LABELS, resolveTheme } from './theme';
import { useChannelsReturn } from './useChannelsReturn';
import type { Channel, ChannelsReturn, ChannelsTheme } from './types';

/** What `POST /v1/setup-links` returns. Only `url` is required by the button. */
export interface SetupLinkResult {
  url: string;
  id?: string;
  status?: string;
  setupStatus?: string;
  expiresAt?: string;
}

export interface ConnectButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onError'> {
  /** Which channel this button connects. */
  channel: Channel;
  /**
   * Server-side function that creates a setup link and returns its `url`.
   * The API key must NEVER reach the browser — call the Channels SDK from a
   * server action, route handler or your own backend endpoint.
   */
  createSetupLink: () => Promise<string | SetupLinkResult>;
  /** Fired when the user comes back with `?channels=connected`. */
  onConnected?: (result: ChannelsReturn) => void;
  /** Fired on `?channels=failed`, and when `createSetupLink()` throws. */
  onFailed?: (result: ChannelsReturn, error?: unknown) => void;
  /** Button content. Defaults to `Connect {Channel}`. */
  label?: ReactNode;
  theme?: ChannelsTheme;
  /** Hide the channel glyph. */
  hideIcon?: boolean;
  /** Text shown while the setup link is being created. */
  loadingLabel?: ReactNode;
  /** Escape hatch for tests or custom routers. Defaults to `window.location.assign`. */
  navigate?: (url: string) => void;
}

const BASE_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  padding: '10px 16px',
  fontSize: '14px',
  fontWeight: 600,
  lineHeight: '20px',
  cursor: 'pointer',
  border: '1px solid transparent',
  transition: 'opacity 120ms ease-in-out',
  textDecoration: 'none',
};

function defaultNavigate(url: string): void {
  if (typeof window !== 'undefined') window.location.assign(url);
}

/**
 * Starts the hosted connect flow for one channel.
 *
 * 1. calls your `createSetupLink()` (a server action / your backend),
 * 2. sends the browser to the returned hosted URL,
 * 3. when the user comes back, parses `?channels=…` and fires `onConnected` /
 *    `onFailed` — so keep the button mounted on the return page.
 */
export function ConnectButton({
  channel,
  createSetupLink,
  onConnected,
  onFailed,
  label,
  theme,
  hideIcon = false,
  loadingLabel = 'Redirecting…',
  navigate = defaultNavigate,
  className,
  style,
  disabled,
  onClick,
  type = 'button',
  ...rest
}: ConnectButtonProps) {
  const [busy, setBusy] = useState(false);
  const tokens = resolveTheme(theme);

  useChannelsReturn({ channel, onConnected, onFailed });

  const handleClick = useCallback(
    async (event: MouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
      if (event.defaultPrevented || busy) return;
      setBusy(true);
      try {
        const created = await createSetupLink();
        const url = typeof created === 'string' ? created : created?.url;
        if (!url) throw new Error('createSetupLink() must resolve to a setup link URL');
        navigate(url);
      } catch (error) {
        setBusy(false);
        onFailed?.({ status: 'failed', channel, reason: 'setup_link_failed' }, error);
      }
    },
    [busy, channel, createSetupLink, navigate, onClick, onFailed],
  );

  const isDisabled = Boolean(disabled) || busy;

  return (
    <button
      {...rest}
      type={type}
      onClick={handleClick}
      disabled={isDisabled}
      data-channel={channel}
      data-busy={busy ? 'true' : undefined}
      aria-busy={busy || undefined}
      className={className ?? 'melon-channels-connect-button'}
      style={{
        ...BASE_STYLE,
        fontFamily: tokens.fontFamily,
        borderRadius: tokens.radius,
        background: tokens.accent,
        color: tokens.accentForeground,
        opacity: isDisabled ? 0.6 : 1,
        cursor: isDisabled ? 'not-allowed' : 'pointer',
        ...style,
      }}
    >
      {hideIcon ? null : <ChannelIcon channel={channel} size={18} color="currentColor" title={null} />}
      <span>{busy ? loadingLabel : (label ?? `Connect ${CHANNEL_LABELS[channel]}`)}</span>
    </button>
  );
}
