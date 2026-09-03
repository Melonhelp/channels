/**
 * Worker de colas. Proceso aparte en prod (`node dist/worker.js`, BullMQ/Redis);
 * inline en dev con WORKER_INLINE=1 (lo importa index.ts).
 */
import { loadEnv } from './config/env';
import { registerAllProviders } from './core/providers';
import { handleDeliver } from './jobs/handlers/deliver.handler';
import { handleDebounceFlush, handleEchoCheck } from './jobs/handlers/inbound.handlers';
import {
  handleCleanup,
  handleIgReconcile,
  handleIgTokenRefresh,
  handleRetention,
  handleTokenWatch,
  handleWindowWatch,
} from './jobs/handlers/maintenance.handlers';
import { handleSend } from './jobs/handlers/send.handler';
import { createWorker, isMemoryDriver, JOB, maintenanceQueue, QUEUE, type WorkerLike } from './jobs/queues';
import { logger } from './shared/logger';

const workers: WorkerLike[] = [];

export async function startWorkers(): Promise<void> {
  const env = loadEnv();
  registerAllProviders();

  workers.push(
    createWorker(QUEUE.deliveries, async (job) => (job.name === JOB.deliver ? handleDeliver(job) : undefined), { concurrency: 20 }),
    createWorker(QUEUE.outbound, async (job) => (job.name === JOB.send ? handleSend(job) : undefined), { concurrency: 10 }),
    createWorker(
      QUEUE.inbound,
      async (job) => {
        if (job.name === JOB.echoCheck) return handleEchoCheck(job);
        if (job.name === JOB.debounceFlush) return handleDebounceFlush(job);
        return undefined;
      },
      { concurrency: 10 },
    ),
    createWorker(
      QUEUE.maintenance,
      async (job) => {
        if (job.name === JOB.igTokenRefresh) return handleIgTokenRefresh(job);
        if (job.name === JOB.cleanup) return handleCleanup(job);
        if (job.name === JOB.windowWatch) return handleWindowWatch(job);
        if (job.name === JOB.tokenWatch) return handleTokenWatch(job);
        if (job.name === JOB.retention) return handleRetention(job);
        if (job.name === JOB.igReconcile) return handleIgReconcile(job);
        return undefined;
      },
      { concurrency: 1 },
    ),
  );

  // Crons (repetibles, idempotentes por jobId). El driver `memory` no entiende
  // patrones cron: se le pasa el intervalo equivalente.
  const every = (ms: number, pattern: string) => (isMemoryDriver() ? { every: ms } : { pattern });
  const m = maintenanceQueue();
  const HOUR = 60 * 60 * 1000;
  await m.add(JOB.igTokenRefresh, {}, { repeat: every(24 * HOUR, '30 3 * * *'), jobId: 'cron-ig-token-refresh' });
  await m.add(JOB.cleanup, {}, { repeat: every(HOUR, '15 * * * *'), jobId: 'cron-cleanup' });
  await m.add(JOB.windowWatch, {}, { repeat: every(10 * 60 * 1000, '*/10 * * * *'), jobId: 'cron-window-watch' });
  await m.add(JOB.tokenWatch, {}, { repeat: every(24 * HOUR, '0 4 * * *'), jobId: 'cron-token-watch' });
  await m.add(JOB.retention, {}, { repeat: every(24 * HOUR, '45 4 * * *'), jobId: 'cron-retention' });
  await m.add(JOB.igReconcile, {}, { repeat: every(24 * HOUR, '20 5 * * *'), jobId: 'cron-ig-reconcile' });

  logger.info({ driver: env.QUEUE_DRIVER }, 'channels worker started');
}

export async function stopWorkers(): Promise<void> {
  await Promise.all(workers.map((w) => w.close()));
  workers.length = 0;
}

if (require.main === module) {
  process.on('unhandledRejection', (reason) => logger.error({ reason }, 'unhandledRejection'));
  process.on('uncaughtException', (err) => logger.error({ err }, 'uncaughtException'));
  startWorkers().catch((err: unknown) => {
    logger.error({ err }, 'worker failed to start');
    process.exit(1);
  });
}
