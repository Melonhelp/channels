/**
 * Signature verification for Melonhelp Channels webhooks.
 *
 * Two schemes are accepted, both HMAC-SHA256 over the **raw** request body:
 *
 * 1. Standard Webhooks (preferred, `docs/CONTRACT.md`)
 *      webhook-id:        dlv_…
 *      webhook-timestamp: 1725300000            (unix seconds)
 *      webhook-signature: v1,<base64>  [v1,<base64> …]
 *    signed content = `{id}.{timestamp}.{body}`, key = the bytes of the secret
 *    after `whsec_` (base64-decoded).
 *
 * 2. Legacy (`docs/INTEGRATION.md`, sent in parallel through all of v1)
 *      X-Channels-Signature: t=<unix seconds>,v1=<hex>
 *    signed content = `{t}.{body}`, key = the secret **string** verbatim.
 *
 * Never re-serialize the body before verifying: `JSON.stringify(JSON.parse(x))`
 * is not byte-identical to `x`, and the HMAC will not match.
 */
import {
  fromBase64,
  fromHex,
  hmacSha256,
  hmacSha256Async,
  timingSafeEqualBytes,
  toBase64,
  toHex,
  utf8,
  webhookSecretBytes,
  type Bytes,
} from './crypto';
import { WebhookVerificationError } from './errors';
import type { ChannelsWebhookEvent } from './events';
import { getHeader, type HeadersLike } from './headers';

export const DEFAULT_TOLERANCE_SECONDS = 300;

export const HEADER_ID = 'webhook-id';
export const HEADER_TIMESTAMP = 'webhook-timestamp';
export const HEADER_SIGNATURE = 'webhook-signature';
export const HEADER_VERSION = 'webhook-version';
export const HEADER_EVENT = 'x-channels-event';
export const HEADER_LEGACY_ID = 'x-channels-delivery';
export const HEADER_LEGACY_SIGNATURE = 'x-channels-signature';

export type WebhookBody = string | Uint8Array | ArrayBuffer | ArrayBufferView;

export interface VerifyWebhookOptions {
  /** `whsec_…` from the console (or the raw string, for the legacy scheme). */
  secret: string;
  /** Request headers — plain object, `Headers`, Node `IncomingHttpHeaders`, or a `Map`. */
  headers: HeadersLike;
  /** The raw body, exactly as received. */
  body: WebhookBody;
  /** Replay window in seconds. Default 300. `0` disables the check (tests only). */
  toleranceSeconds?: number;
  /** Clock override, for tests. */
  now?: Date | number;
}

// ── body helpers ─────────────────────────────────────────────────────────────

const decoder = new TextDecoder();

function bodyBytes(body: WebhookBody): Bytes {
  if (typeof body === 'string') return utf8(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  throw new WebhookVerificationError('invalid_body', 'body must be a string, Uint8Array or ArrayBuffer');
}

function parseEvent(bytes: Bytes): ChannelsWebhookEvent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    throw new WebhookVerificationError('invalid_body', 'webhook body is not valid JSON');
  }
  const event = parsed as Partial<ChannelsWebhookEvent> | null;
  if (!event || typeof event !== 'object' || typeof event.id !== 'string' || typeof event.type !== 'string') {
    throw new WebhookVerificationError('invalid_body', 'webhook body is not a Channels event envelope');
  }
  return parsed as ChannelsWebhookEvent;
}

function nowSeconds(now: Date | number | undefined): number {
  if (now instanceof Date) return Math.floor(now.getTime() / 1000);
  if (typeof now === 'number') return now > 1e11 ? Math.floor(now / 1000) : Math.floor(now);
  return Math.floor(Date.now() / 1000);
}

function assertTimestamp(raw: string | undefined, toleranceSeconds: number, now: Date | number | undefined): number {
  const timestamp = Number(raw);
  if (!raw || !Number.isFinite(timestamp) || !Number.isInteger(timestamp)) {
    throw new WebhookVerificationError('invalid_timestamp', `invalid webhook timestamp: ${String(raw)}`);
  }
  if (toleranceSeconds > 0 && Math.abs(nowSeconds(now) - timestamp) > toleranceSeconds) {
    throw new WebhookVerificationError(
      'timestamp_out_of_range',
      `webhook timestamp ${timestamp} is outside the ${toleranceSeconds}s tolerance`,
    );
  }
  return timestamp;
}

/** `{id}.{timestamp}.{body}` as bytes (body is appended raw, never re-encoded). */
function standardPayload(id: string, timestamp: number | string, body: Bytes): Bytes {
  const prefix = utf8(`${id}.${timestamp}.`);
  const out = new Uint8Array(prefix.length + body.length);
  out.set(prefix, 0);
  out.set(body, prefix.length);
  return out;
}

/** `{t}.{body}` as bytes (legacy scheme). */
function legacyPayload(timestamp: number | string, body: Bytes): Bytes {
  const prefix = utf8(`${timestamp}.`);
  const out = new Uint8Array(prefix.length + body.length);
  out.set(prefix, 0);
  out.set(body, prefix.length);
  return out;
}

/** `v1,<b64> v1,<b64>` → the base64 parts of every `v1` entry. */
function v1Signatures(header: string): string[] {
  const out: string[] = [];
  for (const part of header.split(/\s+/)) {
    if (!part) continue;
    const comma = part.indexOf(',');
    if (comma < 0) {
      // Bare signature with no version prefix — tolerate it.
      out.push(part);
      continue;
    }
    if (part.slice(0, comma) === 'v1') out.push(part.slice(comma + 1));
  }
  return out;
}

function matchesAny(candidates: string[], expected: Bytes): boolean {
  let ok = false;
  for (const candidate of candidates) {
    const bytes = fromBase64(candidate);
    if (!bytes) continue;
    // No early exit: keep the work constant across candidates.
    if (timingSafeEqualBytes(bytes, expected)) ok = true;
  }
  return ok;
}

function parseLegacyHeader(header: string): { t?: string; v1?: string } {
  const out: { t?: string; v1?: string } = {};
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't') out.t = value;
    else if (key === 'v1') out.v1 = value;
  }
  return out;
}

// ── plan: figure out what to sign before doing any crypto ────────────────────

type Plan =
  | { scheme: 'standard'; payload: Bytes; key: Bytes; candidates: string[]; encoding: 'base64' }
  | { scheme: 'legacy'; payload: Bytes; key: Bytes; candidates: string[]; encoding: 'hex' };

function buildPlans(options: VerifyWebhookOptions, body: Bytes): Plan[] {
  const { secret, headers } = options;
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;

  const stdSignature = getHeader(headers, HEADER_SIGNATURE);
  const legacySignature = getHeader(headers, HEADER_LEGACY_SIGNATURE);

  if (!stdSignature && !legacySignature) {
    throw new WebhookVerificationError(
      'missing_headers',
      `missing signature headers (expected "${HEADER_SIGNATURE}" or "${HEADER_LEGACY_SIGNATURE}")`,
    );
  }

  const plans: Plan[] = [];

  if (stdSignature) {
    const id = getHeader(headers, HEADER_ID);
    const rawTimestamp = getHeader(headers, HEADER_TIMESTAMP);
    if (!id) {
      throw new WebhookVerificationError('missing_headers', `missing "${HEADER_ID}" header`);
    }
    const timestamp = assertTimestamp(rawTimestamp, tolerance, options.now);
    plans.push({
      scheme: 'standard',
      payload: standardPayload(id, timestamp, body),
      key: webhookSecretBytes(secret),
      candidates: v1Signatures(stdSignature),
      encoding: 'base64',
    });
  }

  if (legacySignature) {
    const parsed = parseLegacyHeader(legacySignature);
    if (parsed.v1) {
      const timestamp = assertTimestamp(parsed.t, tolerance, options.now);
      plans.push({
        scheme: 'legacy',
        payload: legacyPayload(timestamp, body),
        // Legacy signs with the secret string verbatim, `whsec_` prefix included.
        key: utf8(secret),
        candidates: [parsed.v1],
        encoding: 'hex',
      });
    } else if (plans.length === 0) {
      throw new WebhookVerificationError(
        'missing_headers',
        `malformed "${HEADER_LEGACY_SIGNATURE}" header (expected "t=…,v1=…")`,
      );
    }
  }

  return plans;
}

function planMatches(plan: Plan, digest: Bytes): boolean {
  if (plan.encoding === 'hex') {
    const expected = toHex(digest);
    let ok = false;
    for (const candidate of plan.candidates) {
      const bytes = fromHex(candidate.toLowerCase());
      if (bytes && timingSafeEqualBytes(bytes, digest)) ok = true;
      // Keep the string comparison too: tolerates uppercase hex.
      else if (candidate.length === expected.length && candidate.toLowerCase() === expected) ok = true;
    }
    return ok;
  }
  return matchesAny(plan.candidates, digest);
}

// ── public API ───────────────────────────────────────────────────────────────

/**
 * Verifies a webhook and returns the parsed event.
 *
 * @throws {WebhookVerificationError} with `code` in `missing_headers` |
 * `invalid_timestamp` | `timestamp_out_of_range` | `invalid_signature` |
 * `invalid_body`.
 *
 * ```ts
 * const event = verifyWebhook({ secret, headers: req.headers, body: rawBody });
 * if (event.type === 'message.received') console.log(event.data.message.text);
 * ```
 */
export function verifyWebhook(options: VerifyWebhookOptions): ChannelsWebhookEvent {
  const body = bodyBytes(options.body);
  const plans = buildPlans(options, body);

  for (const plan of plans) {
    if (planMatches(plan, hmacSha256(plan.key, plan.payload))) return parseEvent(body);
  }
  throw new WebhookVerificationError('invalid_signature', 'no webhook signature matched the secret');
}

/**
 * Async twin of {@link verifyWebhook}, for runtimes where only the Web Crypto
 * `subtle` API is available (Cloudflare Workers, Deno Deploy, browsers).
 */
export async function verifyWebhookAsync(options: VerifyWebhookOptions): Promise<ChannelsWebhookEvent> {
  const body = bodyBytes(options.body);
  const plans = buildPlans(options, body);

  for (const plan of plans) {
    if (planMatches(plan, await hmacSha256Async(plan.key, plan.payload))) return parseEvent(body);
  }
  throw new WebhookVerificationError('invalid_signature', 'no webhook signature matched the secret');
}

/** Stripe-flavoured alias of {@link verifyWebhook}. */
export const constructEvent = verifyWebhook;

/** Stripe-flavoured alias of {@link verifyWebhookAsync}. */
export const constructEventAsync = verifyWebhookAsync;

export interface SignWebhookOptions {
  secret: string;
  /** Delivery id (`dlv_…`). Becomes `webhook-id`. */
  id: string;
  /** Unix **seconds** (or a `Date`). Defaults to now. */
  timestamp?: number | Date;
  /** The exact body that will be sent. */
  body: WebhookBody;
}

export interface SignedWebhook {
  id: string;
  timestamp: number;
  /** Standard Webhooks value: `v1,<base64>`. */
  signature: string;
  /** Legacy value: `t=<unix>,v1=<hex>`. */
  legacySignature: string;
  /** Everything the gateway sends, ready to spread into a fetch/supertest call. */
  headers: Record<string, string>;
}

/**
 * Signs a body the way the gateway does — both schemes at once. Meant for tests,
 * fixtures and local fakes; production senders live in the gateway.
 */
export function signWebhook(options: SignWebhookOptions): SignedWebhook {
  const body = bodyBytes(options.body);
  const timestamp =
    options.timestamp instanceof Date
      ? Math.floor(options.timestamp.getTime() / 1000)
      : (options.timestamp ?? Math.floor(Date.now() / 1000));

  const signature = `v1,${toBase64(hmacSha256(webhookSecretBytes(options.secret), standardPayload(options.id, timestamp, body)))}`;
  const legacySignature = `t=${timestamp},v1=${toHex(hmacSha256(utf8(options.secret), legacyPayload(timestamp, body)))}`;

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    [HEADER_ID]: options.id,
    [HEADER_TIMESTAMP]: String(timestamp),
    [HEADER_SIGNATURE]: signature,
    [HEADER_VERSION]: 'v1',
    [HEADER_LEGACY_ID]: options.id,
    [HEADER_LEGACY_SIGNATURE]: legacySignature,
  };

  try {
    const type = (JSON.parse(decoder.decode(body)) as { type?: unknown }).type;
    if (typeof type === 'string') headers[HEADER_EVENT] = type;
  } catch {
    /* body need not be JSON when signing a fixture */
  }

  return { id: options.id, timestamp, signature, legacySignature, headers };
}

/** Async twin of {@link signWebhook}. */
export async function signWebhookAsync(options: SignWebhookOptions): Promise<SignedWebhook> {
  const body = bodyBytes(options.body);
  const timestamp =
    options.timestamp instanceof Date
      ? Math.floor(options.timestamp.getTime() / 1000)
      : (options.timestamp ?? Math.floor(Date.now() / 1000));

  const std = await hmacSha256Async(webhookSecretBytes(options.secret), standardPayload(options.id, timestamp, body));
  const legacy = await hmacSha256Async(utf8(options.secret), legacyPayload(timestamp, body));
  const signature = `v1,${toBase64(std)}`;
  const legacySignature = `t=${timestamp},v1=${toHex(legacy)}`;

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    [HEADER_ID]: options.id,
    [HEADER_TIMESTAMP]: String(timestamp),
    [HEADER_SIGNATURE]: signature,
    [HEADER_VERSION]: 'v1',
    [HEADER_LEGACY_ID]: options.id,
    [HEADER_LEGACY_SIGNATURE]: legacySignature,
  };

  try {
    const type = (JSON.parse(decoder.decode(body)) as { type?: unknown }).type;
    if (typeof type === 'string') headers[HEADER_EVENT] = type;
  } catch {
    /* body need not be JSON when signing a fixture */
  }

  return { id: options.id, timestamp, signature, legacySignature, headers };
}
