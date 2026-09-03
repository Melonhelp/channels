import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import 'express-async-errors';
import helmet from 'helmet';
import pinoHttp from 'pino-http';

import { loadEnv } from './config/env';
import { registerAllProviders } from './core/providers';
import { mountRoutes } from './routes';
import { AppError } from './shared/errors';
import { logger } from './shared/logger';

export function createApp(): express.Express {
  const env = loadEnv();
  registerAllProviders();

  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet({ contentSecurityPolicy: false }));

  // verify: guarda el body crudo — los webhooks validan HMAC sobre los bytes originales.
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  // Slack manda slash commands / interactividad como form-urlencoded.
  app.use(
    express.urlencoded({
      extended: false,
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(cookieParser());

  const allow = new Set([env.APP_URL, ...(env.isProd ? [] : ['http://localhost:3200', 'http://localhost:3000'])]);
  app.use(
    cors({
      origin(origin, cb) {
        if (!origin || allow.has(origin)) return cb(null, true);
        return cb(null, false);
      },
      credentials: true,
    }),
  );

  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/health' },
      serializers: {
        req: (req: { method: string; url: string }) => `${req.method} ${req.url}`,
        res: (res: { statusCode: number }) => res.statusCode,
      },
    }),
  );

  mountRoutes(app);

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof AppError) {
      // `detail` se expone también aplanado (ej. `window` en 422 window_expired) — el contrato
      // público lo documenta al tope del body; `detail` queda por compatibilidad.
      const flat = err.detail && typeof err.detail === 'object' && !Array.isArray(err.detail) ? (err.detail as Record<string, unknown>) : {};
      res.status(err.status).json({ error: err.message, ...flat, ...(err.detail !== undefined ? { detail: err.detail } : {}) });
      return;
    }
    if (err && typeof err === 'object' && 'issues' in err) {
      res.status(400).json({ error: 'invalid_input', detail: (err as { issues: unknown }).issues });
      return;
    }
    logger.error({ err }, 'unhandled route error');
    if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
  });

  return app;
}
