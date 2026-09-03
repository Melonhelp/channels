import type { ConnectionOptions } from 'bullmq';

import { loadEnv } from '../config/env';

/** Opciones de conexión de BullMQ (Redis). maxRetriesPerRequest: null es requisito de BullMQ. */
export function bullConnection(): ConnectionOptions {
  const url = new URL(loadEnv().REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}
