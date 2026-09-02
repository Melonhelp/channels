/** Liveness + estado de los providers registrados. Sin auth. */
import { Router } from 'express';

import { listProviders } from '../../core/providers/registry';
import { wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

function providerEnabled(check: () => boolean): boolean {
  try {
    return check();
  } catch {
    return false;
  }
}

export function healthRoutes(): Router {
  const router = Router();

  router.get(
    '/',
    wrap(async (_req, res) => {
      let db = false;
      try {
        await prisma.$queryRaw`SELECT 1`;
        db = true;
      } catch {
        db = false;
      }
      res.json({
        ok: true,
        service: 'channels',
        providers: listProviders().map((p) => ({ key: p.key, enabled: providerEnabled(() => p.enabled()) })),
        db,
        time: new Date().toISOString(),
      });
    }),
  );

  return router;
}
