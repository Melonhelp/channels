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
  const last = lastInboundAt?.toISOString() ?? null;
  const humanAgentExpiresAt = humanAgentUntil?.toISOString() ?? null;

  const ms = windowMsFor(channel);
  // Slack / email no tienen ventana: siempre se puede escribir.
  if (ms === null) return { state: 'open', open: true, expiresAt: null, humanAgentExpiresAt: null, lastInboundAt: last };
  if (!lastInboundAt) {
    return { state: 'closed', open: false, expiresAt: null, humanAgentExpiresAt, lastInboundAt: null };
  }

  const expires = new Date(lastInboundAt.getTime() + ms);
  if (now < expires) {
    return { state: 'open', open: true, expiresAt: expires.toISOString(), humanAgentExpiresAt, lastInboundAt: last };
  }
  // Ventana estándar cerrada: Instagram todavía admite HUMAN_AGENT (7 días).
  if (humanAgentUntil && now < humanAgentUntil) {
    return {
      state: 'human_agent',
      open: true,
      expiresAt: expires.toISOString(),
      humanAgentExpiresAt,
      lastInboundAt: last,
    };
  }
  return { state: 'closed', open: false, expiresAt: expires.toISOString(), humanAgentExpiresAt, lastInboundAt: last };
}

/** Cuándo cierra la ventana ESTÁNDAR (sin HUMAN_AGENT). null si el canal no tiene. */
export function standardWindowExpiry(channel: ChannelKind, lastInboundAt: Date | null | undefined): Date | null {
  const ms = windowMsFor(channel);
  if (ms === null || !lastInboundAt) return null;
  return new Date(lastInboundAt.getTime() + ms);
}
