import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildWebhookHeaders,
  decodeSecret,
  generateSecret,
  signPayload,
  verifySignature,
} from '../src/signing.js';

/**
 * Independent re-implementation of the Standard Webhooks verification algorithm,
 * written from the spec rather than from our own helpers:
 *
 *   signed_content = `${webhook-id}.${webhook-timestamp}.${body}`
 *   signature      = base64(hmac_sha256(base64_decode(secret_without_prefix), signed_content))
 *   header         = space separated list of `v1,<signature>`
 */
function verifyLikeAConsumer(params: {
  headers: Record<string, string>;
  body: string;
  secret: string;
  toleranceSeconds?: number;
  now?: number;
}): boolean {
  const id = params.headers['webhook-id'];
  const timestamp = params.headers['webhook-timestamp'];
  const header = params.headers['webhook-signature'];
  if (!id || !timestamp || !header) return false;

  const tolerance = params.toleranceSeconds ?? 300;
  const now = params.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > tolerance) return false;

  const key = Buffer.from(params.secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${params.body}`)
    .digest('base64');

  return header
    .split(' ')
    .map((part) => part.split(','))
    .some(([version, signature]) => version === 'v1' && signature === expected);
}

const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

describe('generateSecret', () => {
  it('produces a whsec_ prefixed secret with 32 bytes of entropy', () => {
    const secret = generateSecret();
    expect(secret.startsWith('whsec_')).toBe(true);
    expect(decodeSecret(secret)).toHaveLength(32);
    expect(generateSecret()).not.toBe(secret);
  });
});

describe('signPayload', () => {
  it('matches the Standard Webhooks reference vector', () => {
    // From the Standard Webhooks spec / Svix docs.
    const signature = signPayload({
      id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
      timestamp: 1614265330,
      body: '{"test": 2432232314}',
      secret: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
    });
    expect(signature).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });

  it('signs id.timestamp.body, not just the body', () => {
    const a = signPayload({ id: 'dlv_1', timestamp: 1, body: '{}', secret: SECRET });
    const b = signPayload({ id: 'dlv_2', timestamp: 1, body: '{}', secret: SECRET });
    const c = signPayload({ id: 'dlv_1', timestamp: 2, body: '{}', secret: SECRET });
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });
});

describe('buildWebhookHeaders', () => {
  const body = JSON.stringify({
    id: 'dlv_2f8s',
    type: 'message.received',
    timestamp: '2026-09-03T12:00:00.000Z',
    version: 'v1',
    data: { connection: { id: 'conn_1' } },
  });

  it('produces headers a production-style verifier accepts', () => {
    const headers = buildWebhookHeaders({
      id: 'dlv_2f8s',
      type: 'message.received',
      body,
      secret: SECRET,
      timestamp: 1788436800,
    });

    expect(headers['webhook-id']).toBe('dlv_2f8s');
    expect(headers['webhook-timestamp']).toBe('1788436800');
    expect(headers['webhook-version']).toBe('v1');
    expect(headers['X-Channels-Event']).toBe('message.received');
    expect(headers['webhook-signature'].startsWith('v1,')).toBe(true);

    expect(
      verifyLikeAConsumer({ headers, body, secret: SECRET, now: 1788436800 }),
    ).toBe(true);
  });

  it('is rejected when the body is tampered with', () => {
    const headers = buildWebhookHeaders({
      id: 'dlv_2f8s',
      type: 'message.received',
      body,
      secret: SECRET,
      timestamp: 1788436800,
    });
    expect(
      verifyLikeAConsumer({
        headers,
        body: body.replace('conn_1', 'conn_2'),
        secret: SECRET,
        now: 1788436800,
      }),
    ).toBe(false);
  });

  it('is rejected with the wrong secret', () => {
    const headers = buildWebhookHeaders({
      id: 'dlv_2f8s',
      type: 'message.received',
      body,
      secret: SECRET,
      timestamp: 1788436800,
    });
    expect(
      verifyLikeAConsumer({ headers, body, secret: generateSecret(), now: 1788436800 }),
    ).toBe(false);
  });

  it('is rejected outside the 5 minute tolerance', () => {
    const headers = buildWebhookHeaders({
      id: 'dlv_2f8s',
      type: 'message.received',
      body,
      secret: SECRET,
      timestamp: 1788436800,
    });
    expect(
      verifyLikeAConsumer({ headers, body, secret: SECRET, now: 1788436800 + 301 }),
    ).toBe(false);
  });

  it('also emits the v1 compatibility headers documented in CONTRACT.md', () => {
    const headers = buildWebhookHeaders({
      id: 'dlv_2f8s',
      type: 'message.received',
      body,
      secret: SECRET,
      timestamp: 1788436800,
    });
    expect(headers['X-Channels-Delivery']).toBe('dlv_2f8s');
    expect(headers['X-Channels-Signature']).toMatch(/^t=1788436800,v1=[0-9a-f]{64}$/);
  });
});

describe('verifySignature', () => {
  it('accepts our own header and rejects a forged one', () => {
    const body = '{"hello":"world"}';
    const header = signPayload({ id: 'dlv_9', timestamp: 100, body, secret: SECRET });
    expect(verifySignature({ header, id: 'dlv_9', timestamp: 100, body, secret: SECRET })).toBe(true);
    expect(verifySignature({ header: 'v1,nope', id: 'dlv_9', timestamp: 100, body, secret: SECRET })).toBe(false);
  });

  it('accepts a header carrying several rotated signatures', () => {
    const body = '{"hello":"world"}';
    const good = signPayload({ id: 'dlv_9', timestamp: 100, body, secret: SECRET });
    const header = `v1,AAAA ${good}`;
    expect(verifySignature({ header, id: 'dlv_9', timestamp: 100, body, secret: SECRET })).toBe(true);
  });
});
