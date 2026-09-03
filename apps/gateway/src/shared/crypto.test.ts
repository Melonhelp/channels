import { describe, expect, it } from 'vitest';

import {
  decrypt,
  encrypt,
  newApiKey,
  newWebhookSecret,
  sha256,
  signDelivery,
  signStandardWebhook,
  verifyDeliverySignature,
  verifyStandardWebhook,
  webhookSecretBytes,
} from './crypto';

describe('crypto', () => {
  it('encrypt/decrypt round-trip', () => {
    const blob = encrypt('hola');
    expect(blob).not.toContain('hola');
    expect(decrypt(blob)).toBe('hola');
  });

  it('firma y verifica una entrega', () => {
    const body = JSON.stringify({ a: 1 });
    const sig = signDelivery('secret', body);
    expect(verifyDeliverySignature('secret', body, sig)).toBe(true);
    expect(verifyDeliverySignature('other', body, sig)).toBe(false);
    expect(verifyDeliverySignature('secret', body + ' ', sig)).toBe(false);
  });

  it('rechaza firmas viejas', () => {
    const body = '{}';
    const sig = signDelivery('secret', body, Math.floor(Date.now() / 1000) - 3600);
    expect(verifyDeliverySignature('secret', body, sig)).toBe(false);
  });

  it('API key: hash estable', () => {
    const k = newApiKey();
    expect(k.plaintext.startsWith(`chk_${k.prefix}_`)).toBe(true);
    expect(sha256(k.plaintext)).toBe(k.hash);
  });
});

describe('standard webhooks', () => {
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const body = JSON.stringify({ id: 'dlv_1', type: 'ping', data: {} });

  function headersFor(id: string, ts: number, sig: string) {
    return { 'webhook-id': id, 'webhook-timestamp': String(ts), 'webhook-signature': sig };
  }

  it('el secreto se decodifica de base64 después de whsec_', () => {
    expect(webhookSecretBytes(secret)).toEqual(Buffer.from(secret.slice(6), 'base64'));
    expect(webhookSecretBytes('plano')).toEqual(Buffer.from('plano', 'utf8'));
  });

  it('firma con el formato v1,<base64> y verifica', () => {
    const ts = Math.floor(Date.now() / 1000);
    const sig = signStandardWebhook(secret, 'dlv_1', ts, body);
    expect(sig).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);
    expect(verifyStandardWebhook(secret, headersFor('dlv_1', ts, sig), body)).toBe(true);
  });

  it('rechaza otro secreto, otro body, otro id y firmas viejas', () => {
    const ts = Math.floor(Date.now() / 1000);
    const sig = signStandardWebhook(secret, 'dlv_1', ts, body);
    expect(verifyStandardWebhook(newWebhookSecret(), headersFor('dlv_1', ts, sig), body)).toBe(false);
    expect(verifyStandardWebhook(secret, headersFor('dlv_1', ts, sig), `${body} `)).toBe(false);
    expect(verifyStandardWebhook(secret, headersFor('dlv_2', ts, sig), body)).toBe(false);
    const old = Math.floor(Date.now() / 1000) - 3600;
    expect(verifyStandardWebhook(secret, headersFor('dlv_1', old, signStandardWebhook(secret, 'dlv_1', old, body)), body)).toBe(
      false,
    );
  });

  it('acepta varias firmas separadas por espacio (rotación)', () => {
    const ts = Math.floor(Date.now() / 1000);
    const good = signStandardWebhook(secret, 'dlv_1', ts, body);
    const other = signStandardWebhook(newWebhookSecret(), 'dlv_1', ts, body);
    expect(verifyStandardWebhook(secret, headersFor('dlv_1', ts, `${other} ${good}`), body)).toBe(true);
    expect(verifyStandardWebhook(secret, headersFor('dlv_1', ts, `${other} ${other}`), body)).toBe(false);
  });

  it('sin headers no valida', () => {
    expect(verifyStandardWebhook(secret, {}, body)).toBe(false);
  });
});
