/**
 * /v1/connections/* y /v1/routes/* — gestión de conexiones y ruteo desde el
 * producto. Todo filtrado por las Routes del suscriptor autenticado.
 */
import { Router } from 'express';
import { z } from 'zod';

import {
  disconnectConnection,
  ensureRoute,
  publicConnection,
  removeConnection,
  runConnectionHealth,
} from '../../core/connections.service';
import { listMessagesForConnection, publicContact } from '../../core/messages.service';
import { findProvider } from '../../core/providers/registry';
import { channelKindFromSlug } from '../../core/types';
import { requireTenant } from '../../core/tenants.service';
import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { pagination, queryString, wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

import { requireRoutedConnection, routedTo } from './v1.access';

const PatchConnectionSchema = z.object({
  displayName: z.string().max(200).nullable().optional(),
  settings: z.record(z.unknown()).optional(),
});

const CreateRouteSchema = z.object({
  connectionId: z.string().min(1),
  debounceSeconds: z.number().int().min(0).max(3600).optional(),
  webhookUrl: z.string().url().nullable().optional(),
  /** Filtro por tipo de evento (`message.*` admite comodín). Vacío = todos. */
  events: z.array(z.string().min(1).max(80)).max(50).optional(),
});

export function v1ConnectionsRoutes(): Router {
  const router = Router();

  // GET /v1/connections?customer=<ref>&channel=   (alias histórico: tenantRef)
  router.get(
    '/connections',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const tenantRef = queryString(req, 'customer') ?? queryString(req, 'tenantRef');
      const channelSlugParam = queryString(req, 'channel');
      const channel = channelSlugParam ? channelKindFromSlug(channelSlugParam) : null;
      if (channelSlugParam && !channel) throw new AppError('BAD_REQUEST', 'invalid_channel');

      const tenant = tenantRef ? await requireTenant(sub.id, tenantRef) : null;
      const connections = await prisma.connection.findMany({
        where: {
          ...routedTo(sub.id),
          ...(tenant ? { tenantId: tenant.id } : {}),
          ...(channel ? { channel } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      res.json({ connections: connections.map(publicConnection) });
    }),
  );

  // GET /v1/connections/:id
  router.get(
    '/connections/:id',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(sub.id, req.params.id ?? '');
      const provider = findProvider(conn.provider);
      let health: Record<string, unknown> = {};
      if (provider?.health) {
        try {
          health = await provider.health(conn);
        } catch (err) {
          health = { error: err instanceof Error ? err.message : String(err) };
        }
      }
      res.json({ connection: publicConnection(conn), health });
    }),
  );

  // POST /v1/connections/:id/health — corre el diagnóstico y lo persiste.
  router.post(
    '/connections/:id/health',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(sub.id, req.params.id ?? '');
      const health = await runConnectionHealth(conn.id);
      res.json({ health });
    }),
  );

  router.post(
    '/connections/:id/disconnect',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(sub.id, req.params.id ?? '');
      const updated = await disconnectConnection(conn.id, 'subscriber_request');
      res.json({ connection: publicConnection(updated) });
    }),
  );

  router.post(
    '/connections/:id/remove',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(sub.id, req.params.id ?? '');
      await removeConnection(conn.id);
      res.json({ ok: true });
    }),
  );

  router.post(
    '/connections/:id/resubscribe',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(sub.id, req.params.id ?? '');
      const provider = findProvider(conn.provider);
      if (!provider?.resubscribe) throw new AppError('UNPROCESSABLE', 'resubscribe_not_supported');
      await provider.resubscribe(conn);
      const fresh = await prisma.connection.findUnique({ where: { id: conn.id } });
      res.json({ connection: publicConnection(fresh ?? conn) });
    }),
  );

  // PATCH /v1/connections/:id
  router.patch(
    '/connections/:id',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(sub.id, req.params.id ?? '');
      const body = PatchConnectionSchema.parse(req.body);
      const updated = await prisma.connection.update({
        where: { id: conn.id },
        data: {
          ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
          ...(body.settings !== undefined ? { settings: body.settings as object } : {}),
        },
      });
      res.json({ connection: publicConnection(updated) });
    }),
  );

  // GET /v1/connections/:id/contacts
  router.get(
    '/connections/:id/contacts',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(sub.id, req.params.id ?? '');
      const { limit, cursor } = pagination(req, 50, 200);
      const contacts = await prisma.contact.findMany({
        where: { connectionId: conn.id },
        orderBy: { createdAt: 'desc' },
        take: limit,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      const now = new Date();
      const last = contacts.length === limit ? contacts[contacts.length - 1] : undefined;
      res.json({
        contacts: contacts.map((c) => publicContact(c, conn, now)),
        nextCursor: last ? last.id : null,
      });
    }),
  );

  // GET /v1/connections/:id/contacts/:peerId
  router.get(
    '/connections/:id/contacts/:peerId',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(sub.id, req.params.id ?? '');
      const contact = await prisma.contact.findUnique({
        where: { connectionId_peerId: { connectionId: conn.id, peerId: req.params.peerId ?? '' } },
      });
      if (!contact) throw new AppError('NOT_FOUND', 'contact_not_found');
      const view = publicContact(contact, conn);
      res.json({ contact: view, window: view.window });
    }),
  );

  // GET /v1/connections/:id/messages
  router.get(
    '/connections/:id/messages',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(sub.id, req.params.id ?? '');
      const { limit, cursor } = pagination(req, 50, 200);
      const peerId = queryString(req, 'peerId');
      const result = await listMessagesForConnection(conn.id, {
        limit,
        ...(cursor ? { cursor } : {}),
        ...(peerId ? { peerId } : {}),
      });
      res.json(result);
    }),
  );

  // POST /v1/routes — alta de ruteo sobre una conexión del tenant del suscriptor.
  router.post(
    '/routes',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const body = CreateRouteSchema.parse(req.body);
      const conn = await prisma.connection.findUnique({ where: { id: body.connectionId } });
      if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
      const ref = await prisma.tenantRef.findUnique({
        where: { subscriberId_tenantId: { subscriberId: sub.id, tenantId: conn.tenantId } },
        select: { id: true },
      });
      if (!ref) throw new AppError('NOT_FOUND', 'connection_not_found');

      const existing = await prisma.route.findUnique({
        where: { connectionId_subscriberId: { connectionId: conn.id, subscriberId: sub.id } },
        select: { config: true },
      });
      const previous = (existing?.config as Record<string, unknown> | null) ?? {};
      const config: Record<string, unknown> = { ...previous };
      if (body.debounceSeconds !== undefined) config.debounceSeconds = body.debounceSeconds;
      if (body.events !== undefined) config.events = body.events;

      await ensureRoute(conn.id, sub.id, {
        active: true,
        ...(body.webhookUrl !== undefined ? { webhookUrl: body.webhookUrl } : {}),
        ...(Object.keys(config).length > 0 ? { config } : {}),
      });
      const route = await prisma.route.findUnique({
        where: { connectionId_subscriberId: { connectionId: conn.id, subscriberId: sub.id } },
      });
      res.status(201).json({ route });
    }),
  );

  // DELETE /v1/routes/:connectionId — baja lógica.
  router.delete(
    '/routes/:connectionId',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const route = await prisma.route.findUnique({
        where: { connectionId_subscriberId: { connectionId: req.params.connectionId ?? '', subscriberId: sub.id } },
      });
      if (!route) throw new AppError('NOT_FOUND', 'route_not_found');
      await prisma.route.update({ where: { id: route.id }, data: { active: false } });
      res.json({ ok: true });
    }),
  );

  return router;
}
