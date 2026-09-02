import { createHmac, randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { verifySvixSignature } from './client';

const KEY = randomBytes(24);
const SECRET = `whsec_${KEY.toString('base64')}`;

function sign(id: string, ts: string, raw: string, key = KEY): string {
  return `v1,${createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64')}`;
}

describe('verifySvixSignature', () => {
  const raw = JSON.stringify({ type: 'email.received', data: { email_id: 'em_1' } });
  const body = Buffer.from(raw);
  const id = 'msg_2b1c';
  const now = () => String(Math.floor(Date.now() / 1000));

  it('acepta una firma válida', () => {
    const ts = now();
    expect(verifySvixSignature(body, { id, ts, sig: sign(id, ts, raw) }, SECRET)).toBe(true);
  });

  it('acepta el secreto sin el prefijo whsec_', () => {
    const ts = now();
    expect(verifySvixSignature(body, { id, ts, sig: sign(id, ts, raw) }, KEY.toString('base64'))).toBe(true);
  });

  it('acepta cuando hay varias firmas y una matchea', () => {
    const ts = now();
    const sig = `v1,${randomBytes(32).toString('base64')} ${sign(id, ts, raw)}`;
    expect(verifySvixSignature(body, { id, ts, sig }, SECRET)).toBe(true);
  });

  it('rechaza una firma de otra key', () => {
    const ts = now();
    expect(verifySvixSignature(body, { id, ts, sig: sign(id, ts, raw, randomBytes(24)) }, SECRET)).toBe(false);
  });

  it('rechaza si cambió el body o el id', () => {
    const ts = now();
    const sig = sign(id, ts, raw);
    expect(verifySvixSignature(Buffer.from(`${raw} `), { id, ts, sig }, SECRET)).toBe(false);
    expect(verifySvixSignature(body, { id: 'msg_otro', ts, sig }, SECRET)).toBe(false);
  });

  it('rechaza un timestamp fuera de ±5 min', () => {
    const old = String(Math.floor(Date.now() / 1000) - 600);
    expect(verifySvixSignature(body, { id, ts: old, sig: sign(id, old, raw) }, SECRET)).toBe(false);
  });

  it('rechaza cuando faltan headers', () => {
    const ts = now();
    expect(verifySvixSignature(body, { id: undefined, ts, sig: sign(id, ts, raw) }, SECRET)).toBe(false);
    expect(verifySvixSignature(body, { id, ts, sig: undefined }, SECRET)).toBe(false);
    expect(verifySvixSignature(body, { id, ts, sig: sign(id, ts, raw) }, '')).toBe(false);
  });
});
