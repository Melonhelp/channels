/** /admin/deliveries — outbox: inspección, reintento manual y replay por rango. */
import type { DeliveryStatus, Prisma } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';

import { replayDeliveries, retryDelivery } from '../../jobs/handlers/deliver.handler';
import { AppError } from '../../shared/errors';
import { pagination, queryString, wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

import { writeAudit } from './admin.audit';

const STATUSES: DeliveryStatus[] = ['PENDING', 'DELIVERED', 'FAILED', 'DEAD'];

const ReplaySchema = z.object({
  since: z.string().datetime(),
  until: z.string().datetime().optional(),
  subscriberId: z.string().optional(),
  connectionId: z.string().optional(),
});

/** El connectionId no es columna: viaja dentro del payload del evento. */
function connectionIdOf(payload: Prisma.JsonValue | null): string | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const conn = (payload as Prisma.JsonObject).connection;
  if (!conn || typeof conn !== 'object' || Array.isArray(conn)) return null;
  const id = (conn as Prisma.JsonObject).id;
  return typeof id === 'string' ? id : null;
}

export function adminDeliveriesRoutes(): Router {
  const router = Router();

  router.get(
    '/deliveries',
    wrap(async (req, res) => {
      const { limit, cursor } = pagination(req, 50, 200);
      const statusParam = queryString(req, 'status')?.toUpperCase() as DeliveryStatus | undefined;
      if (statusParam && !STATUSES.includes(statusParam)) throw new AppError('BAD_REQUEST', 'invalid_status');
      const subscriberId = queryString(req, 'subscriberId');
      const connectionId = queryString(req, 'connectionId');

      const deliveries = await prisma.delivery.findMany({
        where: {
          ...(statusParam ? { status: statusParam } : {}),
          ...(subscriberId ? { subscriberId } : {}),
          ...(connectionId
            ? { OR: [{ route: { connectionId } }, { message: { connectionId } }] }
            : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        include: { subscriber: { select: { name: true } } },
      });

      const last = deliveries.length === limit ? deliveries[deliveries.length - 1] : undefined;
      res.json({
        deliveries: deliveries.map((d) => ({
          id: d.id,
          eventType: d.eventType,
          status: d.status,
          attempts: d.attempts,
          subscriberId: d.subscriberId,
          subscriberName: d.subscriber.name,
          connectionId: connectionIdOf(d.payload),
          lastError: d.lastError,
          responseStatus: d.responseStatus,
          nextRetryAt: d.nextRetryAt,
          deliveredAt: d.deliveredAt,
          createdAt: d.createdAt,
        })),
        nextCursor: last ? last.id : null,
      });
    }),
  );

  router.get(
    '/deliveries/:id',
    wrap(async (req, res) => {
      const delivery = await prisma.delivery.findUnique({
        where: { id: req.params.id ?? '' },
        include: { subscriber: { select: { name: true } } },
      });
      if (!delivery) throw new AppError('NOT_FOUND', 'delivery_not_found');
      res.json({
        delivery: {
          id: delivery.id,
          eventType: delivery.eventType,
          status: delivery.status,
          attempts: delivery.attempts,
          subscriberId: delivery.subscriberId,
          subscriberName: delivery.subscriber.name,
          connectionId: connectionIdOf(delivery.payload),
          messageId: delivery.messageId,
          routeId: delivery.routeId,
          lastError: delivery.lastError,
          responseStatus: delivery.responseStatus,
          nextRetryAt: delivery.nextRetryAt,
          deliveredAt: delivery.deliveredAt,
          createdAt: delivery.createdAt,
          payload: delivery.payload,
        },
      });
    }),
  );

  router.post(
    '/deliveries/:id/retry',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      const delivery = await retryDelivery(id);
      await writeAudit(req, 'delivery.retry', id);
      res.json({ delivery });
    }),
  );

  router.post(
    '/deliveries/replay',
    wrap(async (req, res) => {
      const body = ReplaySchema.parse(req.body);
      const count = await replayDeliveries({
        since: new Date(body.since),
        ...(body.until ? { until: new Date(body.until) } : {}),
        ...(body.subscriberId ? { subscriberId: body.subscriberId } : {}),
        ...(body.connectionId ? { connectionId: body.connectionId } : {}),
      });
      await writeAudit(req, 'delivery.replay', null, { ...body, count });
      res.json({ count });
    }),
  );

  return router;
}
