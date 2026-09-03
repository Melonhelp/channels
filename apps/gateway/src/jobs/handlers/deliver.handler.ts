/**
 * Entrega de eventos a los suscriptores (outbox → HTTP firmado).
 *
 *   POST {route.webhookUrl ?? subscriber.webhookUrl}
 *   webhook-id / webhook-timestamp / webhook-signature / webhook-version  (Standard Webhooks)
 *   X-Channels-Event + X-Channels-Delivery / X-Channels-Signature         (compat v1, se retiran en v2)
 *
 * Body: `{ id, type, timestamp, version, data }` — `data` es el evento interno
 * sin id/type/occurredAt y con `tenant` renombrado a `customer`.
 *
 * 2xx → DELIVERED · 410 Gone → DEAD (el suscriptor dice "no me mandes más")
 * resto/timeout → FAILED con backoff min(2^n × 5s, 6h) hasta DELIVERY_MAX_ATTEMPTS.
 *
 * Auto-pausa: WEBHOOK_FAIL_STREAK_MAX fallos consecutivos pausan el webhook del
 * suscriptor (`webhookPausedAt`); las entregas quedan PENDING sin reintento
 * hasta `POST /v1/webhook/resume`.
 *
 * Nota: FAKE_PROVIDERS no afecta acá — las entregas siempre son HTTP real.
 */
import type { Job } from 'bullmq';
import type { Delivery, Prisma } from '@prisma/client';

import { loadEnv } from '../../config/env';
import { incrementUsage } from '../../core/usage';
import { decrypt, signDelivery, signStandardWebhook } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { newId } from '../../shared/ids';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';
import { deliveriesQueue, JOB, safeJobId } from '../queues';

export const DELIVERY_TIMEOUT_MS = 15_000;
/** Tope del backoff: 6 h (con 14 intentos ≈ 3 días de reintentos). */
export const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
export const WEBHOOK_VERSION = 'v1';

/**
 * Backoff exponencial: min(2^attempts * 5s, 6h). `attempts` = intentos YA hechos
 * (1 → 10s, 2 → 20s… 12 → 5.7h → satura). Pura: se testea sin Redis ni DB.
 */
export function backoffMs(attempts: number): number {
  const n = Math.max(0, Math.floor(attempts));
  // 2^n crece rápido: se satura antes de perder precisión.
  if (n > 40) return MAX_BACKOFF_MS;
  return Math.min(2 ** n * 5_000, MAX_BACKOFF_MS);
}

// ── Envelope ────────────────────────────────────────────────────────────────

export interface WebhookEnvelope {
  id: string;
  type: string;
  timestamp: string;
  version: string;
  data: Record<string, unknown>;
}

/**
 * Arma el envelope Standard Webhooks a partir del evento persistido. El evento
 * interno usa `tenant`; hacia afuera el vocabulario es `customer`.
 */
export function buildEnvelope(input: {
  id: string;
  eventType: string;
  payload: unknown;
  version?: string | null;
  createdAt?: Date;
}): WebhookEnvelope {
  const raw = (input.payload ?? {}) as Record<string, unknown>;
  const { id: _id, type: _type, occurredAt, tenant, ...rest } = raw;
  const data: Record<string, unknown> = { ...rest };
  if (tenant !== undefined) data.customer = tenant;
  return {
    id: input.id,
    type: input.eventType,
    timestamp: typeof occurredAt === 'string' ? occurredAt : (input.createdAt ?? new Date()).toISOString(),
    version: input.version ?? WEBHOOK_VERSION,
    data,
  };
}

export interface PostDeliveryInput {
  url: string;
  secret: string;
  eventType: string;
  deliveryId: string;
  /** Body exacto ya serializado (la firma es sobre estos bytes). */
  body: string;
  timeoutMs?: number;
  /** Unix seconds; por defecto ahora. */
  timestamp?: number;
  version?: string;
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
  const ts = input.timestamp ?? Math.floor(Date.now() / 1000);
  try {
    const res = await fetch(input.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Standard Webhooks
        'webhook-id': input.deliveryId,
        'webhook-timestamp': String(ts),
        'webhook-signature': signStandardWebhook(input.secret, input.deliveryId, ts, input.body),
        'webhook-version': input.version ?? WEBHOOK_VERSION,
        'X-Channels-Event': input.eventType,
        // Compat con el contrato anterior (se retira en v2).
        'X-Channels-Delivery': input.deliveryId,
        'X-Channels-Signature': signDelivery(input.secret, input.body, ts),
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
  subscriber: {
    id: string;
    webhookUrl: string | null;
    webhookSecret: string;
    active: boolean;
    webhookPausedAt: Date | null;
    webhookFailStreak: number;
  };
  route: { webhookUrl: string | null } | null;
};

async function markDead(d: Delivery, error: string, responseStatus: number | null): Promise<void> {
  await prisma.delivery.update({
    where: { id: d.id },
    data: { status: 'DEAD', lastError: error.slice(0, 2_000), responseStatus, nextRetryAt: null },
  });
}

/** Entrega retenida (webhook pausado): vuelve a PENDING sin reintento programado. */
async function hold(deliveryId: string, reason: string): Promise<void> {
  await prisma.delivery.update({
    where: { id: deliveryId },
    data: { status: 'PENDING', nextRetryAt: null, lastError: reason },
  });
}

/** Racha de fallos → auto-pausa. Deja rastro en AuditLog (no hay a quién avisar por webhook). */
async function bumpFailStreak(subscriberId: string): Promise<void> {
  const max = loadEnv().WEBHOOK_FAIL_STREAK_MAX;
  const sub = await prisma.subscriber.update({
    where: { id: subscriberId },
    data: { webhookFailStreak: { increment: 1 } },
    select: { webhookFailStreak: true, webhookPausedAt: true },
  });
  if (sub.webhookFailStreak < max || sub.webhookPausedAt) return;

  const pausedAt = new Date();
  await prisma.subscriber.update({ where: { id: subscriberId }, data: { webhookPausedAt: pausedAt } });
  // Las entregas en vuelo quedan retenidas hasta POST /v1/webhook/resume.
  await prisma.delivery.updateMany({
    where: { subscriberId, status: { in: ['PENDING', 'FAILED'] } },
    data: { status: 'PENDING', nextRetryAt: null },
  });
  await prisma.auditLog
    .create({
      data: {
        actor: 'system',
        action: 'subscriber.webhook_paused',
        target: subscriberId,
        detail: { failStreak: sub.webhookFailStreak, threshold: max } as Prisma.InputJsonValue,
      },
    })
    .catch(() => undefined);
  logger.warn({ subscriberId, failStreak: sub.webhookFailStreak }, 'deliver: webhook auto-pausado por fallos consecutivos');
}

async function resetFailStreak(subscriberId: string, current: number): Promise<void> {
  if (current === 0) return;
  await prisma.subscriber.update({ where: { id: subscriberId }, data: { webhookFailStreak: 0 } }).catch(() => undefined);
}

/** Procesa un job `deliver`. Nunca relanza: el reintento lo maneja este handler. */
export async function handleDeliver(job: Job<{ deliveryId: string }>): Promise<void> {
  const { deliveryId } = job.data;
  const delivery = (await prisma.delivery.findUnique({
    where: { id: deliveryId },
    include: {
      subscriber: {
        select: {
          id: true,
          webhookUrl: true,
          webhookSecret: true,
          active: true,
          webhookPausedAt: true,
          webhookFailStreak: true,
        },
      },
      route: { select: { webhookUrl: true } },
    },
  })) as DeliveryWithRels | null;

  if (!delivery) {
    logger.warn({ deliveryId }, 'deliver: delivery inexistente');
    return;
  }
  if (delivery.status === 'DELIVERED' || delivery.status === 'DEAD') return;

  if (delivery.subscriber.webhookPausedAt) {
    await hold(delivery.id, 'webhook_paused');
    logger.debug({ deliveryId, subscriberId: delivery.subscriberId }, 'deliver: webhook pausado — entrega retenida');
    return;
  }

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

  const body = JSON.stringify(
    buildEnvelope({
      id: delivery.id,
      eventType: delivery.eventType,
      payload: delivery.payload,
      version: delivery.version,
      createdAt: delivery.createdAt,
    }),
  );
  const result = await postDelivery({
    url,
    secret,
    eventType: delivery.eventType,
    deliveryId: delivery.id,
    body,
    version: delivery.version ?? WEBHOOK_VERSION,
  });
  await incrementUsage(delivery.subscriberId, 'deliveries');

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
    await resetFailStreak(delivery.subscriberId, delivery.subscriber.webhookFailStreak);
    logger.info({ deliveryId, subscriberId: delivery.subscriberId, status: result.status }, 'deliver: entregado');
    return;
  }

  if (result.status === 410) {
    await markDead(delivery, result.error ?? 'gone', 410);
    logger.warn({ deliveryId, subscriberId: delivery.subscriberId }, 'deliver: 410 Gone — DEAD sin reintento');
    return;
  }

  await bumpFailStreak(delivery.subscriberId);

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

  // Si la racha acaba de pausar el webhook, la entrega queda retenida.
  const paused = await prisma.subscriber.findUnique({
    where: { id: delivery.subscriberId },
    select: { webhookPausedAt: true },
  });
  if (paused?.webhookPausedAt) {
    await prisma.delivery.update({
      where: { id: delivery.id },
      data: { status: 'PENDING', attempts, lastError: 'webhook_paused', nextRetryAt: null },
    });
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

// ── Pausa / reanudación del webhook de un suscriptor ─────────────────────────

export const RESUME_MAX = 1_000;

/**
 * Levanta la pausa y vuelve a encolar las entregas retenidas. Devuelve cuántas
 * se reencolaron.
 */
export async function resumeSubscriberWebhook(subscriberId: string): Promise<number> {
  await prisma.subscriber.update({
    where: { id: subscriberId },
    data: { webhookPausedAt: null, webhookFailStreak: 0 },
  });
  const held = await prisma.delivery.findMany({
    where: { subscriberId, status: { in: ['PENDING', 'FAILED'] } },
    orderBy: { createdAt: 'asc' },
    take: RESUME_MAX,
    select: { id: true },
  });
  for (const d of held) {
    await deliveriesQueue().add(
      JOB.deliver,
      { deliveryId: d.id },
      { jobId: safeJobId(`deliver-${d.id}-resume-${Date.now()}`), attempts: 1 },
    );
  }
  logger.info({ subscriberId, resumed: held.length }, 'deliver: webhook reanudado');
  return held.length;
}

/**
 * `POST /v1/webhook/test`: manda un `ping` firmado a la URL del suscriptor SIN
 * crear una Delivery (es una prueba, no un evento del historial).
 */
export async function sendTestPing(subscriber: {
  id: string;
  webhookUrl: string | null;
  webhookSecret: string;
}): Promise<PostDeliveryResult & { id: string }> {
  if (!subscriber.webhookUrl) throw new AppError('UNPROCESSABLE', 'no_webhook_url');
  let secret: string;
  try {
    secret = decrypt(subscriber.webhookSecret);
  } catch {
    throw new AppError('UNPROCESSABLE', 'webhook_secret_undecryptable');
  }
  const id = newId('dlv');
  const envelope: WebhookEnvelope = {
    id,
    type: 'ping',
    timestamp: new Date().toISOString(),
    version: WEBHOOK_VERSION,
    data: {},
  };
  const result = await postDelivery({
    url: subscriber.webhookUrl,
    secret,
    eventType: 'ping',
    deliveryId: id,
    body: JSON.stringify(envelope),
    timeoutMs: 10_000,
  });
  return { ...result, id };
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
        version: original.version,
        payload: payload as unknown as Prisma.InputJsonValue,
      },
    });
    await deliveriesQueue().add(JOB.deliver, { deliveryId: id }, { jobId: safeJobId(`deliver-${id}`), attempts: 1 });
    count += 1;
  }
  logger.info({ count, since: input.since, subscriberId: input.subscriberId }, 'deliver: replay encolado');
  return count;
}
