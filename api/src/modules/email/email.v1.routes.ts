/**
 * API pública de email (`/v1/email`, montada después de requireSubscriber).
 *
 *   POST /v1/email/addresses   { tenantRef, tenantName?, localPart? } → connection
 *   GET  /v1/email/addresses?tenantRef=  → direcciones ruteadas a este suscriptor
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';

import { publicConnection } from '../../core/connections.service';
import { requireTenant, resolveTenant } from '../../core/tenants.service';
import { subscriberOf } from '../../middleware/service-auth';
import { wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

import { createEmailConnection } from './service';

const CreateAddressSchema = z.object({
  tenantRef: z.string().min(1),
  tenantName: z.string().optional(),
  localPart: z.string().min(1).max(64).optional(),
});

async function createAddress(req: Request, res: Response): Promise<void> {
  const subscriber = subscriberOf(req);
  const input = CreateAddressSchema.parse(req.body ?? {});
  const tenant = await resolveTenant(subscriber.id, input.tenantRef, input.tenantName);

  const connection = await createEmailConnection({
    tenantId: tenant.id,
    subscriberId: subscriber.id,
    tenantName: input.tenantName ?? tenant.name,
    ...(input.localPart ? { localPart: input.localPart } : {}),
  });

  res.status(201).json({ connection: publicConnection(connection) });
}

async function listAddresses(req: Request, res: Response): Promise<void> {
  const subscriber = subscriberOf(req);
  const tenantRef = typeof req.query.tenantRef === 'string' ? req.query.tenantRef : undefined;
  const tenant = tenantRef ? await requireTenant(subscriber.id, tenantRef) : null;

  const connections = await prisma.connection.findMany({
    where: {
      channel: 'EMAIL',
      ...(tenant ? { tenantId: tenant.id } : {}),
      routes: { some: { subscriberId: subscriber.id, active: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  res.json({ addresses: connections.map(publicConnection) });
}

export function emailV1Routes(): Router {
  const router = Router();
  router.post('/addresses', wrap(createAddress));
  router.get('/addresses', wrap(listAddresses));
  return router;
}
