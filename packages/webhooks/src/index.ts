/**
 * `@melonhelp/channels-webhooks` — verify Melonhelp Channels webhooks.
 *
 * Zero runtime dependencies. Works on Node ≥ 18, Bun, Deno, Cloudflare Workers
 * and any other Web Crypto runtime.
 *
 * ```ts
 * import { verifyWebhook } from '@melonhelp/channels-webhooks';
 *
 * const event = verifyWebhook({
 *   secret: process.env.CHANNELS_WEBHOOK_SECRET!,
 *   headers: req.headers,
 *   body: rawBody, // the exact bytes, never JSON.stringify(JSON.parse(...))
 * });
 * ```
 */
export {
  WebhookVerificationError,
  isWebhookVerificationError,
  type WebhookVerificationErrorCode,
} from './errors';

export { getHeader, type HeadersLike, type HeaderValue } from './headers';

export {
  DEFAULT_TOLERANCE_SECONDS,
  HEADER_EVENT,
  HEADER_ID,
  HEADER_LEGACY_ID,
  HEADER_LEGACY_SIGNATURE,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  HEADER_VERSION,
  constructEvent,
  constructEventAsync,
  signWebhook,
  signWebhookAsync,
  verifyWebhook,
  verifyWebhookAsync,
  type SignWebhookOptions,
  type SignedWebhook,
  type VerifyWebhookOptions,
  type WebhookBody,
} from './verify';

export {
  expressMiddleware,
  expressMiddleware as express,
  fetchHandler,
  nextRouteHandler,
  nextRouteHandler as next,
  type ExpressNext,
  type ExpressOptions,
  type ExpressRequestLike,
  type ExpressResponseLike,
  type FetchHandlerCallback,
  type HandlerOptions,
  type WebRequestLike,
} from './frameworks';

export * from './events';

// Low-level primitives, exported so the SDK and the CLI can reuse them instead
// of shipping a second copy.
export { timingSafeEqualString, webhookSecretBytes } from './crypto';
