import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SECRET_PREFIX = 'whsec_';

/**
 * Generates a Standard Webhooks symmetric secret: `whsec_` + base64 of 32 random bytes.
 * The spec asks for 24-64 bytes of entropy.
 */
export function generateSecret(byteLength = 32): string {
  return `${SECRET_PREFIX}${randomBytes(byteLength).toString('base64')}`;
}

/** Decodes `whsec_<base64>` into the raw key bytes that are actually used for HMAC. */
export function decodeSecret(secret: string): Buffer {
  const body = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  return Buffer.from(body, 'base64');
}

export interface SignInput {
  id: string;
  /** Unix seconds. */
  timestamp: number;
  /** The exact bytes that will be sent as the request body. */
  body: string;
  secret: string;
}

/** `msg_id.timestamp.payload`, per the Standard Webhooks spec. */
export function signedContent(input: Omit<SignInput, 'secret'>): string {
  return `${input.id}.${input.timestamp}.${input.body}`;
}

/** Returns the `webhook-signature` header value: `v1,<base64 hmac-sha256>`. */
export function signPayload(input: SignInput): string {
  const mac = createHmac('sha256', decodeSecret(input.secret))
    .update(signedContent(input))
    .digest('base64');
  return `v1,${mac}`;
}

export interface WebhookHeaders extends Record<string, string> {
  'webhook-id': string;
  'webhook-timestamp': string;
  'webhook-signature': string;
  'webhook-version': string;
  'X-Channels-Event': string;
  'Content-Type': string;
}

/**
 * Builds the exact header set the production gateway sends, so a local handler can be
 * verified with the same code path it will use in production.
 */
export function buildWebhookHeaders(params: {
  id: string;
  type: string;
  body: string;
  secret: string;
  timestamp?: number;
}): WebhookHeaders {
  const timestamp = params.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = signPayload({
    id: params.id,
    timestamp,
    body: params.body,
    secret: params.secret,
  });
  return {
    'Content-Type': 'application/json',
    'webhook-id': params.id,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': signature,
    'webhook-version': 'v1',
    'X-Channels-Event': params.type,
    // v1 compatibility headers (retired in v2) — see docs/CONTRACT.md.
    'X-Channels-Delivery': params.id,
    'X-Channels-Signature': `t=${timestamp},v1=${legacyHexSignature({
      id: params.id,
      timestamp,
      body: params.body,
      secret: params.secret,
    })}`,
  } as WebhookHeaders;
}

function legacyHexSignature(input: SignInput): string {
  return createHmac('sha256', decodeSecret(input.secret))
    .update(`${input.timestamp}.${input.body}`)
    .digest('hex');
}

/** Constant-time comparison of two signature header values (any scheme, space separated). */
export function verifySignature(params: {
  header: string;
  id: string;
  timestamp: number;
  body: string;
  secret: string;
}): boolean {
  const expected = signPayload({
    id: params.id,
    timestamp: params.timestamp,
    body: params.body,
    secret: params.secret,
  }).slice('v1,'.length);
  const expectedBuffer = Buffer.from(expected, 'utf8');
  for (const candidate of params.header.split(' ')) {
    const [scheme, value] = candidate.split(',');
    if (scheme !== 'v1' || !value) continue;
    const actual = Buffer.from(value, 'utf8');
    if (actual.length !== expectedBuffer.length) continue;
    if (timingSafeEqual(actual, expectedBuffer)) return true;
  }
  return false;
}
