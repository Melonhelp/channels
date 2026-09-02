/**
 * Crons de mantenimiento (cola `maintenance`, concurrencia 1).
 *
 *   ig-token-refresh — renueva los long-lived tokens de Instagram (03:30 UTC).
 *   cleanup          — barrido horario: setup sessions vencidas, `raw` viejo de
 *                      los mensajes y red de seguridad para deliveries FAILED
 *                      cuyo job se perdió (Redis evictado, worker caído…).
 */
import type { Job } from 'bullmq';
import { Prisma } from '@prisma/client';

import { refreshInstagramTokens } from '../../modules/instagram/refresh';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

import { retryDelivery } from './deliver.handler';

export const SETUP_RETENTION_MS = 24 * 60 * 60 * 1000;
export const RAW_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const REQUEUE_MAX = 200;

export async function handleIgTokenRefresh(
  _job: Job,
): Promise<{ refreshed: number; expired: number; failed: number }> {
  const result = await refreshInstagramTokens();
  logger.info(result, 'maintenance: refresh de tokens de Instagram');
  return result;
}

export interface CleanupResult {
  setupSessions: number;
  rawCleared: number;
  requeued: number;
}

export async function handleCleanup(_job: Job): Promise<CleanupResult> {
  const now = Date.now();

  // 1) Setup sessions vencidas hace más de 24h (las recientes sirven para diagnosticar).
  const sessions = await prisma.setupSession.deleteMany({
    where: { expiresAt: { lt: new Date(now - SETUP_RETENTION_MS) } },
  });

  // 2) Payload crudo de mensajes viejos: sirve para diagnóstico, no para siempre.
  const raw = await prisma.inboundMessage.updateMany({
    where: { createdAt: { lt: new Date(now - RAW_RETENTION_MS) }, raw: { not: Prisma.DbNull } },
    data: { raw: Prisma.DbNull },
  });

  // 3) Deliveries FAILED cuyo reintento ya venció: si el job se perdió, se reencolan.
  const stale = await prisma.delivery.findMany({
    where: { status: 'FAILED', nextRetryAt: { lt: new Date(now) } },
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

  const result: CleanupResult = { setupSessions: sessions.count, rawCleared: raw.count, requeued };
  logger.info(result, 'maintenance: cleanup');
  return result;
}
