import { createHmac, randomBytes } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  WebhookVerificationError,
  constructEvent,
  expressMiddleware,
  fetchHandler,
  isWebhookVerificationError,
  nextRouteHandler,
  signWebhook,
  signWebhookAsync,
  verifyWebhook,
  verifyWebhookAsync,
  webhookSecretBytes,
  type ChannelsWebhookEvent,
} from '../src/index';

function newSecret(): string {
  return `whsec_${randomBytes(24).toString('base64')}`;
}

const secret = newSecret();

const pingEvent = {
  id: 'dlv_abc123',
  type: 'ping',
  timestamp: '2026-09-03T12:00:00.000Z',
  version: 'v1',
  data: {},
};

const messageEvent: ChannelsWebhookEvent = {
  id: 'dlv_msg1',
  type: 'message.received',
  timestamp: '2026-09-03T12:00:00.000Z',
  version: 'v1',
  data: {
    connection: {
      id: 'conn_1',
      channel: 'instagram',
      provider: 'INSTAGRAM',
      externalId: '17841400000000000',
      displayName: 'acme',
      status: 'ACTIVE',
    },
    customer: { id: 'ten_1', ref: 'ws_42', name: 'Acme' },
    contact: { id: 'ct_1', peerId: '99887766', name: 'Ada', handle: 'ada' },
    message: {
      id: 'msg_1',
      direction: 'inbound',
      origin: 'customer',
      kind: 'text',
      providerMessageId: 'mid.xyz',
      from: { id: '99887766', name: 'Ada' },
      to: { id: '17841400000000000' },
      text: 'hola',
      media: [],
      thread: null,
      timestamp: '2026-09-03T12:00:00.000Z',
    },
    window: { state: 'open', open: true, expiresAt: null, lastInboundAt: null },
  },
};

function bodyOf(event: unknown): string {
  return JSON.stringify(event);
}

/**
 * `signWebhook` emits both schemes. Drop the legacy pair when a test needs to
 * observe the Standard Webhooks path in isolation.
 */
function standardOnly(headers: Record<string, string>): Record<string, string> {
  const out = { ...headers };
  delete out['x-channels-signature'];
  delete out['x-channels-delivery'];
  return out;
}

describe('secret decoding', () => {
  it('base64-decodes whsec_ secrets and passes anything else through as utf-8', () => {
    const s = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
    expect(Buffer.from(webhookSecretBytes(s))).toEqual(Buffer.from(s.slice(6), 'base64'));
    expect(Buffer.from(webhookSecretBytes('plain'))).toEqual(Buffer.from('plain', 'utf8'));
  });

  it('accepts base64url secrets (what the gateway generates)', () => {
    const raw = randomBytes(24);
    const s = `whsec_${raw.toString('base64url')}`;
    expect(Buffer.from(webhookSecretBytes(s))).toEqual(raw);
  });
});

describe('verifyWebhook — Standard Webhooks', () => {
  it('signs and verifies a round trip', () => {
    const body = bodyOf(pingEvent);
    const signed = signWebhook({ secret, id: pingEvent.id, body });
    const event = verifyWebhook({ secret, headers: signed.headers, body });
    expect(event.type).toBe('ping');
    expect(event.id).toBe('dlv_abc123');
  });

  it('matches the reference signature (id.timestamp.body over the decoded secret)', () => {
    const body = bodyOf(pingEvent);
    const timestamp = 1_725_300_000;
    const signed = signWebhook({ secret, id: pingEvent.id, timestamp, body });
    const expected = createHmac('sha256', Buffer.from(webhookSecretBytes(secret)))
      .update(`${pingEvent.id}.${timestamp}.${body}`)
      .digest('base64');
    expect(signed.signature).toBe(`v1,${expected}`);
  });

  it('narrows the discriminated union', () => {
    const body = bodyOf(messageEvent);
    const signed = signWebhook({ secret, id: messageEvent.id, body });
    const event = verifyWebhook({ secret, headers: signed.headers, body });
    if (event.type !== 'message.received') throw new Error('wrong type');
    expect(event.data.message.text).toBe('hola');
    expect(event.data.customer.ref).toBe('ws_42');
  });

  it('finds headers case-insensitively and through Headers/Map', () => {
    const body = bodyOf(pingEvent);
    const signed = signWebhook({ secret, id: pingEvent.id, body });

    const upper = Object.fromEntries(Object.entries(signed.headers).map(([k, v]) => [k.toUpperCase(), v]));
    expect(verifyWebhook({ secret, headers: upper, body }).id).toBe(pingEvent.id);

    const headers = new Headers(signed.headers);
    expect(verifyWebhook({ secret, headers, body }).id).toBe(pingEvent.id);

    const map = new Map(Object.entries(signed.headers));
    expect(verifyWebhook({ secret, headers: map, body }).id).toBe(pingEvent.id);

    // Node's IncomingHttpHeaders shape: values may be arrays.
    const nodeStyle = Object.fromEntries(Object.entries(signed.headers).map(([k, v]) => [k, [v]]));
    expect(verifyWebhook({ secret, headers: nodeStyle, body }).id).toBe(pingEvent.id);
  });

  it('accepts a Uint8Array body', () => {
    const body = Buffer.from(bodyOf(pingEvent), 'utf8');
    const signed = signWebhook({ secret, id: pingEvent.id, body });
    expect(verifyWebhook({ secret, headers: signed.headers, body }).id).toBe(pingEvent.id);
  });

  it('accepts several space-separated signatures (rotation)', () => {
    const body = bodyOf(pingEvent);
    const good = signWebhook({ secret, id: pingEvent.id, body });
    const other = signWebhook({ secret: newSecret(), id: pingEvent.id, timestamp: good.timestamp, body });

    const headers = { ...standardOnly(good.headers), 'webhook-signature': `${other.signature} ${good.signature}` };
    expect(verifyWebhook({ secret, headers, body }).id).toBe(pingEvent.id);

    const onlyOthers = {
      ...standardOnly(good.headers),
      'webhook-signature': `${other.signature} ${other.signature}`,
    };
    expect(() => verifyWebhook({ secret, headers: onlyOthers, body })).toThrowError(
      expect.objectContaining({ code: 'invalid_signature' }),
    );
  });

  it('ignores unknown signature versions', () => {
    const body = bodyOf(pingEvent);
    const signed = signWebhook({ secret, id: pingEvent.id, body });
    const headers = { ...signed.headers, 'webhook-signature': `v2,ZmFrZQ== ${signed.signature}` };
    expect(verifyWebhook({ secret, headers, body }).id).toBe(pingEvent.id);
  });

  it('rejects a tampered body', () => {
    const body = bodyOf(pingEvent);
    const signed = signWebhook({ secret, id: pingEvent.id, body });
    expect(() => verifyWebhook({ secret, headers: signed.headers, body: `${body} ` })).toThrowError(
      expect.objectContaining({ code: 'invalid_signature' }),
    );
  });

  it('rejects a tampered id and the wrong secret', () => {
    const body = bodyOf(pingEvent);
    const signed = signWebhook({ secret, id: pingEvent.id, body });
    expect(() =>
      verifyWebhook({ secret, headers: { ...standardOnly(signed.headers), 'webhook-id': 'dlv_other' }, body }),
    ).toThrowError(expect.objectContaining({ code: 'invalid_signature' }));
    expect(() => verifyWebhook({ secret: newSecret(), headers: signed.headers, body })).toThrowError(
      expect.objectContaining({ code: 'invalid_signature' }),
    );
  });

  it('rejects a stale timestamp and accepts it again when tolerance is disabled', () => {
    const body = bodyOf(pingEvent);
    const stale = Math.floor(Date.now() / 1000) - 3600;
    const signed = signWebhook({ secret, id: pingEvent.id, timestamp: stale, body });

    const err = (() => {
      try {
        verifyWebhook({ secret, headers: signed.headers, body });
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(isWebhookVerificationError(err)).toBe(true);
    expect((err as WebhookVerificationError).code).toBe('timestamp_out_of_range');
    expect((err as WebhookVerificationError).status).toBe(401);

    expect(verifyWebhook({ secret, headers: signed.headers, body, toleranceSeconds: 0 }).id).toBe(pingEvent.id);
    expect(verifyWebhook({ secret, headers: signed.headers, body, now: stale * 1000 }).id).toBe(pingEvent.id);
  });

  it('rejects a future timestamp beyond tolerance', () => {
    const body = bodyOf(pingEvent);
    const future = Math.floor(Date.now() / 1000) + 3600;
    const signed = signWebhook({ secret, id: pingEvent.id, timestamp: future, body });
    expect(() => verifyWebhook({ secret, headers: signed.headers, body })).toThrowError(
      expect.objectContaining({ code: 'timestamp_out_of_range' }),
    );
  });

  it('reports missing and malformed headers', () => {
    const body = bodyOf(pingEvent);
    const signed = signWebhook({ secret, id: pingEvent.id, body });

    expect(() => verifyWebhook({ secret, headers: {}, body })).toThrowError(
      expect.objectContaining({ code: 'missing_headers' }),
    );

    const noId = { ...signed.headers };
    delete noId['webhook-id'];
    delete noId['x-channels-signature'];
    expect(() => verifyWebhook({ secret, headers: noId, body })).toThrowError(
      expect.objectContaining({ code: 'missing_headers' }),
    );

    const badTs: Record<string, string> = { ...standardOnly(signed.headers), 'webhook-timestamp': 'not-a-number' };
    expect(() => verifyWebhook({ secret, headers: badTs, body })).toThrowError(
      expect.objectContaining({ code: 'invalid_timestamp' }),
    );
  });

  it('rejects a body that is not a Channels envelope', () => {
    for (const body of ['not json', '[]', '{"nope":1}']) {
      const signed = signWebhook({ secret, id: 'dlv_x', body });
      expect(() => verifyWebhook({ secret, headers: signed.headers, body })).toThrowError(
        expect.objectContaining({ code: 'invalid_body' }),
      );
    }
  });

  it('constructEvent is an alias of verifyWebhook', () => {
    const body = bodyOf(pingEvent);
    const signed = signWebhook({ secret, id: pingEvent.id, body });
    expect(constructEvent({ secret, headers: signed.headers, body }).id).toBe(pingEvent.id);
  });
});

describe('verifyWebhook — legacy X-Channels-Signature', () => {
  function legacyHeaders(rawSecret: string, body: string, timestamp = Math.floor(Date.now() / 1000)) {
    const hex = createHmac('sha256', rawSecret).update(`${timestamp}.${body}`).digest('hex');
    return {
      'x-channels-delivery': pingEvent.id,
      'x-channels-event': 'ping',
      'X-Channels-Signature': `t=${timestamp},v1=${hex}`,
    };
  }

  it('verifies the documented legacy header (secret used verbatim as the key)', () => {
    const body = bodyOf(pingEvent);
    expect(verifyWebhook({ secret, headers: legacyHeaders(secret, body), body }).id).toBe(pingEvent.id);
  });

  it('rejects a tampered legacy body and a stale legacy timestamp', () => {
    const body = bodyOf(pingEvent);
    expect(() => verifyWebhook({ secret, headers: legacyHeaders(secret, body), body: `${body} ` })).toThrowError(
      expect.objectContaining({ code: 'invalid_signature' }),
    );
    const stale = Math.floor(Date.now() / 1000) - 3600;
    expect(() => verifyWebhook({ secret, headers: legacyHeaders(secret, body, stale), body })).toThrowError(
      expect.objectContaining({ code: 'timestamp_out_of_range' }),
    );
  });

  it('accepts uppercase hex', () => {
    const body = bodyOf(pingEvent);
    const headers = legacyHeaders(secret, body);
    headers['X-Channels-Signature'] = headers['X-Channels-Signature'].toUpperCase().replace('T=', 't=').replace('V1=', 'v1=');
    expect(verifyWebhook({ secret, headers, body }).id).toBe(pingEvent.id);
  });

  it('falls back to legacy when only the standard signature is wrong', () => {
    const body = bodyOf(pingEvent);
    const timestamp = Math.floor(Date.now() / 1000);
    const bogus = signWebhook({ secret: newSecret(), id: pingEvent.id, timestamp, body });
    const headers = { ...standardOnly(bogus.headers), ...legacyHeaders(secret, body, timestamp) };
    expect(verifyWebhook({ secret, headers, body }).id).toBe(pingEvent.id);
  });

  it('reports a malformed legacy header', () => {
    const body = bodyOf(pingEvent);
    expect(() => verifyWebhook({ secret, headers: { 'x-channels-signature': 'garbage' }, body })).toThrowError(
      expect.objectContaining({ code: 'missing_headers' }),
    );
  });
});

describe('async API', () => {
  it('verifies what signWebhookAsync produced', async () => {
    const body = bodyOf(messageEvent);
    const signed = await signWebhookAsync({ secret, id: messageEvent.id, body });
    const event = await verifyWebhookAsync({ secret, headers: signed.headers, body });
    expect(event.type).toBe('message.received');
  });

  it('produces the same bytes as the sync signer', async () => {
    const body = bodyOf(pingEvent);
    const timestamp = 1_725_300_000;
    const a = signWebhook({ secret, id: 'dlv_1', timestamp, body });
    const b = await signWebhookAsync({ secret, id: 'dlv_1', timestamp, body });
    expect(b.signature).toBe(a.signature);
    expect(b.legacySignature).toBe(a.legacySignature);
  });
});

describe('framework helpers', () => {
  it('express middleware verifies a buffered raw body', async () => {
    const body = bodyOf(pingEvent);
    const signed = signWebhook({ secret, id: pingEvent.id, body });
    const middleware = expressMiddleware(secret);

    const req = { headers: signed.headers, rawBody: Buffer.from(body) } as never as Parameters<
      typeof middleware
    >[0];
    const json = vi.fn();
    const res = { status: vi.fn(() => ({ json })), json } as never as Parameters<typeof middleware>[1];
    const next = vi.fn();

    middleware(req, res, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledTimes(1));
    expect(next).toHaveBeenCalledWith();
    expect(req.channelsEvent?.type).toBe('ping');
  });

  it('express middleware answers 401 on a bad signature', async () => {
    const body = bodyOf(pingEvent);
    const signed = signWebhook({ secret: newSecret(), id: pingEvent.id, body });
    const middleware = expressMiddleware(secret);

    const req = { headers: signed.headers, rawBody: body } as never as Parameters<typeof middleware>[0];
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    const res = { status, json } as never as Parameters<typeof middleware>[1];
    const next = vi.fn();

    middleware(req, res, next);
    await vi.waitFor(() => expect(status).toHaveBeenCalledWith(401));
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ error: 'invalid_signature' }));
    expect(next).not.toHaveBeenCalled();
  });

  it('nextRouteHandler verifies a Web Request', async () => {
    const body = bodyOf(messageEvent);
    const signed = signWebhook({ secret, id: messageEvent.id, body });
    const request = new Request('https://example.com/webhooks/channels', {
      method: 'POST',
      headers: signed.headers,
      body,
    });
    const event = await nextRouteHandler(secret)(request);
    expect(event.type).toBe('message.received');
  });

  it('fetchHandler answers 200 on success and 401 on a bad signature', async () => {
    const body = bodyOf(pingEvent);
    const seen: string[] = [];
    const handler = fetchHandler(secret, (event) => {
      seen.push(event.type);
    });

    const ok = signWebhook({ secret, id: pingEvent.id, body });
    const good = await handler(
      new Request('https://example.com/w', { method: 'POST', headers: ok.headers, body }),
    );
    expect(good.status).toBe(200);
    expect(seen).toEqual(['ping']);

    const bad = signWebhook({ secret: newSecret(), id: pingEvent.id, body });
    const rejected = await handler(
      new Request('https://example.com/w', { method: 'POST', headers: bad.headers, body }),
    );
    expect(rejected.status).toBe(401);
    expect(seen).toEqual(['ping']);
  });
});
