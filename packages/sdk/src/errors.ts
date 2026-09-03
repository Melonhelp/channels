/**
 * Error hierarchy. Every failed call throws a `ChannelsError`; the subclasses
 * exist for the cases you actually branch on.
 *
 * The gateway answers `{ error: "<slug>", detail?: … }` — `code` is that slug.
 */
import type { Window } from './types';

export interface ChannelsErrorOptions {
  status: number;
  code: string;
  message?: string;
  detail?: unknown;
  requestId?: string | undefined;
  headers?: Record<string, string>;
  body?: unknown;
}

export class ChannelsError extends Error {
  /** HTTP status. `0` for network/timeout failures. */
  readonly status: number;
  /** Stable slug from the gateway (`window_expired`, `connection_not_found`, …). */
  readonly code: string;
  /** Free-form `detail` from the response body. */
  readonly detail: unknown;
  /** `X-Request-Id`, when the gateway sent one. Quote it in support tickets. */
  readonly requestId: string | undefined;
  readonly headers: Record<string, string>;
  /** The parsed response body, verbatim. */
  readonly body: unknown;

  constructor(options: ChannelsErrorOptions) {
    super(options.message ?? defaultMessage(options));
    this.name = new.target.name;
    this.status = options.status;
    this.code = options.code;
    this.detail = options.detail;
    this.requestId = options.requestId;
    this.headers = options.headers ?? {};
    this.body = options.body;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

function defaultMessage(options: ChannelsErrorOptions): string {
  const detail = typeof options.detail === 'string' ? `: ${options.detail}` : '';
  return `Channels API error ${options.status} ${options.code}${detail}`;
}

/** 401 — missing, malformed or revoked `chk_…` API key. */
export class AuthenticationError extends ChannelsError {}

/** 404 — the resource does not exist, or is not routed to your project. */
export class NotFoundError extends ChannelsError {}

/** 400 / 422 that is not `window_expired` — malformed or unprocessable request. */
export class InvalidRequestError extends ChannelsError {}

/** 409 — the same `Idempotency-Key` was replayed with a different payload. */
export class IdempotencyError extends ChannelsError {}

/** 429 — slow down. `retryAfter` is in **seconds** when the gateway sent it. */
export class RateLimitError extends ChannelsError {
  readonly retryAfter: number | undefined;

  constructor(options: ChannelsErrorOptions & { retryAfter?: number | undefined }) {
    super(options);
    this.retryAfter = options.retryAfter;
  }
}

/**
 * 422 `window_expired` — the 24 h service window closed.
 *
 * WhatsApp: reopen with an approved `template`. Instagram: wait for the user to
 * write again (or use the human-agent handover). Slack/email never raise this.
 */
export class WindowExpiredError extends ChannelsError {
  readonly window: Window | undefined;

  constructor(options: ChannelsErrorOptions & { window?: Window | undefined }) {
    super(options);
    this.window = options.window;
  }
}

/** 5xx from the gateway. Safe to retry; the client already did `maxRetries` times. */
export class ServerError extends ChannelsError {}

/** No HTTP response at all: DNS, TLS, socket or timeout. `status` is `0`. */
export class ConnectionError extends ChannelsError {
  constructor(options: Partial<ChannelsErrorOptions> & { message: string; cause?: unknown }) {
    super({ status: 0, code: options.code ?? 'connection_error', ...options });
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

/** The request exceeded `timeoutMs`. */
export class TimeoutError extends ConnectionError {}

interface ErrorBody {
  error?: unknown;
  detail?: unknown;
  message?: unknown;
  window?: unknown;
}

function windowOf(body: ErrorBody): Window | undefined {
  // The gateway has carried `window` both at the top level (docs/INTEGRATION.md)
  // and inside `detail` (AppError detail). Accept either.
  if (body.window && typeof body.window === 'object') return body.window as Window;
  const detail = body.detail as { window?: unknown } | undefined;
  if (detail && typeof detail === 'object' && detail.window && typeof detail.window === 'object') {
    return detail.window as Window;
  }
  return undefined;
}

/** Maps an HTTP response to the right error class. */
export function errorFromResponse(
  status: number,
  body: unknown,
  headers: Record<string, string>,
): ChannelsError {
  const parsed: ErrorBody = body && typeof body === 'object' ? (body as ErrorBody) : {};
  const code = typeof parsed.error === 'string' ? parsed.error : fallbackCode(status);
  const requestId = headers['x-request-id'];
  const message = typeof parsed.message === 'string' ? parsed.message : undefined;

  const base: ChannelsErrorOptions = {
    status,
    code,
    detail: parsed.detail,
    requestId,
    headers,
    body,
  };
  if (message !== undefined) base.message = message;

  if (status === 401 || status === 403) return new AuthenticationError(base);
  if (status === 404) return new NotFoundError(base);
  if (status === 409) return new IdempotencyError(base);
  if (status === 429) {
    const raw = headers['retry-after'];
    const retryAfter = raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
    return new RateLimitError({ ...base, retryAfter });
  }
  if (status === 422 && code === 'window_expired') {
    return new WindowExpiredError({ ...base, window: windowOf(parsed) });
  }
  if (status >= 500) return new ServerError(base);
  return new InvalidRequestError(base);
}

function fallbackCode(status: number): string {
  if (status === 400) return 'bad_request';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 422) return 'unprocessable';
  if (status === 429) return 'rate_limited';
  return status >= 500 ? 'internal_error' : 'error';
}
