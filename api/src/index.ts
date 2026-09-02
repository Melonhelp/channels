import { loadEnv } from './config/env';
import { createApp } from './server';
import { logger } from './shared/logger';

process.on('unhandledRejection', (reason) => logger.error({ reason }, 'unhandledRejection'));
process.on('uncaughtException', (err) => logger.error({ err }, 'uncaughtException'));

const env = loadEnv();
const app = createApp();

app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, publicUrl: env.PUBLIC_URL }, 'Melonhelp Channels API listening');
  if (env.WORKER_INLINE) {
    // Dev: el worker corre en el mismo proceso. En prod va en su propio contenedor.
    void import('./worker')
      .then((m) => m.startWorkers())
      .catch((err: unknown) => logger.error({ err }, 'inline worker failed'));
  }
});
