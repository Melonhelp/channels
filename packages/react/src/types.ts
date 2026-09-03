/**
 * Public types. These mirror `docs/CONTRACT.md` — the authoritative description
 * of the Channels API, webhooks and setup links.
 */

/** A messaging channel supported by the gateway. */
export type Channel = 'whatsapp' | 'instagram' | 'slack' | 'email';

export const CHANNELS: readonly Channel[] = ['whatsapp', 'instagram', 'slack', 'email'];

/**
 * Lifecycle of a connection (`conn_…`), as returned by `/v1/connections`.
 * The API uses upper case; the card also accepts lower case and unknown values.
 */
export type ConnectionStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'DISCONNECTED'
  | 'ERROR'
  | 'REVOKED'
  | (string & {});

/** State of the messaging window for one contact. */
export type WindowState = 'open' | 'human_agent' | 'closed';

/**
 * The 24h window, as delivered inside `message.received` and
 * `conversation.window_*` events, and by `GET /v1/connections/:id/contacts/:peerId`.
 */
export interface MessagingWindow {
  state: WindowState;
  open: boolean;
  /** ISO timestamp when the standard 24h window closes. */
  expiresAt?: string | null;
  /** ISO timestamp when the extended human-agent window (7 days) closes. */
  humanAgentExpiresAt?: string | null;
  lastInboundAt?: string | null;
}

/** One connected account: a WhatsApp number, an IG account, a Slack workspace, an address. */
export interface Connection {
  id: string;
  channel: Channel;
  /** Engine behind the channel, e.g. `kapso`, `evolution`, `instagram`, `slack`, `resend`. */
  provider?: string;
  /** Provider-side id (phone number id, IG user id, Slack team id, email address). */
  externalId?: string;
  displayName?: string | null;
  status?: ConnectionStatus;
  createdAt?: string;
}

/**
 * `reason=` slugs returned on the failure redirect of a setup link.
 * See `docs/CONTRACT.md`, section "Redirect de setup link".
 */
export type SetupFailureReason =
  | 'user_denied'
  | 'instagram_auth_failed'
  | 'not_professional_account'
  | 'token_exchange_failed'
  | 'link_expired'
  | 'already_used'
  | 'account_already_connected'
  | 'reconnect_mismatch'
  | 'facebook_auth_failed'
  | 'phone_verification_failed'
  | 'number_not_registered'
  | 'setup_abandoned'
  /** Emitted client-side by `<ConnectButton />` when `createSetupLink()` throws. */
  | 'setup_link_failed'
  | (string & {});

/** Parsed result of the `?channels=…` query the hosted flow appends to your return URL. */
export interface ChannelsReturn {
  status: 'connected' | 'failed';
  channel?: Channel;
  connectionId?: string;
  setupLinkId?: string;
  reason?: SetupFailureReason;
}

/** Minimal design tokens. Everything is inline styles — no CSS framework required. */
export interface ChannelsTheme {
  accent?: string;
  accentForeground?: string;
  background?: string;
  foreground?: string;
  muted?: string;
  border?: string;
  radius?: number | string;
  fontFamily?: string;
}
