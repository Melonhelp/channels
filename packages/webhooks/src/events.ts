/**
 * Melonhelp Channels webhook event catalog — the `v1` contract.
 *
 * Mirrors `docs/CONTRACT.md` ("Catálogo de eventos") and `spec/webhooks.yaml`.
 * These types are re-exported by `@melonhelp/channels-sdk`, so keep the two in
 * sync: the SDK has no event types of its own.
 */

export type ChannelSlug = 'whatsapp' | 'instagram' | 'slack' | 'email';

export type ProviderKey = 'KAPSO' | 'EVOLUTION' | 'INSTAGRAM' | 'SLACK' | 'RESEND' | (string & {});

export type ConnectionStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'DISCONNECTED'
  | 'ERROR'
  | 'REVOKED'
  | (string & {});

/** Present in the `data` of every event. */
export interface EventConnection {
  id: string;
  channel: ChannelSlug;
  provider: ProviderKey;
  externalId: string;
  displayName: string | null;
  status: ConnectionStatus;
}

/** Present in the `data` of every event. `ref` is your `external_customer_id`. */
export interface EventCustomer {
  id: string;
  ref: string | null;
  name: string;
}

export interface EventContact {
  id: string;
  peerId: string;
  name: string | null;
  handle: string | null;
}

/**
 * Service-window state for the conversation.
 * - `open` — inside the 24 h service window (or a channel with no window).
 * - `human_agent` — Instagram human-agent handover (7 days).
 * - `closed` — outside every window; only templates (WhatsApp) can reopen it.
 *
 * Slack and email have no window: `state: "open"`, `expiresAt: null`.
 */
export type WindowStateName = 'open' | 'human_agent' | 'closed';

export interface EventWindow {
  state: WindowStateName;
  open: boolean;
  expiresAt: string | null;
  humanAgentExpiresAt?: string | null;
  lastInboundAt: string | null;
}

export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker' | 'file';

export interface EventMedia {
  id: string;
  kind: MediaKind;
  mime: string | null;
  filename: string | null;
  size: number | null;
  /** Authenticated URL — `GET /v1/media/:id` with your API key. Not public. */
  url: string;
}

/** Thread context (email `Message-ID` chain, Slack channel/thread). */
export interface EventThread {
  id?: string;
  subject?: string;
  inReplyTo?: string;
  references?: string[];
  cc?: string[];
  channelId?: string;
  threadTs?: string;
}

export type MessageDirection = 'inbound' | 'echo';
export type MessageOrigin = 'customer' | 'business_app' | 'api' | 'backfill';
export type MessageKind =
  | 'text'
  | 'media'
  | 'reaction'
  | 'postback'
  | 'story_reply'
  | 'story_mention'
  | 'referral'
  | 'unsupported'
  | 'deleted';

export interface EventMessagePart {
  id: string;
  providerMessageId: string;
  text: string;
  timestamp: string;
}

export interface EventMessage {
  id: string;
  direction: MessageDirection;
  origin: MessageOrigin;
  kind: MessageKind;
  providerMessageId: string;
  from: { id: string; name: string | null };
  to: { id: string };
  text: string;
  media: EventMedia[];
  thread: EventThread | null;
  extra?: {
    replyTo?: unknown;
    quickReply?: unknown;
    story?: unknown;
    referral?: unknown;
    [key: string]: unknown;
  };
  timestamp: string;
  /** Present when a debounced burst was coalesced into a single event. */
  parts?: EventMessagePart[];
}

export interface EventReaction {
  messageId: string | null;
  providerMessageId: string;
  action: 'react' | 'unreact';
  emoji: string | null;
}

export interface EventRead {
  providerMessageId: string;
  at: string;
}

export interface EventPostback {
  title: string | null;
  payload: string;
  providerMessageId: string;
}

export interface EventDelivery {
  outboundMessageId: string;
  providerMessageId?: string;
  status: 'sent' | 'failed';
  error?: string;
}

export interface EventComment {
  id: string;
  providerCommentId: string;
  mediaId: string | null;
  parentId: string | null;
  from: { id: string; username: string | null };
  text: string;
  kind: 'comment' | 'mention' | 'live_comment';
  receivedAt: string;
}

export interface EventChange {
  status: ConnectionStatus;
  previous?: ConnectionStatus;
  reason?: string;
}

export interface EventTokenExpiring {
  expiresAt: string;
  daysLeft: number;
}

export interface EventTokenExpired {
  expiredAt: string;
}

export interface EventSetupLinkRef {
  id: string;
  status: SetupLinkStatus;
  setupStatus: SetupLinkSetupStatus;
}

export type SetupLinkStatus = 'active' | 'revoked' | 'expired';
export type SetupLinkSetupStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

/** Fields shared by the `data` of every event type. */
export interface EventDataBase {
  connection: EventConnection;
  customer: EventCustomer;
}

export interface MessageReceivedData extends EventDataBase {
  contact: EventContact;
  message: EventMessage;
  window: EventWindow;
}

/** Written by the team from the native app (`message.origin = "business_app"`). */
export type MessageEchoData = MessageReceivedData;

export interface MessageReactionData extends EventDataBase {
  contact: EventContact;
  reaction: EventReaction;
}

export interface MessageReadData extends EventDataBase {
  contact: EventContact;
  read: EventRead;
}

export interface MessagePostbackData extends EventDataBase {
  contact: EventContact;
  postback: EventPostback;
}

export interface MessageStatusData extends EventDataBase {
  delivery: EventDelivery;
}

export interface CommentReceivedData extends EventDataBase {
  comment: EventComment;
}

export interface ConversationWindowData extends EventDataBase {
  contact: EventContact;
  window: EventWindow;
}

export interface ConnectionUpdatedData extends EventDataBase {
  change: EventChange;
}

export interface ConnectionTokenExpiringData extends EventDataBase {
  token: EventTokenExpiring;
}

export interface ConnectionTokenExpiredData extends EventDataBase {
  token: EventTokenExpired;
}

export interface SetupCompletedData extends EventDataBase {
  setupLink: EventSetupLinkRef;
}

export type PingData = Record<string, never>;

/** Envelope shared by every delivery. `id` is the idempotency key (`dlv_…`). */
export interface WebhookEnvelope<TType extends string, TData> {
  id: string;
  type: TType;
  timestamp: string;
  version: 'v1' | (string & {});
  data: TData;
}

export type MessageReceivedEvent = WebhookEnvelope<'message.received', MessageReceivedData>;
export type MessageEchoEvent = WebhookEnvelope<'message.echo', MessageEchoData>;
export type MessageReactionEvent = WebhookEnvelope<'message.reaction', MessageReactionData>;
export type MessageReadEvent = WebhookEnvelope<'message.read', MessageReadData>;
export type MessagePostbackEvent = WebhookEnvelope<'message.postback', MessagePostbackData>;
export type MessageStatusEvent = WebhookEnvelope<'message.status', MessageStatusData>;
export type CommentReceivedEvent = WebhookEnvelope<'comment.received', CommentReceivedData>;
export type ConversationWindowExpiringEvent = WebhookEnvelope<
  'conversation.window_expiring',
  ConversationWindowData
>;
export type ConversationWindowClosedEvent = WebhookEnvelope<'conversation.window_closed', ConversationWindowData>;
export type ConnectionUpdatedEvent = WebhookEnvelope<'connection.updated', ConnectionUpdatedData>;
export type ConnectionTokenExpiringEvent = WebhookEnvelope<
  'connection.token_expiring',
  ConnectionTokenExpiringData
>;
export type ConnectionTokenExpiredEvent = WebhookEnvelope<'connection.token_expired', ConnectionTokenExpiredData>;
export type SetupCompletedEvent = WebhookEnvelope<'setup.completed', SetupCompletedData>;
export type PingEvent = WebhookEnvelope<'ping', PingData>;

/** Discriminated union of every `v1` event. Narrow on `event.type`. */
export type ChannelsWebhookEvent =
  | MessageReceivedEvent
  | MessageEchoEvent
  | MessageReactionEvent
  | MessageReadEvent
  | MessagePostbackEvent
  | MessageStatusEvent
  | CommentReceivedEvent
  | ConversationWindowExpiringEvent
  | ConversationWindowClosedEvent
  | ConnectionUpdatedEvent
  | ConnectionTokenExpiringEvent
  | ConnectionTokenExpiredEvent
  | SetupCompletedEvent
  | PingEvent;

export type ChannelsWebhookEventType = ChannelsWebhookEvent['type'];

/** Every event type in the `v1` catalog, in catalog order. */
export const WEBHOOK_EVENT_TYPES = [
  'message.received',
  'message.echo',
  'message.reaction',
  'message.read',
  'message.postback',
  'message.status',
  'comment.received',
  'conversation.window_expiring',
  'conversation.window_closed',
  'connection.updated',
  'connection.token_expiring',
  'connection.token_expired',
  'setup.completed',
  'ping',
] as const satisfies readonly ChannelsWebhookEventType[];

/** Narrows an event to a single type: `if (isEventType(e, 'message.received')) …`. */
export function isEventType<T extends ChannelsWebhookEventType>(
  event: ChannelsWebhookEvent,
  type: T,
): event is Extract<ChannelsWebhookEvent, { type: T }> {
  return event.type === type;
}
