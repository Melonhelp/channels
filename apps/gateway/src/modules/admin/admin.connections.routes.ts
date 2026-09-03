/** /admin/connections y /admin/messages — inventario y operación de conexiones. */
import type { ChannelKind, Connection, ConnectionStatus, Route, Subscriber } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';

import {
  disconnectConnection,
  ensureRoute,
  publicConnection,
  removeConnection,
  setConnectionStatus,
} from '../../core/connections.service';
import { listMessagesForConnection, publicContact, publicOutbound, sendMessage } from '../../core/messages.service';
import { findProvider } from '../../core/providers/registry';
import { channelKindFromSlug } from '../../core/types';
import { AppError } from '../../shared/errors';
import { queryString, wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

import { actorOf, writeAudit } from './admin.audit';

const STATUSES: ConnectionStatus[] = ['PENDING', 'ACTIVE', 'EXPIRED', 'DISCONNECTED', 'ERROR'];

const PatchSchema = z.object({
  displayName: z.string().max(200).nullable().optional(),
  settings: z.record(z.unknown()).optional(),
  status: z.enum(['PENDING', 'ACTIVE', 'EXPIRED', 'DISCONNECTED', 'ERROR']).optional(),
});

const PutRoutesSchema = z.object({
  routes: z.array(
    z.object({
      subscriberId: z.string().min(1),
      active: z.boolean(),
      debounceSeconds: z.number().int().min(0).max(3600).optional(),
      webhookUrl: z.string().url().nullable().optional(),
    }),
  ),
});

const SendSchema = z.object({
  connectionId: z.string().min(1),
  to: z.string().min(1),
  text: z.string().min(1).max(20_000),
});

type RouteWithSub = Route & { subscriber: Pick<Subscriber, 'name' | 'kind'> };

function routeView(r: RouteWithSub) {
  return {
    id: r.id,
    subscriberId: r.subscriberId,
    subscriberName: r.subscriber.name,
    subscriberKind: r.subscriber.kind,
    active: r.active,
    config: r.config ?? {},
    webhookUrl: r.webhookUrl,
  };
}

async function loadRoutes(connectionId: string) {
  const routes = await prisma.route.findMany({
    where: { connectionId },
    include: { subscriber: { select: { name: true, kind: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return routes.map(routeView);
}

async function requireConnection(id: string): Promise<Connection> {
  const conn = await prisma.connection.findUnique({ where: { id } });
  if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
  return conn;
}

export function adminConnectionsRoutes(): Router {
  const router = Router();

  // GET /admin/connections?channel=&status=&tenantId=&q=
  router.get(
    '/connections',
    wrap(async (req, res) => {
      const channelParam = queryString(req, 'channel');
      const statusParam = queryString(req, 'status');
      const tenantId = queryString(req, 'tenantId');
      const subscriberId = queryString(req, 'subscriberId');
      const q = queryString(req, 'q')?.trim();

      let channel: ChannelKind | null = null;
      if (channelParam) {
        channel = channelKindFromSlug(channelParam);
        if (!channel) throw new AppError('BAD_REQUEST', 'invalid_channel');
      }
      let status: ConnectionStatus | undefined;
      if (statusParam) {
        const upper = statusParam.toUpperCase() as ConnectionStatus;
        if (!STATUSES.includes(upper)) throw new AppError('BAD_REQUEST', 'invalid_status');
        status = upper;
      }

      const connections = await prisma.connection.findMany({
        where: {
          ...(channel ? { channel } : {}),
          ...(status ? { status } : {}),
          ...(tenantId ? { tenantId } : {}),
          ...(subscriberId ? { routes: { some: { subscriberId } } } : {}),
          ...(q
            ? {
                OR: [
                  { externalId: { contains: q } },
                  { displayName: { contains: q } },
                  { tenant: { name: { contains: q } } },
                ],
              }
            : {}),
        },
        orderBy: { updatedAt: 'desc' },
        take: 200,
        include: {
          tenant: { select: { name: true } },
          routes: { include: { subscriber: { select: { name: true, kind: true } } } },
        },
      });

      res.json({
        connections: connections.map((c) => ({
          ...publicConnection(c),
          tenantName: c.tenant.name,
          routes: c.routes.map(routeView),
        })),
      });
    }),
  );

  // GET /admin/connections/:id
  router.get(
    '/connections/:id',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      const conn = await prisma.connection.findUnique({
        where: { id },
        include: {
          tenant: { select: { id: true, name: true, slug: true } },
          routes: { include: { subscriber: { select: { name: true, kind: true } } } },
        },
      });
      if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');

      const contacts = await prisma.contact.findMany({
        where: { connectionId: id },
        orderBy: { updatedAt: 'desc' },
        take: 20,
      });
      const { messages } = await listMessagesForConnection(id, { limit: 50 });

      let health: Record<string, unknown> = {};
      const provider = findProvider(conn.provider);
      if (provider?.health) {
        try {
          health = await provider.health(conn);
        } catch (err) {
          health = { error: err instanceof Error ? err.message : String(err) };
        }
      }

      const now = new Date();
      res.json({
        connection: {
          ...publicConnection(conn),
          tenant: conn.tenant,
          routes: conn.routes.map(routeView),
        },
        contacts: contacts.map((c) => publicContact(c, conn, now)),
        messages,
        health,
      });
    }),
  );

  router.post(
    '/connections/:id/disconnect',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireConnection(id);
      const conn = await disconnectConnection(id, 'admin');
      await writeAudit(req, 'connection.disconnect', id);
      res.json({ connection: publicConnection(conn) });
    }),
  );

  router.post(
    '/connections/:id/remove',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireConnection(id);
      await removeConnection(id);
      await writeAudit(req, 'connection.remove', id);
      res.json({ ok: true });
    }),
  );

  router.post(
    '/connections/:id/resubscribe',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      const conn = await requireConnection(id);
      const provider = findProvider(conn.provider);
      if (!provider?.resubscribe) throw new AppError('UNPROCESSABLE', 'resubscribe_not_supported');
      await provider.resubscribe(conn);
      await writeAudit(req, 'connection.resubscribe', id);
      const fresh = await prisma.connection.findUnique({ where: { id } });
      res.json({ connection: publicConnection(fresh ?? conn) });
    }),
  );

  router.post(
    '/connections/:id/activate',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireConnection(id);
      const conn = await setConnectionStatus(id, 'ACTIVE', 'admin');
      await writeAudit(req, 'connection.activate', id);
      res.json({ connection: publicConnection(conn) });
    }),
  );

  router.patch(
    '/connections/:id',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireConnection(id);
      const body = PatchSchema.parse(req.body);
      let conn = await prisma.connection.update({
        where: { id },
        data: {
          ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
          ...(body.settings !== undefined ? { settings: body.settings as object } : {}),
        },
      });
      // El estado va por setConnectionStatus para que emita connection.updated.
      if (body.status && body.status !== conn.status) conn = await setConnectionStatus(id, body.status, 'admin');
      await writeAudit(req, 'connection.update', id, body);
      res.json({ connection: publicConnection(conn) });
    }),
  );

  router.get(
    '/connections/:id/routes',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireConnection(id);
      res.json({ routes: await loadRoutes(id) });
    }),
  );

  /** Reemplaza el set completo: lo que no viene en la lista queda inactivo. */
  router.put(
    '/connections/:id/routes',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireConnection(id);
      const body = PutRoutesSchema.parse(req.body);
      const wanted = new Set(body.routes.map((r) => r.subscriberId));

      for (const r of body.routes) {
        await ensureRoute(id, r.subscriberId, {
          active: r.active,
          ...(r.webhookUrl !== undefined ? { webhookUrl: r.webhookUrl } : {}),
          ...(r.debounceSeconds !== undefined ? { config: { debounceSeconds: r.debounceSeconds } } : {}),
        });
      }
      await prisma.route.updateMany({
        where: { connectionId: id, subscriberId: { notIn: [...wanted] } },
        data: { active: false },
      });

      await writeAudit(req, 'connection.routes.set', id, body);
      res.json({ routes: await loadRoutes(id) });
    }),
  );

  // GET /admin/messages?connectionId=&peerId=&direction=&limit=
  router.get(
    '/messages',
    wrap(async (req, res) => {
      const connectionId = queryString(req, 'connectionId');
      if (!connectionId) throw new AppError('BAD_REQUEST', 'connection_id_required');
      const peerId = queryString(req, 'peerId');
      const directionParam = queryString(req, 'direction')?.toLowerCase();
      if (directionParam && !['inbound', 'echo', 'outbound'].includes(directionParam)) {
        throw new AppError('BAD_REQUEST', 'invalid_direction');
      }
      const limitRaw = Number(queryString(req, 'limit'));
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 100;

      const { messages } = await listMessagesForConnection(connectionId, {
        limit,
        ...(peerId ? { peerId } : {}),
        ...(directionParam ? { direction: directionParam as 'inbound' | 'echo' | 'outbound' } : {}),
      });
      res.json({ messages });
    }),
  );

  // POST /admin/messages/send — prueba manual desde la consola.
  router.post(
    '/messages/send',
    wrap(async (req, res) => {
      const body = SendSchema.parse(req.body);
      const out = await sendMessage({ ...body, actor: actorOf(req) });
      await writeAudit(req, 'message.send', body.connectionId, { to: body.to, outboundId: out.id });
      res.status(202).json({ message: publicOutbound(out) });
    }),
  );

  return router;
}
