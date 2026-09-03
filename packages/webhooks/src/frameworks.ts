/**
 * Framework glue. Still zero dependencies: every framework object is typed
 * structurally, so nothing here pulls Express, Next or a runtime into your build.
 */
import { WebhookVerificationError } from './errors';
import type { ChannelsWebhookEvent } from './events';
import { verifyWebhookAsync, type VerifyWebhookOptions } from './verify';

export interface HandlerOptions {
  /** Replay window in seconds. Default 300. */
  toleranceSeconds?: number;
}

// ── Express ──────────────────────────────────────────────────────────────────

/** The slice of `express.Request` this middleware touches. */
export interface ExpressRequestLike {
  headers: Record<string, string | string[] | undefined>;
  /** Set by `express.json({ verify })` or `express.raw()`. */
  rawBody?: unknown;
  body?: unknown;
  /** Populated by the middleware on success. */
  channelsEvent?: ChannelsWebhookEvent;
  on?(event: string, listener: (...args: never[]) => void): unknown;
  setEncoding?(encoding: string): unknown;
  readable?: boolean;
}

export interface ExpressResponseLike {
  status(code: number): ExpressResponseLike;
  json(body: unknown): unknown;
}

export type ExpressNext = (err?: unknown) => void;

export interface ExpressOptions extends HandlerOptions {
  /**
   * `false` (default) answers 400/401 directly. `true` forwards the
   * `WebhookVerificationError` to your own error handler instead.
   */
  passErrorToNext?: boolean;
}

function collectRawBody(req: ExpressRequestLike): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    if (typeof req.on !== 'function') {
      reject(
        new WebhookVerificationError(
          'invalid_body',
          'no raw body available: mount express.raw({ type: "application/json" }) on the webhook route, ' +
            'or keep the buffer with express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } })',
        ),
      );
      return;
    }
    const chunks: Uint8Array[] = [];
    const on = req.on.bind(req) as (event: string, listener: (arg: never) => void) => unknown;
    on('data', ((chunk: Uint8Array | string) => {
      chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
    }) as never);
    on('end', (() => {
      let length = 0;
      for (const chunk of chunks) length += chunk.length;
      const out = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      resolve(out);
    }) as never);
    on('error', ((err: unknown) => reject(err)) as never);
  });
}

/** Raw bytes of an Express request: `rawBody` if present, otherwise the stream. */
async function expressRawBody(req: ExpressRequestLike): Promise<Uint8Array | string> {
  const raw = req.rawBody ?? (req.body instanceof Uint8Array ? req.body : undefined);
  if (typeof raw === 'string') return raw;
  if (raw instanceof Uint8Array) return raw;
  if (req.readable !== false) return collectRawBody(req);
  throw new WebhookVerificationError(
    'invalid_body',
    'the body was already parsed and no raw copy was kept: use express.raw({ type: "application/json" }) ' +
      'on this route, or express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } })',
  );
}

/**
 * Express middleware factory. On success it sets `req.channelsEvent`; on failure
 * it answers `401`/`400` with `{ error: "<code>" }`.
 *
 * ```js
 * app.post('/webhooks/channels',
 *   express.raw({ type: 'application/json' }),
 *   channels.express(process.env.CHANNELS_WEBHOOK_SECRET),
 *   (req, res) => { handle(req.channelsEvent); res.sendStatus(200); });
 * ```
 */
export function expressMiddleware(secret: string, options: ExpressOptions = {}) {
  return function channelsWebhookMiddleware(
    req: ExpressRequestLike,
    res: ExpressResponseLike,
    next: ExpressNext,
  ): void {
    void (async () => {
      try {
        const body = await expressRawBody(req);
        const verifyOptions: VerifyWebhookOptions = { secret, headers: req.headers, body };
        if (options.toleranceSeconds !== undefined) verifyOptions.toleranceSeconds = options.toleranceSeconds;
        req.channelsEvent = await verifyWebhookAsync(verifyOptions);
        next();
      } catch (err) {
        if (options.passErrorToNext || !(err instanceof WebhookVerificationError)) {
          next(err);
          return;
        }
        res.status(err.status).json({ error: err.code, detail: err.message });
      }
    })();
  };
}

// ── Web standard (Next.js route handlers, Hono, Workers, Deno, Bun) ──────────

/** The slice of the Fetch `Request` these helpers touch. */
export interface WebRequestLike {
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/**
 * Verifier for Web `Request` objects — Next.js App Router route handlers, Hono,
 * Cloudflare Workers, Deno, Bun.
 *
 * ```ts
 * const verify = nextRouteHandler(process.env.CHANNELS_WEBHOOK_SECRET!);
 * export async function POST(req: Request) {
 *   const event = await verify(req);
 *   return Response.json({ received: true });
 * }
 * ```
 */
export function nextRouteHandler(secret: string, options: HandlerOptions = {}) {
  return async function verifyRequest(request: WebRequestLike): Promise<ChannelsWebhookEvent> {
    const body = await request.text();
    const verifyOptions: VerifyWebhookOptions = { secret, headers: request.headers, body };
    if (options.toleranceSeconds !== undefined) verifyOptions.toleranceSeconds = options.toleranceSeconds;
    return verifyWebhookAsync(verifyOptions);
  };
}

export interface FetchHandlerResponseLike {
  status: number;
}

export type FetchHandlerCallback<TResponse extends FetchHandlerResponseLike> = (
  event: ChannelsWebhookEvent,
  request: WebRequestLike,
) => TResponse | void | Promise<TResponse | void>;

/**
 * Wraps a handler into a complete `fetch`-style endpoint: verifies, calls you,
 * and answers `2xx` / `401` / `400` on its own.
 *
 * ```ts
 * export const POST = fetchHandler(secret, async (event) => { await save(event); });
 * ```
 */
export function fetchHandler<TResponse extends FetchHandlerResponseLike = Response>(
  secret: string,
  handler: FetchHandlerCallback<TResponse>,
  options: HandlerOptions = {},
): (request: WebRequestLike) => Promise<TResponse | Response> {
  const verify = nextRouteHandler(secret, options);

  return async function handleWebhookRequest(request: WebRequestLike): Promise<TResponse | Response> {
    let event: ChannelsWebhookEvent;
    try {
      event = await verify(request);
    } catch (err) {
      if (err instanceof WebhookVerificationError) {
        return jsonResponse({ error: err.code, detail: err.message }, err.status);
      }
      throw err;
    }
    const result = await handler(event, request);
    return result ?? jsonResponse({ received: true }, 200);
  };
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
