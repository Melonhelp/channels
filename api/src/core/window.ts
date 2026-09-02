import type { ChannelKind } from '@prisma/client';

import type { WindowState } from './types';

export const WINDOW_24H_MS = 24 * 60 * 60 * 1000;
/** Instagram HUMAN_AGENT: 7 días, solo para humanos reales (no bots). */
export const IG_HUMAN_AGENT_MS = 7 * 24 * 60 * 60 * 1000;

/** Canales con ventana de servicio de Meta. Slack/email no tienen ventana. */
export function windowMsFor(channel: ChannelKind): number | null {
  return channel === 'WHATSAPP' || channel === 'INSTAGRAM' ? WINDOW_24H_MS : null;
}

/**
 * Estado de la ventana de 24h para un contacto. Pura: se testea sin DB.
 * `humanAgentUntil` (IG) extiende la ventana si está vigente.
 */
export function windowState(
  channel: ChannelKind,
  lastInboundAt: Date | null | undefined,
  now: Date = new Date(),
  humanAgentUntil?: Date | null,
): WindowState {
  const ms = windowMsFor(channel);
  if (ms === null) return { open: true, expiresAt: null, lastInboundAt: lastInboundAt?.toISOString() ?? null };
  if (!lastInboundAt) return { open: false, expiresAt: null, lastInboundAt: null };
  let expires = new Date(lastInboundAt.getTime() + ms);
  if (humanAgentUntil && humanAgentUntil > expires) expires = humanAgentUntil;
  return { open: now < expires, expiresAt: expires.toISOString(), lastInboundAt: lastInboundAt.toISOString() };
}
