/**
 * Entrega de eventos a los suscriptores (outbox → HTTP firmado).
 *
 *   POST {route.webhookUrl ?? subscriber.webhookUrl}
 *   X-Channels-Event / X-Channels-Delivery / X-Channels-Signature
 *
 * 2xx → DELIVERED · 410 Gone → DEAD (el suscriptor dice "no me mandes más")
 * resto/timeout → FAILED con backoff exponencial hasta DELIVERY_MAX_ATTEMPTS.
 *
 * Nota: FAKE_PROVIDERS no afecta acá — las entregas siempre son HTTP real.
 */
import type { Job } from 'bullmq';
import type { Delivery, Prisma } from '@prisma/client';

import { loadEnv } from '../../config/env';
import { decrypt, signDelivery } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { newId } from '../../shared/ids';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';
import { deliveriesQueue, JOB, safeJobId } from '../queues';

export const DELIVERY_TIMEOUT_MS = 15_000;
export const MAX_BACKOFF_MS = 60 * 60 * 1000;

/**
 * Backoff exponencial: min(2^attempts * 5s, 1h). `attempts` = intentos YA hechos
 * (1 → 10s, 2 → 20s, 3 → 40s… 10 → 1h). Pura: se testea sin Redis ni DB.
 */
export function backoffMs(attempts: number): number {
  const n = Math.max(0, Math.floor(attempts));
  // 2^n crece rápido: se satura antes de perder precisión.
  if (n > 40) return MAX_BACKOFF_MS;
  return Math.min(2 ** n * 5_000, MAX_BACKOFF_MS);
}

export interface PostDeliveryInput {
  url: string;
  secret: string;
  eventType: string;
  deliveryId: string;
  /** Body exacto ya serializado (la firma es sobre estos bytes). */
  body: string;
  timeoutMs?: number;
}

export interface PostDeliveryResult {
  ok: boolean;
  status: number | null;
  error?: string;
}

/**
 * POST firmado. No lanza: traduce cualquier fallo de red a `{ ok:false }`.
 * Aislado del resto del handler para poder testearlo con fetch mockeado.
 */
export async function postDelivery(input: PostDeliveryInput): Promise<PostDeliveryResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? DELIVERY_TIMEOUT_MS);
  try {
    const res = await fetch(input.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Channels-Event': input.eventType,
        'X-Channels-Delivery': input.deliveryId,
        'X-Channels-Signature': signDelivery(input.secret, input.body),
      },
      body: input.body,
      signal: controller.signal,
    });
    let detail: string | undefined;
    if (!res.ok) {
      detail = (await res.text().catch(() => '')).slice(0, 500) || `http_${res.status}`;
    }
    return { ok: res.ok, status: res.status, ...(detail ? { error: detail } : {}) };
  } catch (err) {
    return { ok: false, status: null, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

type DeliveryWithRels = Delivery & {
  subscriber: { id: string; webhookUrl: string | null; webhookSecret: string; active: boolean };
  route: { webhookUrl: string | null } | null;
};

async function markDead(d: Delivery, error: string, responseStatus: number | null): Promise<void> {
  await prisma.delivery.update({
    where: { id: d.id },
    data: { status: 'DEAD', lastError: error.slice(0, 2_000), responseStatus, nextRetryAt: null },
  });
}

/** Procesa un job `deliver`. Nunca relanza: el reintento lo maneja este handler. */
export async function handleDeliver(job: Job<{ deliveryId: string }>): Promise<void> {
  const { deliveryId } = job.data;
  const delivery = (await prisma.delivery.findUnique({
    where: { id: deliveryId },
    include: {
      subscriber: { select: { id: true, webhookUrl: true, webhookSecret: true, active: true } },
      route: { select: { webhookUrl: true } },
    },
  })) as DeliveryWithRels | null;

  if (!delivery) {
    logger.warn({ deliveryId }, 'deliver: delivery inexistente');
    return;
  }
  if (delivery.status === 'DELIVERED' || delivery.status === 'DEAD') return;

  const url = delivery.route?.webhookUrl ?? delivery.subscriber.webhookUrl;
  if (!url) {
    await prisma.delivery.update({
      where: { id: delivery.id },
      data: { status: 'FAILED', lastError: 'no_webhook_url', nextRetryAt: null },
    });
    logger.warn({ deliveryId, subscriberId: delivery.subscriberId }, 'deliver: suscriptor sin webhookUrl');
    return;
  }

  let secret: string;
  try {
    secret = decrypt(delivery.subscriber.webhookSecret);
  } catch (err) {
    await markDead(delivery, 'webhook_secret_undecryptable', null);
    logger.error({ err, subscriberId: delivery.subscriberId }, 'deliver: secreto ilegible');
    return;
  }

  const body = JSON.stringify(delivery.payload);
  const result = await postDelivery({
    url,
    secret,
    eventType: delivery.eventType,
    deliveryId: delivery.id,
    body,
  });

  if (result.ok) {
    await prisma.delivery.update({
      where: { id: delivery.id },
      data: {
        status: 'DELIVERED',
        deliveredAt: new Date(),
        responseStatus: result.status,
        attempts: delivery.attempts + 1,
        lastError: null,
        nextRetryAt: null,
      },
    });
    logger.info({ deliveryId, subscriberId: delivery.subscriberId, status: result.status }, 'deliver: entregado');
    return;
  }

  if (result.status === 410) {
    await markDead(delivery, result.error ?? 'gone', 410);
    logger.warn({ deliveryId, subscriberId: delivery.subscriberId }, 'deliver: 410 Gone — DEAD sin reintento');
    return;
  }

  const attempts = delivery.attempts + 1;
  const max = loadEnv().DELIVERY_MAX_ATTEMPTS;
  if (attempts >= max) {
    await prisma.delivery.update({
      where: { id: delivery.id },
      data: {
        status: 'DEAD',
        attempts,
        lastError: (result.error ?? 'delivery_failed').slice(0, 2_000),
        responseStatus: result.status,
        nextRetryAt: null,
      },
    });
    logger.error({ deliveryId, attempts, status: result.status }, 'deliver: agotó reintentos — DEAD');
    return;
  }

  const delay = backoffMs(attempts);
  await prisma.delivery.update({
    where: { id: delivery.id },
    data: {
      status: 'FAILED',
      attempts,
      lastError: (result.error ?? 'delivery_failed').slice(0, 2_000),
      responseStatus: result.status,
      nextRetryAt: new Date(Date.now() + delay),
    },
  });
  await deliveriesQueue().add(
    JOB.deliver,
    { deliveryId: delivery.id },
    { jobId: safeJobId(`deliver-${delivery.id}-${attempts}`), delay, attempts: 1 },
  );
  logger.warn({ deliveryId, attempts, delay, status: result.status }, 'deliver: falló — reprogramado');
}

/** Reintento manual (consola / API): vuelve a PENDING y encola ya mismo. */
export async function retryDelivery(deliveryId: string): Promise<Delivery> {
  const delivery = await prisma.delivery.findUnique({ where: { id: deliveryId } });
  if (!delivery) throw new AppError('NOT_FOUND', 'delivery_not_found');
  const updated = await prisma.delivery.update({
    where: { id: deliveryId },
    data: { status: 'PENDING', nextRetryAt: null },
  });
  await deliveriesQueue().add(
    JOB.deliver,
    { deliveryId },
    { jobId: safeJobId(`deliver-${deliveryId}-retry-${Date.now()}`), attempts: 1 },
  );
  return updated;
}

export interface ReplayInput {
  since: Date;
  until?: Date;
  subscriberId?: string;
  connectionId?: string;
}

export const REPLAY_MAX = 1_000;

/**
 * Re-entrega un rango: clona cada Delivery ya resuelta (DELIVERED/DEAD/FAILED)
 * como una nueva con id fresco. No toca las originales — el historial queda.
 */
export async function replayDeliveries(input: ReplayInput): Promise<number> {
  const originals = await prisma.delivery.findMany({
    where: {
      status: { in: ['DELIVERED', 'DEAD', 'FAILED'] },
      createdAt: { gte: input.since, ...(input.until ? { lte: input.until } : {}) },
      ...(input.subscriberId ? { subscriberId: input.subscriberId } : {}),
      ...(input.connectionId
        ? {
            OR: [
              { route: { connectionId: input.connectionId } },
              { message: { connectionId: input.connectionId } },
            ],
          }
        : {}),
    },
    orderBy: { createdAt: 'asc' },
    take: REPLAY_MAX,
  });

  let count = 0;
  for (const original of originals) {
    const id = newId('dlv');
    const payload = { ...((original.payload ?? {}) as Prisma.JsonObject), id, replayOf: original.id };
    await prisma.delivery.create({
      data: {
        id,
        messageId: original.messageId,
        subscriberId: original.subscriberId,
        routeId: original.routeId,
        eventType: original.eventType,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
    await deliveriesQueue().add(JOB.deliver, { deliveryId: id }, { jobId: safeJobId(`deliver-${id}`), attempts: 1 });
    count += 1;
  }
  logger.info({ count, since: input.since, subscriberId: input.subscriberId }, 'deliver: replay encolado');
  return count;
}
