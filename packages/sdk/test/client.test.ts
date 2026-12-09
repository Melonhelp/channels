import { describe, expect, it, vi } from 'vitest';

import {
  AuthenticationError,
  Channels,
  IdempotencyError,
  NotFoundError,
  RateLimitError,
  WindowExpiredError,
  type FetchLike,
} from '../src/index';

// ── a tiny scripted fetch ────────────────────────────────────────────────────

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Throw instead of answering, to simulate a socket failure. */
  throws?: Error;
}

function mockFetch(replies: Reply[]): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  let index = 0;

  const fetchImpl: FetchLike = async (url, init) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init.headers ?? {}) as Record<string, string>)) {
      headers[key.toLowerCase()] = value;
    }
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    });

    const reply = replies[Math.min(index, replies.length - 1)] ?? {};
    index += 1;
    if (reply.throws) throw reply.throws;

    const status = reply.status ?? 200;
    const isJson = reply.body !== undefined && !(reply.body instanceof Uint8Array);
    const payload =
      reply.body instanceof Uint8Array ? reply.body : isJson ? JSON.stringify(reply.body) : '';
    return new Response(payload, {
      status,
      headers: {
        ...(isJson ? { 'content-type': 'application/json' } : {}),
        ...reply.headers,
      },
    });
  };

  return { fetch: fetchImpl, calls };
}

function newClient(replies: Reply[], options: Partial<ConstructorParameters<typeof Channels>[0]> = {}) {
  const { fetch, calls } = mockFetch(replies);
  const client = new Channels({
    apiKey: 'chk_ab12_secret',
    baseUrl: 'https://api.test.local',
    fetch,
    maxRetries: 0,
    ...options,
  });
  return { client, calls };
}

// ── requests ─────────────────────────────────────────────────────────────────

describe('request plumbing', () => {
  it('sends the bearer token and hits the right URL', async () => {
    const { client, calls } = newClient([
      { body: { project: { id: 'sub_1', name: 'Acme App' }, webhookUrl: null, usage: {} } },
    ]);
    const me = await client.me();

    expect(me.project.id).toBe('sub_1');
    expect(calls[0]?.url).toBe('https://api.test.local/v1/me');
    expect(calls[0]?.headers.authorization).toBe('Bearer chk_ab12_secret');
  });

  it('rejects construction without an API key', () => {
    expect(() => new Channels({ apiKey: '', baseUrl: 'https://x', fetch: mockFetch([]).fetch })).toThrow(
      /Missing API key/,
    );
  });

  it('encodes query parameters and drops undefined ones', async () => {
    const { client, calls } = newClient([{ body: { connections: [], nextCursor: null } }]);
    await client.connections.list({ customer: 'ws 42', channel: 'instagram' });

    expect(calls[0]?.url).toBe('https://api.test.local/v1/connections?customer=ws+42&channel=instagram');
  });

  it('percent-encodes path segments', async () => {
    const { client, calls } = newClient([{ body: { contact: { id: 'ct_1' } } }]);
    await client.contacts.get('conn_1', 'ada@acme.com');

    expect(calls[0]?.url).toBe('https://api.test.local/v1/connections/conn_1/contacts/ada%40acme.com');
  });
});

// ── errors ───────────────────────────────────────────────────────────────────

describe('error mapping', () => {
  const cases: [number, unknown, unknown][] = [
    [401, { error: 'unauthorized' }, AuthenticationError],
    [404, { error: 'connection_not_found' }, NotFoundError],
    [409, { error: 'idempotency_key_reused' }, IdempotencyError],
  ];

  for (const [status, body, ctor] of cases) {
    it(`maps ${status} to ${(ctor as { name: string }).name}`, async () => {
      const { client } = newClient([{ status, body }]);
      await expect(client.me()).rejects.toBeInstanceOf(ctor as never);
    });
  }

  it('exposes retryAfter on 429', async () => {
    const { client } = newClient([{ status: 429, body: { error: 'rate_limited' }, headers: { 'retry-after': '12' } }]);
    const err = await client.me().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).retryAfter).toBe(12);
  });

  it('exposes the window on 422 window_expired (top-level or nested)', async () => {
    const window = { state: 'closed', open: false, expiresAt: '2026-09-02T10:00:00.000Z', lastInboundAt: null };

    const flat = newClient([{ status: 422, body: { error: 'window_expired', window } }]);
    const a = await flat.client.messages.send({ connectionId: 'conn_1', to: 'p', text: 'x' }).catch((e: unknown) => e);
    expect(a).toBeInstanceOf(WindowExpiredError);
    expect((a as WindowExpiredError).window?.expiresAt).toBe(window.expiresAt);

    const nested = newClient([{ status: 422, body: { error: 'window_expired', detail: { window } } }]);
    const b = await nested.client.messages
      .send({ connectionId: 'conn_1', to: 'p', text: 'x' })
      .catch((e: unknown) => e);
    expect((b as WindowExpiredError).window?.state).toBe('closed');
  });

  it('keeps the request id', async () => {
    const { client } = newClient([
      { status: 500, body: { error: 'internal_error' }, headers: { 'x-request-id': 'req_9' } },
    ]);
    const err = await client.me().catch((e: unknown) => e);
    expect((err as { requestId?: string }).requestId).toBe('req_9');
  });
});

// ── retries & idempotency ────────────────────────────────────────────────────

describe('retries and idempotency', () => {
  it('retries GET on 500 and succeeds', async () => {
    const { client, calls } = newClient(
      [{ status: 500, body: { error: 'internal_error' } }, { body: { project: { id: 'sub_1' } } }],
      { maxRetries: 2 },
    );
    const me = await client.me();
    expect(me.project.id).toBe('sub_1');
    expect(calls).toHaveLength(2);
  });

  it('retries a network failure', async () => {
    const { client, calls } = newClient([{ throws: new Error('ECONNRESET') }, { body: { project: { id: 'sub_1' } } }], {
      maxRetries: 1,
    });
    await client.me();
    expect(calls).toHaveLength(2);
  });

  it('gives up after maxRetries and throws ServerError', async () => {
    const { client, calls } = newClient([{ status: 503, body: { error: 'unavailable' } }], { maxRetries: 2 });
    await expect(client.me()).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(3);
  });

  it('auto-generates an Idempotency-Key for messages.send when retries are on', async () => {
    const { client, calls } = newClient([{ status: 202, body: { id: 'out_1', status: 'QUEUED' } }], { maxRetries: 2 });
    await client.messages.send({ connectionId: 'conn_1', to: 'peer', text: 'hola' });

    expect(calls[0]?.headers['idempotency-key']).toMatch(/.+/);
    expect(calls[0]?.body).toEqual({ connectionId: 'conn_1', to: 'peer', text: 'hola' });
  });

  it('honours an explicit Idempotency-Key and reuses it across retries', async () => {
    const { client, calls } = newClient(
      [{ status: 500, body: { error: 'internal_error' } }, { status: 202, body: { id: 'out_1', status: 'QUEUED' } }],
      { maxRetries: 2 },
    );
    await client.messages.send({ connectionId: 'conn_1', to: 'peer', text: 'hola' }, { idempotencyKey: 'key-42' });

    expect(calls).toHaveLength(2);
    expect(calls.map((c) => c.headers['idempotency-key'])).toEqual(['key-42', 'key-42']);
  });

  it('sends no Idempotency-Key when retries are disabled', async () => {
    const { client, calls } = newClient([{ status: 202, body: { id: 'out_1', status: 'QUEUED' } }], { maxRetries: 0 });
    await client.messages.send({ connectionId: 'conn_1', to: 'peer', text: 'hola' });
    expect(calls[0]?.headers['idempotency-key']).toBeUndefined();
  });

  it('never retries a POST without an idempotency key', async () => {
    const { client, calls } = newClient([{ status: 500, body: { error: 'internal_error' } }], { maxRetries: 3 });
    await expect(client.webhook.test()).rejects.toMatchObject({ status: 500 });
    expect(calls).toHaveLength(1);
  });
});

// ── pagination ───────────────────────────────────────────────────────────────

describe('pagination', () => {
  it('awaits a single page', async () => {
    const { client } = newClient([{ body: { connections: [{ id: 'conn_1' }], nextCursor: null } }]);
    const page = await client.connections.list();
    expect(page.data).toHaveLength(1);
    expect(page.hasNextPage()).toBe(false);
  });

  it('iterates every page through nextCursor', async () => {
    const { client, calls } = newClient([
      { body: { connections: [{ id: 'conn_1' }, { id: 'conn_2' }], nextCursor: 'conn_2' } },
      { body: { connections: [{ id: 'conn_3' }], nextCursor: null } },
    ]);

    const ids: string[] = [];
    for await (const connection of client.connections.list({ limit: 2 })) ids.push(connection.id);

    expect(ids).toEqual(['conn_1', 'conn_2', 'conn_3']);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url).toContain('cursor=conn_2');
  });

  it('all() drains the pages', async () => {
    const { client } = newClient([
      { body: { events: [{ id: 'dlv_1' }], nextCursor: 'dlv_1' } },
      { body: { events: [{ id: 'dlv_2' }], nextCursor: null } },
    ]);
    const events = await client.events.list({ type: 'message.received' }).all();
    expect(events.map((e) => e.id)).toEqual(['dlv_1', 'dlv_2']);
  });
});

// ── resources ────────────────────────────────────────────────────────────────

describe('resources', () => {
  it('setupLinks.create posts the contract body', async () => {
    const { client, calls } = newClient([
      {
        status: 201,
        body: { id: 'setup_1', url: 'https://connect/x', status: 'active', setupStatus: 'pending' },
      },
    ]);
    const link = await client.setupLinks.create({
      channel: 'instagram',
      customer: { ref: 'ws_42', name: 'Acme' },
      returnUrl: 'https://app.acme.com/done',
    });

    expect(link.id).toBe('setup_1');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.body).toEqual({
      channel: 'instagram',
      customer: { ref: 'ws_42', name: 'Acme' },
      returnUrl: 'https://app.acme.com/done',
    });
  });

  it('events.replay serializes Date inputs', async () => {
    const { client, calls } = newClient([{ body: { count: 7 } }]);
    const since = new Date('2026-09-01T00:00:00.000Z');
    const result = await client.events.replay({ since, connectionId: 'conn_1' });

    expect(result.count).toBe(7);
    expect(calls[0]?.body).toEqual({ since: '2026-09-01T00:00:00.000Z', connectionId: 'conn_1' });
  });

  it('media.download returns bytes plus content type and filename', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const { client } = newClient([
      {
        body: bytes,
        headers: { 'content-type': 'image/png', 'content-disposition': 'inline; filename="photo.png"' },
      },
    ]);
    const media = await client.media.download('med_1');

    expect(Array.from(media.bytes)).toEqual([1, 2, 3, 4]);
    expect(media.contentType).toBe('image/png');
    expect(media.filename).toBe('photo.png');
    expect(media.size).toBe(4);
  });

  it('media.download surfaces API errors', async () => {
    const { client } = newClient([{ status: 404, body: { error: 'media_not_found' } }]);
    await expect(client.media.download('med_x')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('instagram comment helpers hit the documented paths', async () => {
    const { client, calls } = newClient([{ body: { id: 'c_1' } }]);
    await client.instagram.accounts.comments.reply('conn_1', '17900', 'gracias!');
    expect(calls[0]?.url).toBe('https://api.test.local/v1/instagram/accounts/conn_1/comments/17900/reply');
    expect(calls[0]?.body).toEqual({ message: 'gracias!' });
  });

  it('whatsapp.templates.examples unwraps `data`', async () => {
    const { client } = newClient([{ body: { data: [{ key: 'order_update' }] } }]);
    const examples = await client.whatsapp.templates.examples();
    expect(examples[0]?.key).toBe('order_update');
  });

  it('routes.delete uses DELETE', async () => {
    const { client, calls } = newClient([{ body: { ok: true } }]);
    await client.routes.delete('conn_1');
    expect(calls[0]?.method).toBe('DELETE');
    expect(calls[0]?.url).toBe('https://api.test.local/v1/routes/conn_1');
  });
});

// ── webhooks re-export ───────────────────────────────────────────────────────

describe('channels.webhooks', () => {
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

  it('signs and verifies with the client secret', () => {
    const { client } = newClient([], { webhookSecret: secret });
    const body = JSON.stringify({ id: 'dlv_1', type: 'ping', timestamp: 'now', version: 'v1', data: {} });
    const signed = client.webhooks.sign({ id: 'dlv_1', body });
    const event = client.webhooks.verify({ headers: signed.headers, body });
    expect(event.type).toBe('ping');
  });

  it('explains itself when no secret is configured', () => {
    const { client } = newClient([]);
    expect(() => client.webhooks.verify({ headers: {}, body: '{}' })).toThrow(/Missing webhook secret/);
  });
});

describe('timeouts', () => {
  it('surfaces a TimeoutError', async () => {
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const client = new Channels({
      apiKey: 'chk_x_y',
      baseUrl: 'https://api.test.local',
      fetch: fetchImpl,
      timeoutMs: 10,
      maxRetries: 0,
    });

    const err = await client.me().catch((e: unknown) => e);
    expect((err as { code?: string }).code).toBe('timeout');
  });
});

describe('exports', () => {
  it('re-exports the event type list', async () => {
    const mod = await import('../src/index');
    expect(mod.WEBHOOK_EVENT_TYPES).toContain('message.received');
    expect(typeof mod.verifyWebhook).toBe('function');
    expect(vi.isMockFunction(mod.verifyWebhook)).toBe(false);
  });
});
