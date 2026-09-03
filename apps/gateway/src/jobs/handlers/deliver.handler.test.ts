import { afterEach, describe, expect, it, vi } from 'vitest';

import { verifyDeliverySignature, verifyStandardWebhook } from '../../shared/crypto';

import { backoffMs, buildEnvelope, MAX_BACKOFF_MS, postDelivery } from './deliver.handler';

describe('backoffMs', () => {
  it('crece exponencialmente desde 5s', () => {
    expect(backoffMs(0)).toBe(5_000);
    expect(backoffMs(1)).toBe(10_000);
    expect(backoffMs(2)).toBe(20_000);
    expect(backoffMs(3)).toBe(40_000);
  });

  it('satura en 6 horas', () => {
    expect(MAX_BACKOFF_MS).toBe(6 * 60 * 60 * 1000);
    expect(backoffMs(13)).toBe(MAX_BACKOFF_MS);
    expect(backoffMs(50)).toBe(MAX_BACKOFF_MS);
    expect(backoffMs(1_000)).toBe(MAX_BACKOFF_MS);
  });

  it('nunca devuelve negativos', () => {
    expect(backoffMs(-3)).toBe(5_000);
  });

  it('14 intentos cubren más de medio día de reintentos', () => {
    let total = 0;
    for (let n = 1; n < 14; n += 1) total += backoffMs(n);
    expect(total).toBeGreaterThan(12 * 60 * 60 * 1000);
    expect(total).toBeLessThan(24 * 60 * 60 * 1000);
  });
});

describe('buildEnvelope', () => {
  it('mueve tenant→customer y saca id/type/occurredAt del data', () => {
    const env = buildEnvelope({
      id: 'dlv_1',
      eventType: 'message.received',
      payload: {
        id: 'dlv_1',
        type: 'message.received',
        occurredAt: '2026-09-03T12:00:00.000Z',
        tenant: { id: 'ten_1', ref: 'acme', name: 'Acme' },
        connection: { id: 'conn_1' },
        message: { id: 'msg_1', text: 'hola' },
      },
    });
    expect(env).toEqual({
      id: 'dlv_1',
      type: 'message.received',
      timestamp: '2026-09-03T12:00:00.000Z',
      version: 'v1',
      data: {
        customer: { id: 'ten_1', ref: 'acme', name: 'Acme' },
        connection: { id: 'conn_1' },
        message: { id: 'msg_1', text: 'hola' },
      },
    });
    expect(env.data).not.toHaveProperty('tenant');
  });

  it('sin tenant no inventa customer y usa createdAt como timestamp', () => {
    const createdAt = new Date('2026-01-01T00:00:00.000Z');
    const env = buildEnvelope({ id: 'dlv_2', eventType: 'ping', payload: {}, createdAt });
    expect(env.data).toEqual({});
    expect(env.timestamp).toBe(createdAt.toISOString());
  });
});

describe('postDelivery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('firma el body y manda los headers del contrato (standard + legacy)', async () => {
    const captured: { url?: string; init?: RequestInit } = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        captured.url = url;
        captured.init = init;
        return new Response('', { status: 200 });
      }),
    );

    const secret = 'whsec_dGVzdC1zZWNyZXQtMTIzNDU2Nzg5';
    const body = JSON.stringify({ id: 'dlv_1', type: 'message.received', version: 'v1', data: {} });
    const result = await postDelivery({
      url: 'https://example.test/webhooks/channels',
      secret,
      eventType: 'message.received',
      deliveryId: 'dlv_1',
      body,
    });

    expect(result).toEqual({ ok: true, status: 200 });
    expect(captured.url).toBe('https://example.test/webhooks/channels');
    const headers = (captured.init?.headers ?? {}) as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['X-Channels-Event']).toBe('message.received');
    expect(headers['webhook-id']).toBe('dlv_1');
    expect(headers['webhook-version']).toBe('v1');
    expect(headers['webhook-timestamp']).toMatch(/^\d+$/);
    expect(headers['webhook-signature']).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);
    expect(verifyStandardWebhook(secret, headers, body)).toBe(true);
    expect(verifyStandardWebhook('whsec_b3Ryby1zZWNyZXRv', headers, body)).toBe(false);

    // Compat: headers del contrato anterior siguen presentes y válidos.
    expect(headers['X-Channels-Delivery']).toBe('dlv_1');
    expect(headers['X-Channels-Signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifyDeliverySignature(secret, body, headers['X-Channels-Signature'])).toBe(true);
    expect(verifyDeliverySignature('otro-secreto', body, headers['X-Channels-Signature'])).toBe(false);
    expect(captured.init?.body).toBe(body);
  });

  it('devuelve el status y el detalle cuando el suscriptor rechaza', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 410 })));
    const result = await postDelivery({
      url: 'https://example.test/hook',
      secret: 's',
      eventType: 'message.received',
      deliveryId: 'dlv_2',
      body: '{}',
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(410);
    expect(result.error).toBe('nope');
  });

  it('traduce los errores de red a ok:false sin lanzar', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );
    const result = await postDelivery({
      url: 'https://example.test/hook',
      secret: 's',
      eventType: 'message.received',
      deliveryId: 'dlv_3',
      body: '{}',
    });
    expect(result).toEqual({ ok: false, status: null, error: 'ECONNREFUSED' });
  });
});
