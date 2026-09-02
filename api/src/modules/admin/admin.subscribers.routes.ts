/** /admin/subscribers — alta, rotación de credenciales y prueba de webhook. */
import { Router } from 'express';
import { z } from 'zod';

import { postDelivery } from '../../jobs/handlers/deliver.handler';
import { decrypt, encrypt, newApiKey, newWebhookSecret } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { wrap } from '../../shared/http';
import { newId } from '../../shared/ids';
import { prisma } from '../../shared/prisma';

import { writeAudit } from './admin.audit';

const CreateSchema = z.object({
  kind: z.enum(['TICKETS', 'AGENTS', 'CUSTOM']),
  name: z.string().min(1).max(200),
  webhookUrl: z.string().url().optional(),
});

const PatchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  webhookUrl: z.string().url().nullable().optional(),
  active: z.boolean().optional(),
});

interface SubscriberRow {
  id: string;
  kind: string;
  name: string;
  keyPrefix: string;
  webhookUrl: string | null;
  active: boolean;
  createdAt: Date;
}

function publicSubscriber(s: SubscriberRow) {
  return {
    id: s.id,
    kind: s.kind,
    name: s.name,
    keyPrefix: s.keyPrefix,
    webhookUrl: s.webhookUrl,
    active: s.active,
    createdAt: s.createdAt,
  };
}

async function requireSubscriberRow(id: string) {
  const sub = await prisma.subscriber.findUnique({ where: { id } });
  if (!sub) throw new AppError('NOT_FOUND', 'subscriber_not_found');
  return sub;
}

export function adminSubscribersRoutes(): Router {
  const router = Router();

  router.get(
    '/subscribers',
    wrap(async (_req, res) => {
      const subs = await prisma.subscriber.findMany({
        orderBy: { createdAt: 'asc' },
        include: { _count: { select: { routes: true } } },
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
        },
      });
      await writeAudit(req, 'subscriber.update', id, body);
      res.json({ subscriber: publicSubscriber(sub) });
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

  /** Ping firmado al webhook del suscriptor. No crea Delivery: es una prueba. */
  router.post(
    '/subscribers/:id/test-webhook',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      const sub = await requireSubscriberRow(id);
      if (!sub.webhookUrl) throw new AppError('UNPROCESSABLE', 'no_webhook_url');

      let secret: string;
      try {
        secret = decrypt(sub.webhookSecret);
      } catch {
        throw new AppError('UNPROCESSABLE', 'webhook_secret_undecryptable');
      }

      const payload = {
        id: newId('dlv'),
        type: 'connection.updated',
        occurredAt: new Date().toISOString(),
        connection: {
          id: 'conn_test',
          channel: 'whatsapp',
          provider: 'KAPSO',
          externalId: 'test',
          displayName: 'Test',
          status: 'ACTIVE',
        },
        tenant: { id: 'ten_test', ref: null, name: 'Test' },
        change: { status: 'TEST' },
      };
      const body = JSON.stringify(payload);
      const result = await postDelivery({
        url: sub.webhookUrl,
        secret,
        eventType: 'connection.updated',
        deliveryId: payload.id,
        body,
        timeoutMs: 10_000,
      });
      await writeAudit(req, 'subscriber.test_webhook', id, { status: result.status, ok: result.ok });
      res.json({ ok: result.ok, status: result.status, ...(result.error ? { error: result.error } : {}) });
    }),
  );

  return router;
}
