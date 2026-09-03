import { describe, expect, it } from 'vitest';

import { standardWindowExpiry, WINDOW_24H_MS, windowState } from './window';

describe('windowState', () => {
  const now = new Date('2026-09-02T12:00:00.000Z');

  it('WhatsApp: abierta antes de 24h, cerrada después', () => {
    const recent = new Date(now.getTime() - WINDOW_24H_MS + 60_000);
    expect(windowState('WHATSAPP', recent, now).state).toBe('open');
    expect(windowState('WHATSAPP', recent, now).open).toBe(true);
    const old = new Date(now.getTime() - WINDOW_24H_MS - 1000);
    expect(windowState('WHATSAPP', old, now).state).toBe('closed');
    expect(windowState('WHATSAPP', old, now).open).toBe(false);
  });

  it('sin mensaje entrante nunca hubo ventana', () => {
    expect(windowState('INSTAGRAM', null, now)).toEqual({
      state: 'closed',
      open: false,
      expiresAt: null,
      humanAgentExpiresAt: null,
      lastInboundAt: null,
    });
  });

  it('Slack y email no tienen ventana', () => {
    expect(windowState('SLACK', null, now).state).toBe('open');
    expect(windowState('EMAIL', new Date(0), now).open).toBe(true);
  });

  it('Instagram: HUMAN_AGENT deja la ventana en human_agent', () => {
    const old = new Date(now.getTime() - 2 * WINDOW_24H_MS);
    const until = new Date(now.getTime() + 60_000);
    const w = windowState('INSTAGRAM', old, now, until);
    expect(w.state).toBe('human_agent');
    expect(w.open).toBe(true);
    expect(w.humanAgentExpiresAt).toBe(until.toISOString());
    // expiresAt siempre es el cierre de la ventana ESTÁNDAR.
    expect(w.expiresAt).toBe(new Date(old.getTime() + WINDOW_24H_MS).toISOString());
  });

  it('HUMAN_AGENT vencido = cerrada', () => {
    const old = new Date(now.getTime() - 2 * WINDOW_24H_MS);
    const until = new Date(now.getTime() - 60_000);
    expect(windowState('INSTAGRAM', old, now, until).state).toBe('closed');
  });

  it('dentro de las 24h el estado es open aunque haya human agent', () => {
    const recent = new Date(now.getTime() - 60_000);
    const until = new Date(now.getTime() + 7 * WINDOW_24H_MS);
    expect(windowState('INSTAGRAM', recent, now, until).state).toBe('open');
  });
});

describe('standardWindowExpiry', () => {
  it('devuelve el cierre de las 24h y null donde no aplica', () => {
    const last = new Date('2026-09-02T00:00:00.000Z');
    expect(standardWindowExpiry('WHATSAPP', last)?.toISOString()).toBe('2026-09-03T00:00:00.000Z');
    expect(standardWindowExpiry('SLACK', last)).toBeNull();
    expect(standardWindowExpiry('WHATSAPP', null)).toBeNull();
  });
});
