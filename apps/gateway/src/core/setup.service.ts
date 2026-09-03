/**
 * Onboarding hospedado (setup links). Un suscriptor pide un link para que SU
 * cliente conecte un canal; el cliente lo abre en el navegador, completa el
 * flujo del provider y vuelve al `returnUrl` con `?channels=connected|failed`.
 *
 * El token de la sesión es su id (setup_…) y vive 30 días. Dos estados
 * separados (diseño Kapso):
 *
 *   status      — ciclo de vida del LINK: active | used | expired | revoked
 *   setupStatus — progreso de la CONEXIÓN: pending | processing | completed | failed
 *
 * Un solo link ACTIVO por (tenant, canal): crear otro revoca el anterior. Un
 * intento fallido NO quema el link (status sigue active, setupStatus=failed):
 * el cliente puede reintentar hasta que venza.
 */
import type { ChannelKind, Prisma, ProviderKey, SetupSession, Subscriber, Tenant } from '@prisma/client';
import type { Response } from 'express';

import { loadEnv } from '../config/env';
import { AppError } from '../shared/errors';
import { newId } from '../shared/ids';
import { logger } from '../shared/logger';
import { prisma } from '../shared/prisma';

import { emitConnectionEvent } from './inbound.service';
import { channelSlug } from './types';

/** 30 días (contrato v1). Antes eran 60 min. */
export const SETUP_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type SetupLinkStatus = 'active' | 'used' | 'expired' | 'revoked';
export type SetupProgress = 'pending' | 'processing' | 'completed' | 'failed';

export type SetupSessionWithRels = SetupSession & { tenant: Tenant; subscriber: Subscriber };

/** Marca de las páginas hospedadas (claves estilo Kapso `theme_config`). */
export interface SetupTheme {
  primaryColor?: string;
  primaryForegroundColor?: string;
  backgroundColor?: string;
  textColor?: string;
  mutedTextColor?: string;
  cardColor?: string;
  mutedColor?: string;
  borderColor?: string;
  secondaryColor?: string;
  secondaryForegroundColor?: string;
  destructiveColor?: string;
  destructiveForegroundColor?: string;
  brandName?: string;
  logoUrl?: string;
}

export type SetupLanguage = 'es' | 'en' | 'pt';

export function normalizeLanguage(value: unknown): SetupLanguage | null {
  const s = typeof value === 'string' ? value.slice(0, 2).toLowerCase() : '';
  return s === 'es' || s === 'en' || s === 'pt' ? s : null;
}

export interface CreateSetupInput {
  subscriberId: string;
  tenantId: string;
  channel: ChannelKind;
  provider?: ProviderKey;
  returnUrl?: string | null;
  failureUrl?: string | null;
  state?: Record<string, unknown>;
  theme?: SetupTheme | null;
  language?: string | null;
  /** Reconexión acotada: obliga a re-autorizar EXACTAMENTE esta conexión. */
  reconnectConnectionId?: string | null;
  /** Override del TTL (ms). Default SETUP_TTL_MS. */
  ttlMs?: number;
}

export interface CreatedSetupLink {
  id: string;
  url: string;
  expiresAt: Date;
  status: SetupLinkStatus;
  setupStatus: SetupProgress;
}

export function setupUrl(channel: ChannelKind, id: string): string {
  return `${loadEnv().PUBLIC_URL}/connect/${channelSlug(channel)}/${id}`;
}

/**
 * Crea el link y revoca cualquier otro ACTIVO del mismo (tenant, canal): en la
 * UI del cliente solo puede haber un link vigente por canal.
 */
export async function createSetupSession(input: CreateSetupInput): Promise<CreatedSetupLink> {
  const revoked = await prisma.setupSession.updateMany({
    where: { tenantId: input.tenantId, channel: input.channel, status: 'active' },
    data: { status: 'revoked', revokedAt: new Date() },
  });
  if (revoked.count > 0) {
    logger.info({ tenantId: input.tenantId, channel: input.channel, revoked: revoked.count }, 'setup: links previos revocados');
  }

  const id = newId('setup', 24);
  const expiresAt = new Date(Date.now() + (input.ttlMs ?? SETUP_TTL_MS));
  const language = normalizeLanguage(input.language);
  await prisma.setupSession.create({
    data: {
      id,
      subscriberId: input.subscriberId,
      tenantId: input.tenantId,
      channel: input.channel,
      provider: input.provider ?? null,
      returnUrl: input.returnUrl ?? null,
      failureUrl: input.failureUrl ?? null,
      reconnectConnectionId: input.reconnectConnectionId ?? null,
      ...(input.theme ? { theme: input.theme as unknown as Prisma.InputJsonValue } : {}),
      ...(language ? { language } : {}),
      ...(input.state ? { state: input.state as Prisma.InputJsonValue } : {}),
      status: 'active',
      setupStatus: 'pending',
      expiresAt,
    },
  });
  return { id, url: setupUrl(input.channel, id), expiresAt, status: 'active', setupStatus: 'pending' };
}

/** Sesión utilizable (activa y no vencida) o null. */
export async function loadSetupSession(id: string, channel?: ChannelKind): Promise<SetupSessionWithRels | null> {
  const s = await prisma.setupSession.findUnique({ where: { id }, include: { tenant: true, subscriber: true } });
  if (!s) return null;
  if (channel && s.channel !== channel) return null;
  if (s.status !== 'active') return null;
  if (s.expiresAt < new Date()) {
    // Se marca vencida al primer intento de uso (el cron también barre).
    await prisma.setupSession.update({ where: { id }, data: { status: 'expired' } }).catch(() => undefined);
    return null;
  }
  return s;
}

/** Sesión cruda (sin filtrar por estado) — para /status y la consola. */
export async function findSetupSession(id: string): Promise<SetupSessionWithRels | null> {
  return prisma.setupSession.findUnique({ where: { id }, include: { tenant: true, subscriber: true } });
}

/** Estado efectivo: `active` vencido cuenta como `expired`. */
export function effectiveStatus(s: Pick<SetupSession, 'status' | 'expiresAt'>, now = new Date()): SetupLinkStatus {
  if (s.status === 'active' && s.expiresAt < now) return 'expired';
  return s.status as SetupLinkStatus;
}

export async function updateSetupState(id: string, state: Record<string, unknown>): Promise<void> {
  const s = await prisma.setupSession.findUnique({ where: { id }, select: { state: true } });
  await prisma.setupSession.update({
    where: { id },
    data: { state: { ...((s?.state as Record<string, unknown> | null) ?? {}), ...state } as Prisma.InputJsonValue },
  });
}

/** El cliente arrancó el flujo del provider (OAuth, embedded signup…). */
export async function markSetupProcessing(id: string): Promise<void> {
  await prisma.setupSession
    .updateMany({ where: { id, status: 'active' }, data: { setupStatus: 'processing', setupError: null } })
    .catch(() => undefined);
}

/**
 * Conexión lograda: el link queda `used` y se emite `setup.completed` a los
 * suscriptores ruteados de la conexión.
 */
export async function completeSetupSession(id: string, connectionId: string): Promise<void> {
  const updated = await prisma.setupSession.update({
    where: { id },
    data: { status: 'used', setupStatus: 'completed', setupError: null, usedAt: new Date(), connectionId },
  });
  try {
    await emitConnectionEvent(connectionId, 'setup.completed', {
      setupLink: { id: updated.id, status: 'used', setupStatus: 'completed' },
    });
  } catch (err) {
    logger.warn({ err, setupId: id, connectionId }, 'setup: no se pudo emitir setup.completed');
  }
}

/**
 * Intento fallido: el LINK sigue activo (se puede reintentar hasta que venza),
 * solo cambia el progreso.
 */
export async function failSetupSession(id: string, reason: string): Promise<void> {
  const s = await prisma.setupSession.findUnique({ where: { id }, select: { state: true } });
  await prisma.setupSession.update({
    where: { id },
    data: {
      setupStatus: 'failed',
      setupError: reason.slice(0, 190),
      state: { ...((s?.state as Record<string, unknown> | null) ?? {}), reason } as Prisma.InputJsonValue,
    },
  });
}

export async function revokeSetupSession(id: string): Promise<SetupSession> {
  const s = await prisma.setupSession.findUnique({ where: { id } });
  if (!s) throw new AppError('NOT_FOUND', 'setup_link_not_found');
  if (s.status !== 'active') return s;
  return prisma.setupSession.update({ where: { id }, data: { status: 'revoked', revokedAt: new Date() } });
}

/** Theme efectivo de una sesión: el suyo o, si no tiene, el del suscriptor. */
export function themeFor(session: { theme?: unknown; subscriber?: { theme?: unknown } | null }): SetupTheme | null {
  const own = session.theme;
  if (own && typeof own === 'object' && !Array.isArray(own)) return own as SetupTheme;
  const inherited = session.subscriber?.theme;
  if (inherited && typeof inherited === 'object' && !Array.isArray(inherited)) return inherited as SetupTheme;
  return null;
}

/** Idioma efectivo de una sesión (el suyo, el del suscriptor, o 'es'). */
export function languageFor(session: { language?: unknown; subscriber?: { language?: unknown } | null }): SetupLanguage {
  return normalizeLanguage(session.language) ?? normalizeLanguage(session.subscriber?.language) ?? 'es';
}

/** Vista pública de un setup link (API y consola). */
export function publicSetupLink(
  s: SetupSession & { tenant?: { id: string; name: string; slug: string } | null },
  now = new Date(),
) {
  return {
    id: s.id,
    url: setupUrl(s.channel, s.id),
    channel: channelSlug(s.channel),
    provider: s.provider,
    status: effectiveStatus(s, now),
    setupStatus: s.setupStatus,
    setupError: s.setupError,
    returnUrl: s.returnUrl,
    failureUrl: s.failureUrl,
    theme: s.theme ?? null,
    language: s.language,
    reconnectConnectionId: s.reconnectConnectionId,
    connectionId: s.connectionId,
    tenantId: s.tenantId,
    ...(s.tenant ? { customer: { id: s.tenant.id, name: s.tenant.name, slug: s.tenant.slug } } : {}),
    expiresAt: s.expiresAt,
    usedAt: s.usedAt,
    revokedAt: s.revokedAt,
    createdAt: s.createdAt,
  };
}

export interface FinishResult {
  status: 'connected' | 'failed';
  connectionId?: string;
  reason?: string;
}

/** Sesión mínima que necesita `finishRedirect` (acepta una SetupSession entera). */
export type FinishSession = Pick<SetupSession, 'returnUrl' | 'channel'> &
  Partial<Pick<SetupSession, 'id' | 'failureUrl' | 'theme' | 'language'>>;

/**
 * Cierre del flujo: redirige al returnUrl del suscriptor con el resultado
 * (`?channels=connected&channel=…&connectionId=…&setupLinkId=…`, o
 * `{failureUrl ?? returnUrl}?channels=failed&reason=<slug>`), o muestra una
 * página de resultado si no hay URL de vuelta.
 */
export function finishRedirect(session: FinishSession, res: Response, result: FinishResult): void {
  const target = result.status === 'failed' ? (session.failureUrl ?? session.returnUrl) : session.returnUrl;
  if (target) {
    const url = new URL(target);
    url.searchParams.set('channels', result.status);
    url.searchParams.set('channel', channelSlug(session.channel));
    if (result.connectionId) url.searchParams.set('connectionId', result.connectionId);
    if (session.id) url.searchParams.set('setupLinkId', session.id);
    if (result.reason) url.searchParams.set('reason', result.reason);
    res.redirect(302, url.toString());
    return;
  }
  // Sin returnUrl (p. ej. link abierto desde la consola): página de resultado.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { renderResultPage } = require('../modules/connect/layout') as typeof import('../modules/connect/layout');
  res.status(result.status === 'connected' ? 200 : 400).type('html').send(
    renderResultPage(result, {
      ...(themeFor(session as { theme?: unknown }) ? { theme: themeFor(session as { theme?: unknown }) as SetupTheme } : {}),
      language: normalizeLanguage(session.language) ?? 'es',
    }),
  );
}
