/** Why a webhook failed verification. Stable strings — safe to switch on. */
export type WebhookVerificationErrorCode =
  /** No usable signature headers were present. */
  | 'missing_headers'
  /** `webhook-timestamp` / `t=` was absent or not an integer. */
  | 'invalid_timestamp'
  /** Timestamp is outside the tolerance window (replay protection). */
  | 'timestamp_out_of_range'
  /** No provided signature matched the secret. */
  | 'invalid_signature'
  /** The body was not valid JSON, or not a Channels event envelope. */
  | 'invalid_body';

/**
 * Thrown by `verifyWebhook` / `constructEvent`. Always answer the delivery with
 * `400` (bad body) or `401` (bad signature) — never `2xx`, or the gateway marks
 * the event delivered and stops retrying.
 */
export class WebhookVerificationError extends Error {
  readonly code: WebhookVerificationErrorCode;
  /** Suggested HTTP status for the response: 400 for body problems, 401 otherwise. */
  readonly status: number;

  constructor(code: WebhookVerificationErrorCode, message: string) {
    super(message);
    this.name = 'WebhookVerificationError';
    this.code = code;
    this.status = code === 'invalid_body' ? 400 : 401;
    Object.setPrototypeOf(this, WebhookVerificationError.prototype);
  }
}

export function isWebhookVerificationError(value: unknown): value is WebhookVerificationError {
  return value instanceof WebhookVerificationError;
}
