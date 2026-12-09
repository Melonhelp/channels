/**
 * Colas. El API encola; el worker (src/worker.ts, o inline con WORKER_INLINE=1)
 * procesa.
 *
 *   deliveries — entrega de eventos a suscriptores (outbox, reintentos)
 *   outbound   — envíos a providers (POST /v1/messages)
 *   inbound    — trabajos diferidos del intake (echo-check con delay, debounce)
 *   maintenance— crons (refresh de tokens IG, limpieza de setup sessions, retry de DEAD)
 *
 * Driver: BullMQ sobre Redis (QUEUE_DRIVER=bullmq, prod) o en memoria
 * (QUEUE_DRIVER=memory, dev/tests sin Redis ≥ 5). Ver memory-queue.ts.
 */
import { Queue, Worker, type Job } from 'bullmq';

import { loadEnv } from '../config/env';
import { logger } from '../shared/logger';
import { bullConnection } from '../shared/redis';

import { closeMemoryQueues, memoryQueue, type MemJob, type MemJobOpts } from './memory-queue';

export const DEFAULT_JOB_OPTS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 2_000 },
  removeOnComplete: { age: 3_600, count: 2_000 },
  removeOnFail: { age: 7 * 24 * 3_600 },
};

export const QUEUE = {
  deliveries: 'ch-deliveries',
  outbound: 'ch-outbound',
  inbound: 'ch-inbound',
  maintenance: 'ch-maintenance',
} as const;

/** Subconjunto común de Queue (BullMQ) y MemoryQueue que usa el código. */
export interface QueueLike {
  name: string;
  add(name: string, data: unknown, opts?: MemJobOpts & Record<string, unknown>): Promise<unknown>;
  getJob(id: string): Promise<{ remove(): Promise<unknown> } | undefined | null>;
  close(): Promise<void>;
}

const cache = new Map<string, QueueLike>();

export function isMemoryDriver(): boolean {
  return loadEnv().QUEUE_DRIVER === 'memory';
}

function queue(name: string): QueueLike {
  let q = cache.get(name);
  if (!q) {
    q = isMemoryDriver()
      ? (memoryQueue(name) as unknown as QueueLike)
      : (new Queue(name, { connection: bullConnection(), defaultJobOptions: DEFAULT_JOB_OPTS }) as unknown as QueueLike);
    cache.set(name, q);
  }
  return q;
}

export const deliveriesQueue = (): QueueLike => queue(QUEUE.deliveries);
export const outboundQueue = (): QueueLike => queue(QUEUE.outbound);
export const inboundQueue = (): QueueLike => queue(QUEUE.inbound);
export const maintenanceQueue = (): QueueLike => queue(QUEUE.maintenance);

/** Nombres de job (constantes compartidas API↔worker). */
export const JOB = {
  deliver: 'deliver', // { deliveryId }
  send: 'send', // { outboundId }
  echoCheck: 'echo-check', // { input: InboundInput } — direction 'echo', diferido
  debounceFlush: 'debounce-flush', // { connectionId, peerId, routeId }
  igTokenRefresh: 'ig-token-refresh',
  cleanup: 'cleanup',
  windowWatch: 'window-watch', // avisos de ventana de 24h
  tokenWatch: 'token-watch', // connection.token_expiring / token_expired
  retention: 'retention', // purga por RETENTION_DAYS
  igReconcile: 'ig-reconcile', // Instagram: reconciliación nocturna vía Conversations API
  telemetry: 'telemetry', // reporte anónimo diario (docs/TELEMETRY.md)
} as const;

/** BullMQ no acepta ':' en jobIds custom (salvo el formato de repetibles). */
export function safeJobId(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 180);
}

export interface WorkerLike {
  name: string;
  close(): Promise<void>;
}

/**
 * Crea el consumidor de una cola con el driver activo. El processor recibe un
 * `Job` de BullMQ (o un MemJob con la misma forma útil: id, name, data, opts,
 * attemptsMade).
 */
export function createWorker(
  name: string,
  processor: (job: Job) => Promise<unknown>,
  opts: { concurrency?: number } = {},
): WorkerLike {
  if (isMemoryDriver()) {
    const q = memoryQueue(name);
    q.process((job: MemJob) => processor(job as unknown as Job));
    q.onFailed((job, err) => logger.warn({ queue: name, job: job.name, id: job.id, err: err.message }, 'job failed'));
    return { name, close: () => q.close() };
  }
  const w = new Worker(name, processor, { connection: bullConnection(), concurrency: opts.concurrency ?? 5 });
  w.on('failed', (job, err) => logger.warn({ queue: name, job: job?.name, id: job?.id, err: err.message }, 'job failed'));
  w.on('error', (err) => logger.error({ queue: name, err }, 'worker error'));
  return { name, close: () => w.close() };
}

export async function closeQueues(): Promise<void> {
  await Promise.all([...cache.values()].map((q) => q.close()));
  cache.clear();
  await closeMemoryQueues();
}
