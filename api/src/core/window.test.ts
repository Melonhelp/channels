import { describe, expect, it } from 'vitest';

import { WINDOW_24H_MS, windowState } from './window';

describe('windowState', () => {
  const now = new Date('2026-09-02T12:00:00.000Z');

  it('WhatsApp: abierta antes de 24h, cerrada después', () => {
    const recent = new Date(now.getTime() - WINDOW_24H_MS + 60_000);
    expect(windowState('WHATSAPP', recent, now).open).toBe(true);
    const old = new Date(now.getTime() - WINDOW_24H_MS - 1000);
    expect(windowState('WHATSAPP', old, now).open).toBe(false);
  });

  it('sin mensaje entrante nunca hubo ventana', () => {
    expect(windowState('INSTAGRAM', null, now)).toEqual({ open: false, expiresAt: null, lastInboundAt: null });
  });

  it('Slack y email no tienen ventana', () => {
    expect(windowState('SLACK', null, now).open).toBe(true);
    expect(windowState('EMAIL', new Date(0), now).open).toBe(true);
  });

  it('Instagram: HUMAN_AGENT extiende la ventana', () => {
    const old = new Date(now.getTime() - 2 * WINDOW_24H_MS);
    const until = new Date(now.getTime() + 60_000);
    expect(windowState('INSTAGRAM', old, now, until).open).toBe(true);
    expect(windowState('INSTAGRAM', old, now, until).expiresAt).toBe(until.toISOString());
  });
});
