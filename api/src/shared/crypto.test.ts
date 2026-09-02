import { describe, expect, it } from 'vitest';

import { decrypt, encrypt, newApiKey, sha256, signDelivery, verifyDeliverySignature } from './crypto';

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
