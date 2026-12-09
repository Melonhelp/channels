/**
 * Telemetría en la consola (detrás de requirePlatformAdmin):
 *
 *   GET  /admin/telemetry            — si está encendida, adónde va y el reporte exacto
 *   POST /admin/telemetry/subscribe  — registro voluntario para avisos de seguridad
 */
import { Router } from 'express';
import { z } from 'zod';

import { loadEnv } from '../../config/env';
import { AppError } from '../../shared/errors';
import { wrap } from '../../shared/http';
import { writeAudit } from '../admin/admin.audit';

import { buildReport, subscribeToSecurityUpdates } from './telemetry';

const SubscribeSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254) });

export function telemetryRoutes(): Router {
  const router = Router();

  router.get(
    '/telemetry',
    wrap(async (_req, res) => {
      const env = loadEnv();
      res.json({
        enabled: env.telemetry,
        endpoint: `${env.TELEMETRY_URL}/v1/ping`,
        report: await buildReport(),
      });
    }),
  );

  router.post(
    '/telemetry/subscribe',
    wrap(async (req, res) => {
      const parsed = SubscribeSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError('BAD_REQUEST', 'invalid_email');
      const ok = await subscribeToSecurityUpdates(parsed.data.email);
      if (!ok) {
        res.status(502).json({ error: 'telemetry_unreachable' });
        return;
      }
      await writeAudit(req, 'security_updates.subscribe', null, { email: parsed.data.email });
      res.json({ ok: true });
    }),
  );

  return router;
}
