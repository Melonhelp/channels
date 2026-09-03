/**
 * `/v1/customers` — los clientes finales (tenants) que este proyecto referenció
 * alguna vez. `ref` es TU id (`external_customer_id`): es la clave con la que se
 * consulta todo acá.
 */
import { Router } from 'express';
import { z } from 'zod';

import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { pagination, wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

const PatchSchema = z.object({ name: z.string().min(1).max(200) });

interface CustomerRow {
  externalRef: string;
  createdAt: Date;
  tenant: { id: string; name: string; slug: string; createdAt: Date };
}

function customerView(row: CustomerRow, connections: number) {
  return {
    id: row.tenant.id,
    ref: row.externalRef,
    name: row.tenant.name,
    slug: row.tenant.slug,
    connections,
    createdAt: row.tenant.createdAt,
  };
}

/** Conexiones ruteadas a este proyecto, por tenant. */
async function connectionCounts(subscriberId: string, tenantIds: string[]): Promise<Map<string, number>> {
  if (tenantIds.length === 0) return new Map();
  const rows = await prisma.connection.groupBy({
    by: ['tenantId'],
    _count: { _all: true },
    where: { tenantId: { in: tenantIds }, routes: { some: { subscriberId, active: true } } },
  });
  return new Map(rows.map((r) => [r.tenantId, r._count._all]));
}

export function v1CustomersRoutes(): Router {
  const router = Router();

  // GET /v1/customers?limit=&cursor=
  router.get(
    '/customers',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const { limit, cursor } = pagination(req, 50, 200);
      const refs = await prisma.tenantRef.findMany({
        where: { subscriberId: sub.id },
        include: { tenant: true },
        orderBy: { createdAt: 'desc' },
        take: limit,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      const counts = await connectionCounts(
        sub.id,
        refs.map((r) => r.tenantId),
      );
      const last = refs.length === limit ? refs[refs.length - 1] : undefined;
      res.json({
        customers: refs.map((r) => customerView(r, counts.get(r.tenantId) ?? 0)),
        nextCursor: last ? last.id : null,
      });
    }),
  );

  // GET /v1/customers/:ref
  router.get(
    '/customers/:ref',
    wrap(async (req, res) => {
      const { row, count } = await requireCustomer(req);
      res.json({ customer: customerView(row, count) });
    }),
  );

  // PATCH /v1/customers/:ref { name }
  router.patch(
    '/customers/:ref',
    wrap(async (req, res) => {
      const { row, count } = await requireCustomer(req);
      const body = PatchSchema.parse(req.body);
      const tenant = await prisma.tenant.update({ where: { id: row.tenant.id }, data: { name: body.name } });
      res.json({ customer: customerView({ ...row, tenant }, count) });
    }),
  );

  return router;
}

async function requireCustomer(req: Parameters<typeof subscriberOf>[0]): Promise<{ row: CustomerRow; count: number }> {
  const sub = subscriberOf(req);
  const ref = (req.params as Record<string, string | undefined>).ref ?? '';
  const row = await prisma.tenantRef.findUnique({
    where: { subscriberId_externalRef: { subscriberId: sub.id, externalRef: ref } },
    include: { tenant: true },
  });
  if (!row) throw new AppError('NOT_FOUND', 'customer_not_found');
  const counts = await connectionCounts(sub.id, [row.tenantId]);
  return { row, count: counts.get(row.tenantId) ?? 0 };
}
