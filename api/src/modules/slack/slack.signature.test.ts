import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { verifySlackSignature } from './client';

const SECRET = 'slack-signing-secret';

function sign(raw: string, ts: string, secret = SECRET): string {
  return `v0=${createHmac('sha256', secret).update(`v0:${ts}:${raw}`).digest('hex')}`;
}

describe('verifySlackSignature', () => {
  const raw = JSON.stringify({ type: 'event_callback', team_id: 'T1' });
  const now = () => String(Math.floor(Date.now() / 1000));

  it('acepta una firma válida y reciente', () => {
    const ts = now();
    expect(verifySlackSignature(Buffer.from(raw), ts, sign(raw, ts), SECRET)).toBe(true);
  });

  it('rechaza una firma de otro secreto', () => {
    const ts = now();
    expect(verifySlackSignature(Buffer.from(raw), ts, sign(raw, ts, 'otro'), SECRET)).toBe(false);
  });

  it('rechaza si el body cambió', () => {
    const ts = now();
    const sig = sign(raw, ts);
    expect(verifySlackSignature(Buffer.from(`${raw} `), ts, sig, SECRET)).toBe(false);
  });

  it('rechaza un timestamp viejo (> 5 min) aunque la firma sea correcta', () => {
    const ts = String(Math.floor(Date.now() / 1000) - 600);
    expect(verifySlackSignature(Buffer.from(raw), ts, sign(raw, ts), SECRET)).toBe(false);
  });

  it('rechaza un timestamp del futuro lejano', () => {
    const ts = String(Math.floor(Date.now() / 1000) + 900);
    expect(verifySlackSignature(Buffer.from(raw), ts, sign(raw, ts), SECRET)).toBe(false);
  });

  it('rechaza cuando faltan headers o el secreto', () => {
    const ts = now();
    expect(verifySlackSignature(Buffer.from(raw), undefined, sign(raw, ts), SECRET)).toBe(false);
    expect(verifySlackSignature(Buffer.from(raw), ts, undefined, SECRET)).toBe(false);
    expect(verifySlackSignature(Buffer.from(raw), ts, sign(raw, ts), '')).toBe(false);
    expect(verifySlackSignature(Buffer.from(raw), 'no-un-numero', sign(raw, ts), SECRET)).toBe(false);
  });
});
