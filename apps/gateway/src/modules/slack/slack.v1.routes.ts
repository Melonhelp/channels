/**
 * API pública de Slack (`/v1/slack`, montada después de requireSubscriber).
 *
 *   POST /v1/slack/setup-links            → link de onboarding hospedado
 *   GET  /v1/slack/connections/:id/channels → conversations.list del workspace
 */
import type { Connection, ProviderKey } from '@prisma/client';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';

import { resolveTenant } from '../../core/tenants.service';
import { createSetupSession } from '../../core/setup.service';
import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

import { conversationsList } from './client';
import { botTokenOf } from './provider';

const SetupLinkSchema = z.object({
  tenantRef: z.string().min(1),
  tenantName: z.string().optional(),
  returnUrl: z.string().url().optional(),
  failureUrl: z.string().url().optional(),
  theme: z.record(z.unknown()).optional(),
  language: z.enum(['es', 'en', 'pt']).optional(),
});

/**
 * Conexión del provider pedido que además tenga Route activa hacia el
 * suscriptor que llama. Sin ruta = no existe (404), nunca 403 con info de otro.
 */
export async function requireRoutedConnection(
  req: Request,
  id: string,
  provider: ProviderKey,
): Promise<Connection> {
  const subscriber = subscriberOf(req);
  const conn = await prisma.connection.findFirst({
    where: { id, provider, routes: { some: { subscriberId: subscriber.id, active: true } } },
  });
  if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
  return conn;
}

async function createSetupLink(req: Request, res: Response): Promise<void> {
  const subscriber = subscriberOf(req);
  const input = SetupLinkSchema.parse(req.body ?? {});
  const tenant = await resolveTenant(subscriber.id, input.tenantRef, input.tenantName);
  const session = await createSetupSession({
    subscriberId: subscriber.id,
    tenantId: tenant.id,
    channel: 'SLACK',
    provider: 'SLACK',
    returnUrl: input.returnUrl ?? null,
    failureUrl: input.failureUrl ?? null,
    ...(input.theme ? { theme: input.theme } : {}),
    language: input.language ?? null,
  });
  res.status(201).json({ setupId: session.id, url: session.url, expiresAt: session.expiresAt });
}

async function listChannels(req: Request, res: Response): Promise<void> {
  const conn = await requireRoutedConnection(req, String(req.params.id), 'SLACK');
  const channels = await conversationsList(botTokenOf(conn));
  res.json({ channels });
}

export function slackV1Routes(): Router {
  const router = Router();
  router.post('/setup-links', wrap(createSetupLink));
  router.get('/connections/:id/channels', wrap(listChannels));
  return router;
}
