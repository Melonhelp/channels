/**
 * /v1/events — auditoría de lo que Channels le entregó (o intentó entregar) a
 * este suscriptor, y re-entrega de un rango.
 */
import { Router } from 'express';
import { z } from 'zod';

import { buildEnvelope, replayDeliveries } from '../../jobs/handlers/deliver.handler';
import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { pagination, queryString, wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

const ReplaySchema = z.object({
  since: z.string().datetime(),
  until: z.string().datetime().optional(),
  connectionId: z.string().optional(),
});

function parseDate(value: string | undefined, field: string): Date | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new AppError('BAD_REQUEST', 'invalid_date', { field });
  return d;
}

export function v1EventsRoutes(): Router {
  const router = Router();

  // GET /v1/events?since=&type=&connectionId=&limit=&cursor=
  router.get(
    '/events',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const { limit, cursor } = pagination(req, 50, 200);
      const since = parseDate(queryString(req, 'since'), 'since');
      const type = queryString(req, 'type');
      const connectionId = queryString(req, 'connectionId');

      const deliveries = await prisma.delivery.findMany({
        where: {
          subscriberId: sub.id,
          ...(since ? { createdAt: { gte: since } } : {}),
          ...(type ? { eventType: type } : {}),
          ...(connectionId
            ? { OR: [{ route: { connectionId } }, { message: { connectionId } }] }
            : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });

      const last = deliveries.length === limit ? deliveries[deliveries.length - 1] : undefined;
      res.json({
        // `payload` es el envelope EXACTO que se entregó (Standard Webhooks).
        events: deliveries.map((d) => ({
          id: d.id,
          eventType: d.eventType,
          status: d.status,
          attempts: d.attempts,
          version: d.version,
          lastError: d.lastError,
          responseStatus: d.responseStatus,
          nextRetryAt: d.nextRetryAt,
          createdAt: d.createdAt,
          deliveredAt: d.deliveredAt,
          payload: buildEnvelope({
            id: d.id,
            eventType: d.eventType,
            payload: d.payload,
            version: d.version,
            createdAt: d.createdAt,
          }),
        })),
        nextCursor: last ? last.id : null,
      });
    }),
  );

  // POST /v1/events/replay
  router.post(
    '/events/replay',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const body = ReplaySchema.parse(req.body);
      const count = await replayDeliveries({
        since: new Date(body.since),
        ...(body.until ? { until: new Date(body.until) } : {}),
        subscriberId: sub.id,
        ...(body.connectionId ? { connectionId: body.connectionId } : {}),
      });
      res.json({ count });
    }),
  );

  return router;
}
