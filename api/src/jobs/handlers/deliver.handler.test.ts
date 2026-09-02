import { afterEach, describe, expect, it, vi } from 'vitest';

import { verifyDeliverySignature } from '../../shared/crypto';

import { backoffMs, MAX_BACKOFF_MS, postDelivery } from './deliver.handler';

describe('backoffMs', () => {
  it('crece exponencialmente desde 5s', () => {
    expect(backoffMs(0)).toBe(5_000);
    expect(backoffMs(1)).toBe(10_000);
    expect(backoffMs(2)).toBe(20_000);
    expect(backoffMs(3)).toBe(40_000);
  });

  it('satura en 1 hora', () => {
    expect(backoffMs(10)).toBe(MAX_BACKOFF_MS);
    expect(backoffMs(50)).toBe(MAX_BACKOFF_MS);
    expect(backoffMs(1_000)).toBe(MAX_BACKOFF_MS);
  });

  it('nunca devuelve negativos', () => {
    expect(backoffMs(-3)).toBe(5_000);
  });
});

describe('postDelivery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('firma el body y manda los headers del contrato', async () => {
    const captured: { url?: string; init?: RequestInit } = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        captured.url = url;
        captured.init = init;
        return new Response('', { status: 200 });
      }),
    );

    const body = JSON.stringify({ id: 'dlv_1', type: 'message.received' });
    const result = await postDelivery({
      url: 'https://example.test/webhooks/channels',
      secret: 'whsec_test',
      eventType: 'message.received',
      deliveryId: 'dlv_1',
      body,
    });

    expect(result).toEqual({ ok: true, status: 200 });
    expect(captured.url).toBe('https://example.test/webhooks/channels');
    const headers = (captured.init?.headers ?? {}) as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['X-Channels-Event']).toBe('message.received');
    expect(headers['X-Channels-Delivery']).toBe('dlv_1');
    expect(headers['X-Channels-Signature']).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifyDeliverySignature('whsec_test', body, headers['X-Channels-Signature'])).toBe(true);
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
