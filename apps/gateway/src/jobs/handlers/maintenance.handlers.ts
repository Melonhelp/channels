/**
 * Crons de mantenimiento (cola `maintenance`, concurrencia 1).
 *
 *   ig-token-refresh — renueva los long-lived tokens de Instagram (03:30 UTC).
 *   cleanup          — barrido horario: setup links vencidos, keys de
 *                      idempotencia vencidas y red de seguridad para deliveries
 *                      FAILED cuyo job se perdió (Redis evictado, worker caído…).
 *   window-watch     — cada 10 min: avisa `conversation.window_expiring` ~2h
 *                      antes del cierre de la ventana de 24h y
 *                      `conversation.window_closed` al cerrarse.
 *   token-watch      — diario: `connection.token_expiring` (7 días antes) y
 *                      `connection.token_expired` + EXPIRED cuando ya venció.
 *   retention        — diario: purga payloads/raw/salientes/media más viejos que
 *                      RETENTION_DAYS.
 */
import type { Job } from 'bullmq';
import { Prisma, type ChannelKind } from '@prisma/client';

import { loadEnv } from '../../config/env';
import { setConnectionStatus } from '../../core/connections.service';
import { purgeExpiredIdempotencyKeys } from '../../core/idempotency';
import { emitConnectionEvent, emitContactEvent } from '../../core/inbound.service';
import { deleteStoredMedia } from '../../core/media-store';
import { standardWindowExpiry, windowState } from '../../core/window';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

import { retryDelivery } from './deliver.handler';

export const SETUP_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
export const REQUEUE_MAX = 200;
/** Canales con ventana de servicio de Meta. */
const WINDOWED: ChannelKind[] = ['WHATSAPP', 'INSTAGRAM'];
/** Cuánto hacia atrás mira el cron de ventanas cerradas (> intervalo del cron). */
export const WINDOW_CLOSED_LOOKBACK_MS = 15 * 60 * 1000;
export const WINDOW_BATCH = 500;
/** Aviso de token: 7 días antes, y como mucho uno por día por conexión. */
export const TOKEN_WARN_MS = 7 * 24 * 60 * 60 * 1000;
export const TOKEN_RENOTIFY_MS = 24 * 60 * 60 * 1000;

export async function handleIgTokenRefresh(
  _job: Job,
): Promise<{ refreshed: number; expired: number; failed: number }> {
  const { refreshInstagramTokens } = await import('../../modules/instagram/refresh');
  const result = await refreshInstagramTokens();
  logger.info(result, 'maintenance: refresh de tokens de Instagram');
  return result;
}

export interface CleanupResult {
  setupExpired: number;
  setupDeleted: number;
  idempotencyPurged: number;
  requeued: number;
}

export async function handleCleanup(_job: Job): Promise<CleanupResult> {
  const now = Date.now();

  // 1) Setup links vencidos: primero se marcan, después (muy viejos) se borran.
  const expired = await prisma.setupSession.updateMany({
    where: { status: 'active', expiresAt: { lt: new Date(now) } },
    data: { status: 'expired' },
  });
  const deleted = await prisma.setupSession.deleteMany({
    where: { expiresAt: { lt: new Date(now - SETUP_RETENTION_MS) } },
  });

  // 2) Idempotency-Keys vencidas (24h).
  const idempotencyPurged = await purgeExpiredIdempotencyKeys(new Date(now));

  // 3) Deliveries FAILED cuyo reintento ya venció: si el job se perdió, se reencolan.
  //    Las de suscriptores con webhook pausado quedan afuera (están retenidas).
  const stale = await prisma.delivery.findMany({
    where: {
      status: 'FAILED',
      nextRetryAt: { lt: new Date(now) },
      subscriber: { webhookPausedAt: null },
    },
    orderBy: { nextRetryAt: 'asc' },
    take: REQUEUE_MAX,
    select: { id: true },
  });
  let requeued = 0;
  for (const d of stale) {
    try {
      await retryDelivery(d.id);
      requeued += 1;
    } catch (err) {
      logger.warn({ err, deliveryId: d.id }, 'cleanup: no se pudo reencolar la delivery');
    }
  }

  const result: CleanupResult = {
    setupExpired: expired.count,
    setupDeleted: deleted.count,
    idempotencyPurged,
    requeued,
  };
  logger.info(result, 'maintenance: cleanup');
  return result;
}

// ── Window manager ──────────────────────────────────────────────────────────

export interface WindowWatchResult {
  expiring: number;
  closed: number;
}

/**
 * Avisos de ventana. Un contacto se avisa UNA vez por ventana: los flags
 * (`windowNotifiedAt`, `windowClosedNotifiedAt`) se comparan contra
 * `lastInboundAt`, así un mensaje nuevo del cliente rearma los avisos.
 */
export async function handleWindowWatch(_job: Job, now = new Date()): Promise<WindowWatchResult> {
  const lead = loadEnv().WINDOW_EXPIRING_LEAD_MS;
  const t = now.getTime();
  const dayMs = 24 * 60 * 60 * 1000;

  // Por vencer: expiry ∈ (ahora, ahora+lead]  ⇔  lastInboundAt ∈ [ahora-24h, ahora+lead-24h]
  const expiringCandidates = await prisma.contact.findMany({
    where: {
      connection: { channel: { in: WINDOWED }, status: 'ACTIVE' },
      lastInboundAt: { gte: new Date(t - dayMs), lte: new Date(t + lead - dayMs) },
    },
    include: { connection: { select: { id: true, channel: true } } },
    take: WINDOW_BATCH,
  });

  let expiring = 0;
  for (const contact of expiringCandidates) {
    if (!contact.lastInboundAt) continue;
    if (contact.windowNotifiedAt && contact.windowNotifiedAt >= contact.lastInboundAt) continue;
    const expiry = standardWindowExpiry(contact.connection.channel, contact.lastInboundAt);
    if (!expiry || expiry <= now || expiry.getTime() - t > lead) continue;

    const window = windowState(contact.connection.channel, contact.lastInboundAt, now, contact.humanAgentUntil);
    await emitContactEvent(contact.connectionId, contact.peerId, 'conversation.window_expiring', { window });
    await prisma.contact.update({ where: { id: contact.id }, data: { windowNotifiedAt: now } });
    expiring += 1;
  }

  // Recién cerrada: expiry ∈ [ahora-lookback, ahora]  ⇔  lastInboundAt ∈ [ahora-24h-lookback, ahora-24h]
  const closedCandidates = await prisma.contact.findMany({
    where: {
      connection: { channel: { in: WINDOWED }, status: 'ACTIVE' },
      lastInboundAt: { gte: new Date(t - dayMs - WINDOW_CLOSED_LOOKBACK_MS), lte: new Date(t - dayMs) },
    },
    include: { connection: { select: { id: true, channel: true } } },
    take: WINDOW_BATCH,
  });

  let closed = 0;
  for (const contact of closedCandidates) {
    if (!contact.lastInboundAt) continue;
    if (contact.windowClosedNotifiedAt && contact.windowClosedNotifiedAt >= contact.lastInboundAt) continue;
    const expiry = standardWindowExpiry(contact.connection.channel, contact.lastInboundAt);
    if (!expiry || expiry > now) continue;

    const window = windowState(contact.connection.channel, contact.lastInboundAt, now, contact.humanAgentUntil);
    await emitContactEvent(contact.connectionId, contact.peerId, 'conversation.window_closed', { window });
    await prisma.contact.update({ where: { id: contact.id }, data: { windowClosedNotifiedAt: now } });
    closed += 1;
  }

  if (expiring || closed) logger.info({ expiring, closed }, 'maintenance: avisos de ventana');
  return { expiring, closed };
}

// ── Ciclo de vida de tokens ─────────────────────────────────────────────────

export interface TokenWatchResult {
  expiring: number;
  expired: number;
}

/**
 * Avisos de token. El refresh real lo hace cada módulo (Instagram renueva sus
 * long-lived tokens); acá solo se emite el evento y se marca EXPIRED lo vencido.
 */
export async function handleTokenWatch(_job: Job, now = new Date()): Promise<TokenWatchResult> {
  const t = now.getTime();

  const soon = await prisma.connection.findMany({
    where: {
      status: 'ACTIVE',
      tokenExpiresAt: { gt: now, lte: new Date(t + TOKEN_WARN_MS) },
      OR: [{ tokenNotifiedAt: null }, { tokenNotifiedAt: { lt: new Date(t - TOKEN_RENOTIFY_MS) } }],
    },
    take: 200,
    select: { id: true, tokenExpiresAt: true },
  });

  let expiring = 0;
  for (const conn of soon) {
    if (!conn.tokenExpiresAt) continue;
    const daysLeft = Math.max(0, Math.ceil((conn.tokenExpiresAt.getTime() - t) / (24 * 60 * 60 * 1000)));
    await emitConnectionEvent(conn.id, 'connection.token_expiring', {
      token: { expiresAt: conn.tokenExpiresAt.toISOString(), daysLeft },
    });
    await prisma.connection.update({ where: { id: conn.id }, data: { tokenNotifiedAt: now } });
    expiring += 1;
  }

  const dead = await prisma.connection.findMany({
    where: { status: 'ACTIVE', tokenExpiresAt: { lt: now } },
    take: 200,
    select: { id: true, tokenExpiresAt: true },
  });

  let expired = 0;
  for (const conn of dead) {
    try {
      await setConnectionStatus(conn.id, 'EXPIRED', 'token_expired', { lastError: 'token_expired' });
      await emitConnectionEvent(conn.id, 'connection.token_expired', {
        token: { expiredAt: (conn.tokenExpiresAt ?? now).toISOString() },
      });
      expired += 1;
    } catch (err) {
      logger.warn({ err, connectionId: conn.id }, 'maintenance: no se pudo marcar el token vencido');
    }
  }

  if (expiring || expired) logger.info({ expiring, expired }, 'maintenance: ciclo de vida de tokens');
  return { expiring, expired };
}

// ── Retención ──────────────────────────────────────────────────────────────

export interface RetentionResult {
  subscribers: number;
  payloadsPurged: number;
  rawCleared: number;
  outboundDeleted: number;
  mediaPurged: number;
}

/**
 * Retención de datos: lo más viejo que `RETENTION_DAYS` (default 30) se purga.
 *
 * Las Delivery NO se borran (el historial de qué se entregó importa): se vacía
 * su `payload`. El truco para no repurgar lo mismo cada día es filtrar también
 * por `updatedAt`: al purgar, `updatedAt` pasa a hoy y la fila sale del rango.
 */
export async function handleRetention(_job: Job, now = new Date()): Promise<RetentionResult> {
  const subscribers = await prisma.subscriber.findMany({ select: { id: true } });
  const days = loadEnv().RETENTION_DAYS;
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const result: RetentionResult = {
    subscribers: subscribers.length,
    payloadsPurged: 0,
    rawCleared: 0,
    outboundDeleted: 0,
    mediaPurged: 0,
  };

  for (const sub of subscribers) {
    const payloads = await prisma.delivery.updateMany({
      where: { subscriberId: sub.id, createdAt: { lt: cutoff }, updatedAt: { lt: cutoff } },
      data: { payload: { purged: true } as unknown as Prisma.InputJsonValue },
    });
    result.payloadsPurged += payloads.count;

    const raw = await prisma.inboundMessage.updateMany({
      where: {
        createdAt: { lt: cutoff },
        raw: { not: Prisma.DbNull },
        connection: { routes: { some: { subscriberId: sub.id } } },
      },
      data: { raw: Prisma.DbNull },
    });
    result.rawCleared += raw.count;

    const outbound = await prisma.outboundMessage.deleteMany({
      where: { subscriberId: sub.id, createdAt: { lt: cutoff } },
    });
    result.outboundDeleted += outbound.count;

    const media = await prisma.mediaRef.findMany({
      where: {
        storedAt: { lt: cutoff },
        storedKey: { not: null },
        connection: { routes: { some: { subscriberId: sub.id } } },
      },
      take: 500,
      select: { id: true, storedKey: true },
    });
    for (const m of media) {
      if (!m.storedKey) continue;
      await deleteStoredMedia(m.storedKey);
      await prisma.mediaRef.update({ where: { id: m.id }, data: { storedKey: null, storedAt: null } });
      result.mediaPurged += 1;
    }
  }

  logger.info(result, 'maintenance: retención');
  return result;
}

/**
 * Reconciliación nocturna de Instagram: la pérdida silenciosa de webhooks de Meta
 * está confirmada (2026), así que releemos las últimas conversaciones de cada
 * cuenta y reingestamos lo que falte (origin 'backfill').
 */
export async function handleIgReconcile(_job: Job): Promise<unknown> {
  const { reconcileAllInstagram } = await import('../../modules/instagram/refresh');
  const result = await reconcileAllInstagram({ limitPerAccount: 20 });
  logger.info(result, 'ig-reconcile: listo');
  return result;
}
