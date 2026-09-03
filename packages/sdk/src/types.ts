/**
 * Resource shapes of the Channels `/v1` API — the TypeScript face of
 * `spec/openapi.yaml`. Event payload types live in
 * `@melonhelp/channels-webhooks` and are re-exported from the package root.
 */
import type {
  ChannelSlug,
  ConnectionStatus,
  EventMedia,
  EventThread,
  MediaKind,
  MessageDirection,
  MessageKind,
  MessageOrigin,
  ProviderKey,
  SetupLinkSetupStatus,
  SetupLinkStatus,
  WindowStateName,
} from '@melonhelp/channels-webhooks';

export type {
  ChannelSlug,
  ConnectionStatus,
  MediaKind,
  MessageDirection,
  MessageKind,
  MessageOrigin,
  ProviderKey,
  SetupLinkSetupStatus,
  SetupLinkStatus,
  WindowStateName,
};

/** ISO-8601 timestamp, e.g. `2026-09-03T12:00:00.000Z`. */
export type ISODateString = string;

// ── Project ──────────────────────────────────────────────────────────────────

export interface Project {
  id: string;
  name: string;
  kind: string;
  keyPrefix: string;
  active: boolean;
  createdAt: ISODateString;
}

/** Usage counters for the current calendar month (UTC). Informational only. */
export interface Usage {
  /** `YYYY-MM`. */
  period: string;
  /** Message events delivered to your project. */
  inbound: number;
  /** Messages you sent through `POST /v1/messages`. */
  outbound: number;
  /** Webhook delivery attempts. */
  deliveries: number;
  /** `inbound + outbound`. */
  messages: number;
  /** Connections with an active route to your project. */
  connections: number;
}

export interface Me {
  project: Project;
  webhookUrl: string | null;
  /** Set while webhook auto-pause is in effect; clear it with `webhook.resume()`. */
  webhookPausedAt?: ISODateString | null;
  usage: Usage;
}

// ── Customers ────────────────────────────────────────────────────────────────

/** A tenant of yours. `ref` is your own `external_customer_id`. */
export interface Customer {
  id: string;
  ref: string | null;
  name: string;
  createdAt: ISODateString;
  updatedAt?: ISODateString;
  metadata?: Record<string, unknown>;
}

export interface CustomerUpdateParams {
  name?: string;
  metadata?: Record<string, unknown>;
}

// ── Connections ──────────────────────────────────────────────────────────────

export interface Connection {
  id: string;
  customerId: string;
  channel: ChannelSlug;
  provider: ProviderKey;
  externalId: string;
  displayName: string | null;
  status: ConnectionStatus;
  meta: Record<string, unknown>;
  settings: Record<string, unknown>;
  tokenExpiresAt: ISODateString | null;
  lastInboundAt: ISODateString | null;
  lastError: string | null;
  createdAt: ISODateString;
  updatedAt: ISODateString;
}

export interface ConnectionListParams {
  /** Your `external_customer_id`. */
  customer?: string;
  channel?: ChannelSlug;
  status?: ConnectionStatus;
  limit?: number;
  cursor?: string;
}

export interface ConnectionUpdateParams {
  displayName?: string | null;
  settings?: Record<string, unknown>;
}

/** Live provider diagnosis: token validity, webhook subscription, etc. */
export interface ConnectionHealth {
  ok?: boolean;
  [key: string]: unknown;
}

export interface ConnectionWithHealth {
  connection: Connection;
  health: ConnectionHealth;
}

// ── Contacts & window ────────────────────────────────────────────────────────

export interface Window {
  state: WindowStateName;
  open: boolean;
  expiresAt: ISODateString | null;
  humanAgentExpiresAt?: ISODateString | null;
  lastInboundAt: ISODateString | null;
}

export interface Contact {
  id: string;
  peerId: string;
  name: string | null;
  handle: string | null;
  profile?: Record<string, unknown>;
  lastInboundAt: ISODateString | null;
  lastOutboundAt: ISODateString | null;
  createdAt: ISODateString;
  window: Window;
}

export interface ContactListParams {
  limit?: number;
  cursor?: string;
}

// ── Messages ─────────────────────────────────────────────────────────────────

export type MessageStatus = 'QUEUED' | 'SENT' | 'FAILED' | 'CANCELLED' | (string & {});

export type Media = EventMedia;
export type Thread = EventThread;

/** A row of the unified history: inbound, echo or outbound. */
export interface Message {
  id: string;
  connectionId?: string;
  direction: MessageDirection | 'outbound';
  origin?: MessageOrigin;
  kind?: MessageKind | 'text' | 'media' | 'template' | 'action';
  peerId: string;
  text: string;
  media?: Media[];
  thread?: Thread | null;
  status?: MessageStatus;
  providerMessageId: string | null;
  error?: string | null;
  createdAt: ISODateString;
}

/** What `POST /v1/messages` accepted (and what `GET /v1/messages/:id` returns). */
export interface OutboundMessage {
  id: string;
  connectionId: string;
  peerId: string;
  kind: 'text' | 'media' | 'template' | 'action' | (string & {});
  status: MessageStatus;
  payload: Record<string, unknown>;
  providerMessageId: string | null;
  error: string | null;
  sentAt: ISODateString | null;
  createdAt: ISODateString;
}

export interface OutboundMediaInput {
  url: string;
  kind: MediaKind;
  filename?: string;
  caption?: string;
  mime?: string;
}

export interface TemplateInput {
  name: string;
  language: string;
  components?: unknown[];
}

export type MessageAction = 'mark_seen' | 'typing_on' | 'typing_off';

export interface ReactionInput {
  /** Provider id of the message being reacted to (wamid / mid / Slack ts). */
  providerMessageId: string;
  /** Omit to remove an existing reaction. */
  emoji?: string;
}

export interface QuickReplyInput {
  title: string;
  payload: string;
  imageUrl?: string;
}

export interface ButtonInput {
  type: 'postback' | 'web_url';
  title: string;
  payload?: string;
  url?: string;
}

export interface GenericElementInput {
  title: string;
  subtitle?: string;
  imageUrl?: string;
  defaultActionUrl?: string;
  buttons?: ButtonInput[];
}

export interface SendOptions {
  /** Instagram: send under the 7-day human-agent handover instead of the 24 h window. */
  humanAgent?: boolean;
  thread?: Thread;
  /** Email: display name of the sender. */
  fromName?: string;
  /** Instagram: one-shot reply token from a comment private reply. */
  replyToken?: string;
  /** Provider id of the message being replied to. */
  replyTo?: string;
}

/**
 * `POST /v1/messages` body. Exactly one payload kind must be present:
 * `text`, `media`, `template`, `action`, `reaction`, `quickReplies`,
 * `buttons` or `generic`.
 */
export interface SendMessageParams {
  connectionId: string;
  /** The peer id from the event (`data.message.from.id`). */
  to: string;
  text?: string;
  media?: OutboundMediaInput;
  template?: TemplateInput;
  action?: MessageAction;
  reaction?: ReactionInput;
  quickReplies?: QuickReplyInput[];
  buttons?: ButtonInput[];
  generic?: GenericElementInput[];
  options?: SendOptions;
}

export interface MessageListParams {
  peerId?: string;
  direction?: MessageDirection | 'outbound';
  limit?: number;
  cursor?: string;
}

// ── Media ────────────────────────────────────────────────────────────────────

export interface MediaDownload {
  bytes: Uint8Array;
  contentType: string;
  filename: string;
  size: number;
}

// ── Events ───────────────────────────────────────────────────────────────────

export type DeliveryStatus = 'PENDING' | 'DELIVERED' | 'FAILED' | 'DEAD' | (string & {});

/** One attempt to deliver an event to your webhook. */
export interface EventDeliveryRecord {
  id: string;
  eventType: string;
  status: DeliveryStatus;
  attempts: number;
  createdAt: ISODateString;
  deliveredAt: ISODateString | null;
  connectionId?: string | null;
  responseStatus?: number | null;
  error?: string | null;
  payload?: unknown;
}

export interface EventListParams {
  since?: string | Date;
  until?: string | Date;
  type?: string;
  connectionId?: string;
  status?: DeliveryStatus;
  limit?: number;
  cursor?: string;
}

export interface EventReplayParams {
  since: string | Date;
  until?: string | Date;
  connectionId?: string;
  type?: string;
}

export interface EventReplayResult {
  count: number;
}

// ── Routes ───────────────────────────────────────────────────────────────────

export interface Route {
  id: string;
  connectionId: string;
  active: boolean;
  webhookUrl: string | null;
  config: { debounceSeconds?: number; events?: string[]; [key: string]: unknown };
  createdAt: ISODateString;
  updatedAt?: ISODateString;
}

export interface RouteCreateParams {
  connectionId: string;
  /** Coalesce a burst of inbound messages into one event. `0` disables. */
  debounceSeconds?: number;
  /** Per-route webhook override; falls back to the project webhook URL. */
  webhookUrl?: string | null;
  /** Event types to deliver. Empty or omitted = all of them. */
  events?: string[];
}

// ── Setup links ──────────────────────────────────────────────────────────────

/** 12 brand colours for the hosted connect page (Kapso-compatible). */
export interface SetupLinkTheme {
  primaryColor?: string;
  primaryTextColor?: string;
  backgroundColor?: string;
  surfaceColor?: string;
  textColor?: string;
  mutedTextColor?: string;
  borderColor?: string;
  accentColor?: string;
  successColor?: string;
  warningColor?: string;
  errorColor?: string;
  logoUrl?: string;
  [key: string]: unknown;
}

export interface SetupLink {
  id: string;
  url: string;
  channel: ChannelSlug;
  /** Lifecycle of the *link*: usable, revoked or expired. */
  status: SetupLinkStatus;
  /** Progress of the *connection attempt* behind the link. */
  setupStatus: SetupLinkSetupStatus;
  customer: { id: string; ref: string | null; name: string };
  returnUrl: string | null;
  failureUrl: string | null;
  theme: SetupLinkTheme | null;
  language: string | null;
  reconnectConnectionId: string | null;
  connectionId: string | null;
  expiresAt: ISODateString;
  createdAt: ISODateString;
}

export interface SetupLinkCreateParams {
  channel: ChannelSlug;
  customer: { ref: string; name?: string };
  returnUrl?: string;
  failureUrl?: string;
  theme?: SetupLinkTheme;
  /** BCP-47 tag for the hosted page, e.g. `es` or `pt-BR`. */
  language?: string;
  /** Force a re-OAuth of exactly this connection; fails if another account signs in. */
  reconnectConnectionId?: string;
  options?: {
    /** WhatsApp only. */
    connectionTypes?: ('dedicated' | 'coexistence')[];
    [key: string]: unknown;
  };
}

export interface SetupLinkUpdateParams {
  returnUrl?: string | null;
  failureUrl?: string | null;
  theme?: SetupLinkTheme | null;
  language?: string | null;
  expiresAt?: string | Date;
}

/** Slugs the hosted flow can append as `?channels=failed&reason=…`. */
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
  | (string & {});

// ── Webhook management ───────────────────────────────────────────────────────

export interface WebhookTestResult {
  /** Delivery id of the signed `ping` that was sent. */
  deliveryId: string;
  url: string;
  /** Status code your endpoint answered with, or `null` if it never responded. */
  status: number | null;
  ok: boolean;
  durationMs?: number;
  error?: string | null;
}

export interface WebhookResumeResult {
  resumed: boolean;
  pendingDeliveries?: number;
}

// ── Instagram ────────────────────────────────────────────────────────────────

export interface InstagramProfile {
  id: string;
  username: string | null;
  name: string | null;
  profilePictureUrl: string | null;
  followersCount?: number | null;
  accountType?: string | null;
}

export interface InstagramComment {
  id: string;
  providerCommentId: string;
  mediaId: string | null;
  parentId: string | null;
  from: { id: string; username: string | null };
  text: string;
  kind: 'comment' | 'mention' | 'live_comment';
  hidden?: boolean;
  receivedAt: ISODateString;
}

export interface InstagramCommentListParams {
  since?: string | Date;
  mediaId?: string;
  limit?: number;
  cursor?: string;
}

export interface IceBreaker {
  question: string;
  payload: string;
}

export interface IceBreakersConfig {
  /** BCP-47 locale; `default` applies to everything else. */
  locale?: string;
  iceBreakers: IceBreaker[];
}

export interface PersistentMenuItem {
  type: 'postback' | 'web_url';
  title: string;
  payload?: string;
  url?: string;
}

export interface PersistentMenuConfig {
  locale?: string;
  composerInputDisabled?: boolean;
  callToActions: PersistentMenuItem[];
}

export interface InstagramReconcileResult {
  scanned: number;
  imported: number;
  skipped: number;
}

// ── WhatsApp ─────────────────────────────────────────────────────────────────

export type TemplateCategory = 'UTILITY' | 'MARKETING' | 'AUTHENTICATION';

export interface WhatsAppTemplate {
  id?: string;
  name: string;
  language: string;
  category: TemplateCategory;
  status?: string;
  components: unknown[];
}

export interface WhatsAppTemplateExample {
  key: string;
  title: string;
  description: string;
  payload: {
    name: string;
    category: TemplateCategory;
    language: string;
    parameter_format?: 'POSITIONAL' | 'NAMED';
    components: unknown[];
  };
}

export interface WhatsAppTemplateCreateParams {
  /** Create from a catalog example… */
  exampleKey?: string;
  /** …or send the full Cloud API payload. */
  payload?: WhatsAppTemplateExample['payload'];
}

export interface WhatsAppResolveResult {
  id: string;
  status: ConnectionStatus;
  displayName: string | null;
}

export interface WhatsAppBackfillResult {
  imported: number;
  skipped: number;
}

export interface EvolutionCreateParams {
  customer: { ref: string; name?: string };
  phoneNumber?: string;
}

export interface EvolutionQr {
  /** Data-URL PNG of the pairing QR. */
  qrcode: string | null;
  /** Evolution's 8-character pairing code, when available. */
  pairingCode?: string | null;
  status: ConnectionStatus;
}

// ── Slack ────────────────────────────────────────────────────────────────────

export interface SlackChannel {
  id: string;
  name: string;
  isPrivate: boolean;
  isMember?: boolean;
  topic?: string | null;
}

// ── Email ────────────────────────────────────────────────────────────────────

export interface EmailAddressCreateParams {
  customer: { ref: string; name?: string };
  /** Local part of `<localPart>@<EMAIL_INBOUND_DOMAIN>`. Derived from the name if omitted. */
  localPart?: string;
}

// ── Test helpers ─────────────────────────────────────────────────────────────

export interface TestTriggerParams {
  /** Event type to synthesize, e.g. `message.received`. */
  type: string;
  connectionId?: string;
  /** Deep-merged over the generated `data`. */
  data?: Record<string, unknown>;
}

export interface TestTriggerResult {
  deliveryId: string;
  type: string;
}
