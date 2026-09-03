/**
 * Consola del PROYECTO (`/admin/projects/:id/*`).
 *
 * Espeja la consola de plataforma pero acotada a un solo suscriptor: la puede
 * usar un miembro (SubscriberMember) sin ser superadmin. Todo es de lectura
 * salvo miembros y rotación de credenciales, que exigen OWNER/ADMIN.
 */
import { Router } from 'express';
import { z } from 'zod';

import { publicConnection } from '../../core/connections.service';
import { createSetupSession, publicSetupLink, revokeSetupSession } from '../../core/setup.service';
import { resolveTenant } from '../../core/tenants.service';
import { usageFor } from '../../core/usage';
import { replayDeliveries, resumeSubscriberWebhook, sendTestPing } from '../../jobs/handlers/deliver.handler';
import { projectsOf, requireProjectAccess, requireProjectWrite } from '../../middleware/project-access';
import { isPlatformAdmin } from '../../middleware/platform-admin';
import { encrypt, newApiKey, newWebhookSecret } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { pagination, queryString, wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

import { writeAudit } from './admin.audit';
import { memberView, publicSubscriber, upsertMember, usageHistory } from './admin.subscribers.routes';

const ReplaySchema = z.object({
  since: z.string().datetime(),
  until: z.string().datetime().optional(),
  connectionId: z.string().optional(),
});

const MemberSchema = z.object({
  email: z.string().email(),
  role: z.enum(['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER']).default('DEVELOPER'),
  userId: z.string().min(1).max(190).optional(),
  name: z.string().min(1).max(200).optional(),
});

function projectId(req: { projectId?: string; params: Record<string, string | undefined> }): string {
  return req.projectId ?? req.params.id ?? '';
}

export function adminProjectsRoutes(): Router {
  const router = Router({ mergeParams: true });

  router.use('/projects/:id', requireProjectAccess);

  // Resumen: uso, estado del webhook, conteos.
  router.get(
    '/projects/:id/overview',
    wrap(async (req, res) => {
      const id = projectId(req);
      const sub = await prisma.subscriber.findUnique({ where: { id } });
      if (!sub) throw new AppError('NOT_FOUND', 'project_not_found');
      const [usage, connections, customers, deliveries] = await Promise.all([
        usageFor(id),
        prisma.connection.count({ where: { routes: { some: { subscriberId: id, active: true } } } }),
        prisma.tenantRef.count({ where: { subscriberId: id } }),
        prisma.delivery.groupBy({ by: ['status'], _count: { _all: true }, where: { subscriberId: id } }),
      ]);
      res.json({
        project: publicSubscriber(sub),
        role: req.projectRole,
        usage,
        webhook: {
          url: sub.webhookUrl,
          paused: Boolean(sub.webhookPausedAt),
          pausedAt: sub.webhookPausedAt,
          failStreak: sub.webhookFailStreak,
        },
        counts: {
          connections,
          customers,
          deliveries: Object.fromEntries(deliveries.map((d) => [d.status.toLowerCase(), d._count._all])),
        },
      });
    }),
  );

  router.get(
    '/projects/:id/usage',
    wrap(async (req, res) => {
      const id = projectId(req);
      const raw = Number(queryString(req, 'months'));
      const months = Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw), 36) : 6;
      res.json({ current: await usageFor(id), history: await usageHistory(id, months) });
    }),
  );

  router.get(
    '/projects/:id/connections',
    wrap(async (req, res) => {
      const id = projectId(req);
      const connections = await prisma.connection.findMany({
        where: { routes: { some: { subscriberId: id, active: true } } },
        include: { tenant: { select: { id: true, name: true, slug: true } }, routes: { where: { subscriberId: id } } },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      });
      res.json({
        connections: connections.map((c) => ({
          ...publicConnection(c),
          customer: c.tenant,
          route: c.routes[0] ? { id: c.routes[0].id, config: c.routes[0].config ?? {}, webhookUrl: c.routes[0].webhookUrl } : null,
        })),
      });
    }),
  );

  router.get(
    '/projects/:id/deliveries',
    wrap(async (req, res) => {
      const id = projectId(req);
      const { limit, cursor } = pagination(req, 50, 200);
      const status = queryString(req, 'status')?.toUpperCase();
      const deliveries = await prisma.delivery.findMany({
        where: {
          subscriberId: id,
          ...(status === 'PENDING' || status === 'DELIVERED' || status === 'FAILED' || status === 'DEAD'
            ? { status }
            : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      const last = deliveries.length === limit ? deliveries[deliveries.length - 1] : undefined;
      res.json({
        deliveries: deliveries.map((d) => ({
          id: d.id,
          eventType: d.eventType,
          status: d.status,
          attempts: d.attempts,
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
    '/projects/:id/deliveries/:deliveryId',
    wrap(async (req, res) => {
      const id = projectId(req);
      const delivery = await prisma.delivery.findFirst({
        where: { id: req.params.deliveryId ?? '', subscriberId: id },
      });
      if (!delivery) throw new AppError('NOT_FOUND', 'delivery_not_found');
      res.json({ delivery });
    }),
  );

  router.post(
    '/projects/:id/events/replay',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const body = ReplaySchema.parse(req.body);
      const count = await replayDeliveries({
        since: new Date(body.since),
        ...(body.until ? { until: new Date(body.until) } : {}),
        subscriberId: id,
        ...(body.connectionId ? { connectionId: body.connectionId } : {}),
      });
      await writeAudit(req, 'project.events.replay', id, { ...body, count });
      res.json({ count });
    }),
  );

  router.get(
    '/projects/:id/setup-links',
    wrap(async (req, res) => {
      const id = projectId(req);
      const status = queryString(req, 'status');
      const rows = await prisma.setupSession.findMany({
        where: { subscriberId: id, ...(status ? { status } : {}) },
        include: { tenant: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      res.json({ setupLinks: rows.map((r) => publicSetupLink(r)) });
    }),
  );

  // ── Miembros (OWNER/ADMIN) ────────────────────────────────────────────────
  router.get(
    '/projects/:id/members',
    requireProjectWrite,
    wrap(async (req, res) => {
      const members = await prisma.subscriberMember.findMany({
        where: { subscriberId: projectId(req) },
        orderBy: { createdAt: 'asc' },
      });
      res.json({ members: members.map(memberView) });
    }),
  );

  router.post(
    '/projects/:id/members',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const body = MemberSchema.parse(req.body);
      const member = await upsertMember(id, body);
      await writeAudit(req, 'project.member.add', id, { email: body.email, role: body.role });
      res.status(201).json({ member: memberView(member) });
    }),
  );

  router.delete(
    '/projects/:id/members/:memberId',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const member = await prisma.subscriberMember.findFirst({
        where: { id: req.params.memberId ?? '', subscriberId: id },
      });
      if (!member) throw new AppError('NOT_FOUND', 'member_not_found');
      await prisma.subscriberMember.delete({ where: { id: member.id } });
      await writeAudit(req, 'project.member.remove', id, { email: member.email });
      res.json({ ok: true });
    }),
  );

  // ── Credenciales y webhook (OWNER/ADMIN) ─────────────────────────────────
  router.post(
    '/projects/:id/rotate-key',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const key = newApiKey();
      await prisma.subscriber.update({ where: { id }, data: { keyPrefix: key.prefix, keyHash: key.hash } });
      await writeAudit(req, 'project.rotate_key', id);
      res.json({ apiKey: key.plaintext });
    }),
  );

  router.post(
    '/projects/:id/rotate-secret',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const secret = newWebhookSecret();
      await prisma.subscriber.update({ where: { id }, data: { webhookSecret: encrypt(secret) } });
      await writeAudit(req, 'project.rotate_secret', id);
      res.json({ webhookSecret: secret });
    }),
  );

  router.post(
    '/projects/:id/resume-webhook',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const resumed = await resumeSubscriberWebhook(id);
      await writeAudit(req, 'project.resume_webhook', id, { resumed });
      res.json({ ok: true, resumed });
    }),
  );


  // ── Rutas extra que consume la consola (lista, detalle, settings, clientes, test, setup links) ──
  const ChannelSchema = z.enum(['whatsapp', 'instagram', 'slack']);
  const ProjectPatchSchema = z.object({
    name: z.string().min(1).max(120).optional(),
    slug: z.string().regex(/^[a-z0-9-]{3,40}$/).nullable().optional(),
    webhookUrl: z.string().url().nullable().optional(),
    active: z.boolean().optional(),
    language: z.enum(['es', 'en', 'pt']).nullable().optional(),
    theme: z.record(z.unknown()).nullable().optional(),
  });
  const CreateSetupSchema = z.object({
    channel: ChannelSchema,
    customer: z.object({ ref: z.string().min(1).max(190), name: z.string().min(1).max(200).optional() }),
    returnUrl: z.string().url().optional(),
    failureUrl: z.string().url().optional(),
    theme: z.record(z.unknown()).optional(),
    language: z.enum(['es', 'en', 'pt']).optional(),
    reconnectConnectionId: z.string().optional(),
  });

  router.get(
    '/projects',
    wrap(async (req, res) => {
      const mine = await projectsOf(req);
      const ids = isPlatformAdmin(req) ? undefined : mine.map((p) => p.id);
      const subs = await prisma.subscriber.findMany({
        where: ids ? { id: { in: ids } } : {},
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { routes: true, tenantRefs: true } } },
      });
      const roleById = new Map(mine.map((p) => [p.id, p.role]));
      const projects = await Promise.all(
        subs.map(async (sub) => ({
          ...publicSubscriber(sub),
          role: roleById.get(sub.id) ?? (isPlatformAdmin(req) ? 'SUPERADMIN' : null),
          usage: await usageFor(sub.id),
          counts: { connections: sub._count.routes, customers: sub._count.tenantRefs },
        })),
      );
      res.json({ projects });
    }),
  );

  router.get(
    '/projects/:id',
    wrap(async (req, res) => {
      const id = projectId(req);
      const sub = await prisma.subscriber.findUnique({ where: { id } });
      if (!sub) throw new AppError('NOT_FOUND', 'project_not_found');
      res.json({
        project: { ...publicSubscriber(sub), role: req.projectRole, usage: await usageFor(id) },
      });
    }),
  );

  router.patch(
    '/projects/:id',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const body = ProjectPatchSchema.parse(req.body ?? {});
      const data: Record<string, unknown> = { ...body };
      const sub = await prisma.subscriber.update({ where: { id }, data: data as never });
      await writeAudit(req, 'project.update', id, body);
      res.json({ project: publicSubscriber(sub) });
    }),
  );

  router.get(
    '/projects/:id/customers',
    wrap(async (req, res) => {
      const id = projectId(req);
      const refs = await prisma.tenantRef.findMany({
        where: { subscriberId: id },
        include: { tenant: { include: { _count: { select: { connections: true } } } } },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      res.json({
        customers: refs.map((r) => ({
          id: r.tenantId,
          name: r.tenant.name,
          slug: r.tenant.slug,
          externalRef: r.externalRef,
          ref: r.externalRef,
          counts: { connections: r.tenant._count.connections },
          createdAt: r.tenant.createdAt,
        })),
      });
    }),
  );

  router.post(
    '/projects/:id/test-webhook',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const sub = await prisma.subscriber.findUnique({ where: { id } });
      if (!sub) throw new AppError('NOT_FOUND', 'project_not_found');
      const result = await sendTestPing(sub);
      await writeAudit(req, 'project.webhook.test', id, { status: result.status, ok: result.ok });
      res.json({ ok: result.ok, status: result.status ?? null, error: result.error ?? null });
    }),
  );

  router.post(
    '/projects/:id/setup-links',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const body = CreateSetupSchema.parse(req.body ?? {});
      const tenant = await resolveTenant(id, body.customer.ref, body.customer.name);
      const channel = body.channel.toUpperCase() as 'WHATSAPP' | 'INSTAGRAM' | 'SLACK';
      const provider = channel === 'WHATSAPP' ? 'KAPSO' : channel === 'INSTAGRAM' ? 'INSTAGRAM' : 'SLACK';
      const link = await createSetupSession({
        subscriberId: id,
        tenantId: tenant.id,
        channel,
        provider,
        returnUrl: body.returnUrl ?? null,
        failureUrl: body.failureUrl ?? null,
        theme: (body.theme as never) ?? null,
        language: body.language ?? null,
        reconnectConnectionId: body.reconnectConnectionId ?? null,
      });
      await writeAudit(req, 'project.setup_link.create', id, { channel: body.channel, customer: body.customer.ref, id: link.id });
      res.status(201).json({ setupLink: link });
    }),
  );

  router.post(
    '/projects/:id/setup-links/:linkId/revoke',
    requireProjectWrite,
    wrap(async (req, res) => {
      const id = projectId(req);
      const link = await prisma.setupSession.findFirst({ where: { id: req.params.linkId ?? '', subscriberId: id } });
      if (!link) throw new AppError('NOT_FOUND', 'setup_link_not_found');
      const revoked = await revokeSetupSession(link.id);
      await writeAudit(req, 'project.setup_link.revoke', id, { linkId: link.id });
      res.json({ setupLink: publicSetupLink(revoked) });
    }),
  );

  return router;
}
