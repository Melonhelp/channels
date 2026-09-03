import { useEffect, useRef, useState } from 'react';

import type { Channel, ChannelsReturn, SetupFailureReason } from './types';

/** Query params the hosted connect flow appends to your `returnUrl` / `failureUrl`. */
export const CHANNELS_RETURN_PARAMS = [
  'channels',
  'channel',
  'connectionId',
  'setupLinkId',
  'reason',
] as const;

/** Human-readable copy for every documented failure slug. */
export const FAILURE_MESSAGES: Record<string, string> = {
  user_denied: 'The account owner cancelled the authorization.',
  instagram_auth_failed: 'Instagram rejected the authorization. Try again.',
  not_professional_account:
    'That Instagram account is not a Professional (Business or Creator) account.',
  token_exchange_failed: 'We could not exchange the authorization code for a token.',
  link_expired: 'This connect link has expired. Ask for a new one.',
  already_used: 'This connect link was already used.',
  account_already_connected: 'That account is already connected to another customer.',
  reconnect_mismatch: 'You signed in with a different account than the one being reconnected.',
  facebook_auth_failed: 'Facebook rejected the authorization. Try again.',
  phone_verification_failed: 'The phone number could not be verified.',
  number_not_registered: 'The phone number is not registered with WhatsApp.',
  setup_abandoned: 'The connect flow was closed before it finished.',
  setup_link_failed: 'We could not create the connect link. Try again.',
};

export function failureMessage(reason: SetupFailureReason | undefined | null): string {
  if (!reason) return 'The connection could not be completed.';
  return FAILURE_MESSAGES[reason] ?? 'The connection could not be completed.';
}

/** Parse a `location.search` string (with or without the leading `?`). */
export function parseChannelsReturn(search: string): ChannelsReturn | null {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const status = params.get('channels');
  if (status !== 'connected' && status !== 'failed') return null;

  const result: ChannelsReturn = { status };
  const channel = params.get('channel');
  if (channel) result.channel = channel as Channel;
  const connectionId = params.get('connectionId');
  if (connectionId) result.connectionId = connectionId;
  const setupLinkId = params.get('setupLinkId');
  if (setupLinkId) result.setupLinkId = setupLinkId;
  const reason = params.get('reason');
  if (reason) result.reason = reason as SetupFailureReason;
  return result;
}

/** Strip the Channels params from a URL string, keeping everything else intact. */
export function stripChannelsParams(href: string): string {
  const url = new URL(href);
  for (const param of CHANNELS_RETURN_PARAMS) url.searchParams.delete(param);
  const query = url.searchParams.toString();
  return `${url.pathname}${query ? `?${query}` : ''}${url.hash}`;
}

export interface UseChannelsReturnOptions {
  /** Only react to a return for this channel. Omit to react to any channel. */
  channel?: Channel;
  onConnected?: (result: ChannelsReturn) => void;
  onFailed?: (result: ChannelsReturn, error?: unknown) => void;
  /** Remove the Channels params from the address bar. Default `true`. */
  cleanUrl?: boolean;
  /** Override the query string to parse (SSR frameworks, tests). */
  search?: string;
}

/**
 * Reads the `?channels=connected|failed&…` query the hosted connect flow appends
 * when it sends the user back, fires the matching callback exactly once, and
 * cleans the URL so a refresh does not replay it.
 *
 * ```tsx
 * useChannelsReturn({
 *   onConnected: (r) => router.refresh(),
 *   onFailed: (r) => toast.error(failureMessage(r.reason)),
 * });
 * ```
 */
export function useChannelsReturn(options: UseChannelsReturnOptions = {}): ChannelsReturn | null {
  const { channel, cleanUrl = true, search } = options;
  const [result, setResult] = useState<ChannelsReturn | null>(null);
  const handled = useRef(false);
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (handled.current) return;
    const query = search ?? (typeof window === 'undefined' ? '' : window.location.search);
    const parsed = parseChannelsReturn(query || '');
    if (!parsed) return;
    if (channel && parsed.channel && parsed.channel !== channel) return;

    handled.current = true;
    setResult(parsed);

    if (cleanUrl && typeof window !== 'undefined' && window.history?.replaceState) {
      try {
        window.history.replaceState({}, '', stripChannelsParams(window.location.href));
      } catch {
        /* history is unavailable (sandboxed iframe) — not worth failing over */
      }
    }

    if (parsed.status === 'connected') latest.current.onConnected?.(parsed);
    else latest.current.onFailed?.(parsed);
  }, [channel, cleanUrl, search]);

  return result;
}
