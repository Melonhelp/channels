/** /admin/tenants — clientes finales, sus referencias por producto y conexiones. */
import { Router } from 'express';
import { z } from 'zod';

import { publicConnection } from '../../core/connections.service';
import { linkTenant } from '../../core/tenants.service';
import { AppError } from '../../shared/errors';
import { queryString, wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

import { writeAudit } from './admin.audit';

const LinkRefSchema = z.object({
  subscriberId: z.string().min(1),
  externalRef: z.string().min(1).max(200),
});

interface TenantWithRels {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  refs: { subscriberId: string; externalRef: string; subscriber: { name: string; kind: string } }[];
  _count: { connections: number };
}

function tenantView(t: TenantWithRels) {
  return {
    id: t.id,
    name: t.name,
    slug: t.slug,
    createdAt: t.createdAt,
    refs: t.refs.map((r) => ({
      subscriberId: r.subscriberId,
      subscriberName: r.subscriber.name,
      subscriberKind: r.subscriber.kind,
      externalRef: r.externalRef,
    })),
    counts: { connections: t._count.connections },
  };
}

const INCLUDE = {
  refs: { include: { subscriber: { select: { name: true, kind: true } } } },
  _count: { select: { connections: true } },
} as const;

export function adminTenantsRoutes(): Router {
  const router = Router();

  router.get(
    '/tenants',
    wrap(async (req, res) => {
      const q = queryString(req, 'q')?.trim();
      const tenants = await prisma.tenant.findMany({
        where: q ? { OR: [{ name: { contains: q } }, { slug: { contains: q } }, { id: q }] } : {},
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: INCLUDE,
      });
      res.json({ tenants: tenants.map(tenantView) });
    }),
  );

  router.get(
    '/tenants/:id',
    wrap(async (req, res) => {
      const tenant = await prisma.tenant.findUnique({ where: { id: req.params.id ?? '' }, include: INCLUDE });
      if (!tenant) throw new AppError('NOT_FOUND', 'tenant_not_found');
      const connections = await prisma.connection.findMany({
        where: { tenantId: tenant.id },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ tenant: tenantView(tenant), connections: connections.map(publicConnection) });
    }),
  );

  router.post(
    '/tenants/:id/refs',
    wrap(async (req, res) => {
      const tenantId = req.params.id ?? '';
      const body = LinkRefSchema.parse(req.body);
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { id: true } });
      if (!tenant) throw new AppError('NOT_FOUND', 'tenant_not_found');
      const sub = await prisma.subscriber.findUnique({ where: { id: body.subscriberId }, select: { id: true } });
      if (!sub) throw new AppError('NOT_FOUND', 'subscriber_not_found');

      await linkTenant(body.subscriberId, tenantId, body.externalRef);
      await writeAudit(req, 'tenant.link_ref', tenantId, body);
      res.json({ ok: true });
    }),
  );

  return router;
}
