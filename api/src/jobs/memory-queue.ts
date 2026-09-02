/**
 * Driver de colas EN MEMORIA (QUEUE_DRIVER=memory). Para desarrollo local sin un
 * Redis ≥ 5 (BullMQ lo exige) y para tests. Implementa el subconjunto de la API
 * de BullMQ que usa el código: add (jobId único, delay, attempts, backoff
 * exponencial), getJob, job.remove, y un procesador por cola. Los `repeat`
 * (crons) se aproximan con un intervalo fijo de 1 h.
 *
 * NUNCA en producción: los jobs viven en el proceso y se pierden al reiniciar.
 */
import { randomBytes } from 'node:crypto';

import { logger } from '../shared/logger';

export interface MemJobOpts {
  jobId?: string;
  delay?: number;
  attempts?: number;
  backoff?: { type?: string; delay?: number } | number;
  repeat?: { pattern?: string; every?: number };
}

export interface MemJob<T = unknown> {
  id: string;
  name: string;
  data: T;
  opts: MemJobOpts;
  attemptsMade: number;
  remove(): Promise<void>;
}

type Processor = (job: MemJob) => Promise<unknown>;

const REPEAT_FALLBACK_MS = 60 * 60 * 1000;

export class MemoryQueue {
  readonly name: string;
  private jobs = new Map<string, { job: MemJob; timer?: NodeJS.Timeout }>();
  private processor?: Processor;
  private intervals: NodeJS.Timeout[] = [];
  private failedListeners: ((job: MemJob, err: Error) => void)[] = [];

  constructor(name: string) {
    this.name = name;
  }

  async add<T>(name: string, data: T, opts: MemJobOpts = {}): Promise<MemJob<T>> {
    if (opts.repeat) {
      // Cron aproximado: corre ahora + cada REPEAT_FALLBACK_MS.
      const every = opts.repeat.every ?? REPEAT_FALLBACK_MS;
      const tick = () => void this.add(name, data, { delay: 0 });
      this.intervals.push(setInterval(tick, every));
      setTimeout(tick, 5_000);
      return this.makeJob(name, data, opts);
    }
    const id = opts.jobId ?? randomBytes(8).toString('hex');
    const existing = this.jobs.get(id);
    if (existing) return existing.job as MemJob<T>; // mismo comportamiento que BullMQ: jobId duplicado = no-op
    const job = this.makeJob(name, data, { ...opts, jobId: id });
    this.jobs.set(id, { job });
    this.schedule(job, opts.delay ?? 0);
    return job;
  }

  private makeJob<T>(name: string, data: T, opts: MemJobOpts): MemJob<T> {
    const id = opts.jobId ?? randomBytes(8).toString('hex');
    const queue = this;
    return {
      id,
      name,
      data,
      opts,
      attemptsMade: 0,
      async remove() {
        const e = queue.jobs.get(id);
        if (e?.timer) clearTimeout(e.timer);
        queue.jobs.delete(id);
      },
    };
  }

  private schedule(job: MemJob, delay: number): void {
    const entry = this.jobs.get(job.id);
    if (!entry) return;
    entry.timer = setTimeout(() => void this.run(job), Math.max(0, delay));
  }

  private async run(job: MemJob): Promise<void> {
    if (!this.jobs.has(job.id)) return; // removido mientras esperaba
    if (!this.processor) {
      this.schedule(job, 500); // el worker todavía no se registró
      return;
    }
    try {
      await this.processor(job);
      this.jobs.delete(job.id);
    } catch (err) {
      job.attemptsMade += 1;
      const attempts = job.opts.attempts ?? 1;
      const e = err instanceof Error ? err : new Error(String(err));
      if (job.attemptsMade < attempts) {
        const base = typeof job.opts.backoff === 'number' ? job.opts.backoff : (job.opts.backoff?.delay ?? 2_000);
        this.schedule(job, base * 2 ** (job.attemptsMade - 1));
      } else {
        this.jobs.delete(job.id);
        for (const l of this.failedListeners) l(job, e);
        logger.warn({ queue: this.name, job: job.name, id: job.id, err: e.message }, 'memory-queue: job failed');
      }
    }
  }

  async getJob(id: string): Promise<MemJob | undefined> {
    return this.jobs.get(id)?.job;
  }

  process(fn: Processor): void {
    this.processor = fn;
  }

  onFailed(fn: (job: MemJob, err: Error) => void): void {
    this.failedListeners.push(fn);
  }

  /** Cantidad de jobs pendientes (diagnóstico/tests). */
  size(): number {
    return this.jobs.size;
  }

  async close(): Promise<void> {
    for (const e of this.jobs.values()) if (e.timer) clearTimeout(e.timer);
    for (const i of this.intervals) clearInterval(i);
    this.jobs.clear();
    this.intervals = [];
  }
}

const registry = new Map<string, MemoryQueue>();

export function memoryQueue(name: string): MemoryQueue {
  let q = registry.get(name);
  if (!q) {
    q = new MemoryQueue(name);
    registry.set(name, q);
  }
  return q;
}

export async function closeMemoryQueues(): Promise<void> {
  await Promise.all([...registry.values()].map((q) => q.close()));
  registry.clear();
}
