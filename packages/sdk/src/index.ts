/**
 * `@melonhelp/channels-sdk` — typed client for the Melonhelp Channels API.
 *
 * One `/v1` surface for WhatsApp, Instagram, Slack and Email: hosted setup
 * links, signed webhooks, and a single `messages.send()`.
 *
 * ```ts
 * import { Channels, WindowExpiredError } from '@melonhelp/channels-sdk';
 *
 * const channels = new Channels({ apiKey: process.env.CHANNELS_API_KEY });
 *
 * const link = await channels.setupLinks.create({
 *   channel: 'instagram',
 *   customer: { ref: 'workspace_42', name: 'Acme' },
 *   returnUrl: 'https://app.acme.com/settings/channels',
 * });
 * // → redirect the user to link.url
 * ```
 */
// Named export only: a default export alongside named ones makes `require()`
// consumers reach for `.default`, which is a classic footgun.
export { Channels, type ClientSignOptions, type ClientVerifyOptions } from './client';

export {
  APIClient,
  DEFAULT_BASE_URL,
  DEFAULT_MAX_RETRIES,
  DEFAULT_TIMEOUT_MS,
  randomIdempotencyKey,
  type ChannelsResponse,
  type ClientOptions,
  type FetchLike,
  type RequestOptions,
} from './core';

export {
  AuthenticationError,
  ChannelsError,
  ConnectionError,
  IdempotencyError,
  InvalidRequestError,
  NotFoundError,
  RateLimitError,
  ServerError,
  TimeoutError,
  WindowExpiredError,
  errorFromResponse,
  type ChannelsErrorOptions,
} from './errors';

export { CursorPage, CursorPagePromise, type CursorPageResponse } from './pagination';

export type { SendOptionsArg } from './resources/core';
export type { InstagramSendParams } from './resources/instagram';
export type { ChannelSetupLinkParams } from './resources/channels';

export * from './types';

/**
 * Webhook verification and the whole event catalog, re-exported so a webhook
 * handler only needs this one package.
 */
export {
  WebhookVerificationError,
  constructEvent,
  isEventType,
  isWebhookVerificationError,
  signWebhook,
  signWebhookAsync,
  verifyWebhook,
  verifyWebhookAsync,
  WEBHOOK_EVENT_TYPES,
  expressMiddleware,
  fetchHandler,
  nextRouteHandler,
  type ChannelsWebhookEvent,
  type ChannelsWebhookEventType,
  type CommentReceivedEvent,
  type ConnectionTokenExpiredEvent,
  type ConnectionTokenExpiringEvent,
  type ConnectionUpdatedEvent,
  type ConversationWindowClosedEvent,
  type ConversationWindowExpiringEvent,
  type EventComment,
  type EventConnection,
  type EventContact,
  type EventCustomer,
  type EventDelivery,
  type EventMessage,
  type EventPostback,
  type EventReaction,
  type EventWindow,
  type MessageEchoEvent,
  type MessagePostbackEvent,
  type MessageReactionEvent,
  type MessageReadEvent,
  type MessageReceivedEvent,
  type MessageStatusEvent,
  type PingEvent,
  type SetupCompletedEvent,
  type SignWebhookOptions,
  type SignedWebhook,
  type VerifyWebhookOptions,
  type WebhookEnvelope,
  type WebhookVerificationErrorCode,
} from '@melonhelp/channels-webhooks';
