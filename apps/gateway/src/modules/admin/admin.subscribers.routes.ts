/**
 * `/admin/subscribers` — proyectos: alta, edición, miembros de la
 * consola, uso mensual, rotación de credenciales y estado del webhook.
 */
import { Prisma, type MemberRole, type Subscriber } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';

import { usageFor, usagePeriod } from '../../core/usage';
import { resumeSubscriberWebhook, sendTestPing } from '../../jobs/handlers/deliver.handler';
import { encrypt, newApiKey, newWebhookSecret } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { queryString, wrap } from '../../shared/http';
import { newId, slugify } from '../../shared/ids';
import { prisma } from '../../shared/prisma';

import { writeAudit } from './admin.audit';

const CreateSchema = z.object({
  kind: z.enum(['TICKETS', 'AGENTS', 'CUSTOM']),
  name: z.string().min(1).max(200),
  webhookUrl: z.string().url().optional(),
  slug: z.string().min(1).max(80).optional(),
});

const PatchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  webhookUrl: z.string().url().nullable().optional(),
  active: z.boolean().optional(),
  theme: z.record(z.unknown()).nullable().optional(),
  language: z.enum(['es', 'en', 'pt']).nullable().optional(),
  slug: z.string().min(1).max(80).nullable().optional(),
});

const MemberSchema = z.object({
  email: z.string().email(),
  role: z.enum(['OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER']).default('DEVELOPER'),
  userId: z.string().min(1).max(190).optional(),
  name: z.string().min(1).max(200).optional(),
});

export function publicSubscriber(s: Subscriber) {
  return {
    id: s.id,
    kind: s.kind,
    name: s.name,
    slug: s.slug,
    keyPrefix: s.keyPrefix,
    webhookUrl: s.webhookUrl,
    webhookPaused: Boolean(s.webhookPausedAt),
    webhookPausedAt: s.webhookPausedAt,
    webhookFailStreak: s.webhookFailStreak,
    active: s.active,
    theme: s.theme ?? null,
    language: s.language,
    createdAt: s.createdAt,
  };
}

export async function requireSubscriberRow(id: string): Promise<Subscriber> {
  const sub = await prisma.subscriber.findUnique({ where: { id } });
  if (!sub) throw new AppError('NOT_FOUND', 'subscriber_not_found');
  return sub;
}

/** Últimos `months` períodos de uso, del más nuevo al más viejo. */
export async function usageHistory(subscriberId: string, months: number) {
  const periods: string[] = [];
  const now = new Date();
  for (let i = 0; i < months; i += 1) {
    periods.push(usagePeriod(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1))));
  }
  const rows = await prisma.usageCounter.findMany({ where: { subscriberId, period: { in: periods } } });
  const byPeriod = new Map(rows.map((r) => [r.period, r]));
  return periods.map((period) => {
    const r = byPeriod.get(period);
    const inbound = r?.inbound ?? 0;
    const outbound = r?.outbound ?? 0;
    return { period, inbound, outbound, deliveries: r?.deliveries ?? 0, messages: inbound + outbound };
  });
}

export function memberView(m: {
  id: string;
  userId: string;
  email: string;
  name: string | null;
  role: MemberRole;
  createdAt: Date;
}) {
  return { id: m.id, userId: m.userId, email: m.email, name: m.name, role: m.role, createdAt: m.createdAt };
}

export function adminSubscribersRoutes(): Router {
  const router = Router();

  router.get(
    '/subscribers',
    wrap(async (_req, res) => {
      const subs = await prisma.subscriber.findMany({
        orderBy: { createdAt: 'asc' },
        include: { _count: { select: { routes: true, members: true } } },
      });
      const grouped = await prisma.delivery.groupBy({
        by: ['subscriberId', 'status'],
        _count: { _all: true },
        where: { status: { in: ['PENDING', 'FAILED', 'DEAD'] } },
      });
      const counts = new Map<string, { pending: number; dead: number }>();
      for (const g of grouped) {
        const entry = counts.get(g.subscriberId) ?? { pending: 0, dead: 0 };
        if (g.status === 'DEAD') entry.dead += g._count._all;
        else entry.pending += g._count._all;
        counts.set(g.subscriberId, entry);
      }
      res.json({
        subscribers: subs.map((s) => ({
          ...publicSubscriber(s),
          counts: {
            routes: s._count.routes,
            members: s._count.members,
            deliveriesPending: counts.get(s.id)?.pending ?? 0,
            deliveriesDead: counts.get(s.id)?.dead ?? 0,
          },
        })),
      });
    }),
  );

  router.post(
    '/subscribers',
    wrap(async (req, res) => {
      const body = CreateSchema.parse(req.body);
      const key = newApiKey();
      const secret = newWebhookSecret();
      const sub = await prisma.subscriber.create({
        data: {
          id: newId('sub'),
          kind: body.kind,
          name: body.name,
          slug: body.slug ? slugify(body.slug) : null,
          keyPrefix: key.prefix,
          keyHash: key.hash,
          webhookUrl: body.webhookUrl ?? null,
          webhookSecret: encrypt(secret),
        },
      });
      await writeAudit(req, 'subscriber.create', sub.id, { kind: sub.kind, name: sub.name });
      res.status(201).json({ subscriber: publicSubscriber(sub), apiKey: key.plaintext, webhookSecret: secret });
    }),
  );

  // GET /admin/subscribers/:id — detalle con uso, miembros y clientes.
  router.get(
    '/subscribers/:id',
    wrap(async (req, res) => {
      const sub = await requireSubscriberRow(req.params.id ?? '');
      const [usage, members, customers, deliveries] = await Promise.all([
        usageFor(sub.id),
        prisma.subscriberMember.findMany({ where: { subscriberId: sub.id }, orderBy: { createdAt: 'asc' } }),
        prisma.tenantRef.count({ where: { subscriberId: sub.id } }),
        prisma.delivery.groupBy({ by: ['status'], _count: { _all: true }, where: { subscriberId: sub.id } }),
      ]);
      res.json({
        subscriber: publicSubscriber(sub),
        usage,
        members: members.map(memberView),
        counts: {
          customers,
          deliveries: Object.fromEntries(deliveries.map((d) => [d.status.toLowerCase(), d._count._all])),
        },
      });
    }),
  );

  router.patch(
    '/subscribers/:id',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireSubscriberRow(id);
      const body = PatchSchema.parse(req.body);
      const sub = await prisma.subscriber.update({
        where: { id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.webhookUrl !== undefined ? { webhookUrl: body.webhookUrl } : {}),
          ...(body.active !== undefined ? { active: body.active } : {}),
          ...(body.theme !== undefined
            ? { theme: body.theme === null ? Prisma.DbNull : (body.theme as Prisma.InputJsonValue) }
            : {}),
          ...(body.language !== undefined ? { language: body.language } : {}),
          ...(body.slug !== undefined ? { slug: body.slug === null ? null : slugify(body.slug) } : {}),
        },
      });
      await writeAudit(req, 'subscriber.update', id, body);
      res.json({ subscriber: publicSubscriber(sub) });
    }),
  );

  // GET /admin/subscribers/:id/usage?months=6
  router.get(
    '/subscribers/:id/usage',
    wrap(async (req, res) => {
      const sub = await requireSubscriberRow(req.params.id ?? '');
      const raw = Number(queryString(req, 'months'));
      const months = Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw), 36) : 6;
      res.json({
        subscriberId: sub.id,
        current: await usageFor(sub.id),
        history: await usageHistory(sub.id, months),
      });
    }),
  );

  // ── Miembros de la consola del proyecto ──────────────────────────────────
  router.get(
    '/subscribers/:id/members',
    wrap(async (req, res) => {
      const sub = await requireSubscriberRow(req.params.id ?? '');
      const members = await prisma.subscriberMember.findMany({
        where: { subscriberId: sub.id },
        orderBy: { createdAt: 'asc' },
      });
      res.json({ members: members.map(memberView) });
    }),
  );

  router.post(
    '/subscribers/:id/members',
    wrap(async (req, res) => {
      const sub = await requireSubscriberRow(req.params.id ?? '');
      const body = MemberSchema.parse(req.body);
      const member = await upsertMember(sub.id, body);
      await writeAudit(req, 'subscriber.member.add', sub.id, { email: body.email, role: body.role });
      res.status(201).json({ member: memberView(member) });
    }),
  );

  router.delete(
    '/subscribers/:id/members/:memberId',
    wrap(async (req, res) => {
      const sub = await requireSubscriberRow(req.params.id ?? '');
      const member = await prisma.subscriberMember.findFirst({
        where: { id: req.params.memberId ?? '', subscriberId: sub.id },
      });
      if (!member) throw new AppError('NOT_FOUND', 'member_not_found');
      await prisma.subscriberMember.delete({ where: { id: member.id } });
      await writeAudit(req, 'subscriber.member.remove', sub.id, { email: member.email });
      res.json({ ok: true });
    }),
  );

  router.post(
    '/subscribers/:id/rotate-key',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireSubscriberRow(id);
      const key = newApiKey();
      await prisma.subscriber.update({ where: { id }, data: { keyPrefix: key.prefix, keyHash: key.hash } });
      await writeAudit(req, 'subscriber.rotate_key', id);
      res.json({ apiKey: key.plaintext });
    }),
  );

  router.post(
    '/subscribers/:id/rotate-secret',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireSubscriberRow(id);
      const secret = newWebhookSecret();
      await prisma.subscriber.update({ where: { id }, data: { webhookSecret: encrypt(secret) } });
      await writeAudit(req, 'subscriber.rotate_secret', id);
      res.json({ webhookSecret: secret });
    }),
  );

  /** Levanta la auto-pausa del webhook y libera las entregas retenidas. */
  router.post(
    '/subscribers/:id/resume-webhook',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      await requireSubscriberRow(id);
      const resumed = await resumeSubscriberWebhook(id);
      await writeAudit(req, 'subscriber.resume_webhook', id, { resumed });
      res.json({ ok: true, resumed });
    }),
  );

  /** Ping firmado al webhook del suscriptor. No crea Delivery: es una prueba. */
  router.post(
    '/subscribers/:id/test-webhook',
    wrap(async (req, res) => {
      const sub = await requireSubscriberRow(req.params.id ?? '');
      const result = await sendTestPing(sub);
      await writeAudit(req, 'subscriber.test_webhook', sub.id, { status: result.status, ok: result.ok });
      res.json({ ok: result.ok, status: result.status, id: result.id, ...(result.error ? { error: result.error } : {}) });
    }),
  );

  return router;
}

/** Alta/edición de un miembro por email (userId por defecto = email). */
export async function upsertMember(
  subscriberId: string,
  body: { email: string; role: MemberRole | string; userId?: string; name?: string },
) {
  const userId = body.userId ?? body.email.toLowerCase();
  return prisma.subscriberMember.upsert({
    where: { subscriberId_userId: { subscriberId, userId } },
    create: {
      id: newId('mem'),
      subscriberId,
      userId,
      email: body.email.toLowerCase(),
      name: body.name ?? null,
      role: body.role as MemberRole,
    },
    update: { email: body.email.toLowerCase(), role: body.role as MemberRole, ...(body.name ? { name: body.name } : {}) },
  });
}
