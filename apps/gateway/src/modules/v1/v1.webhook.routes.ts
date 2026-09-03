/**
 * `/v1/webhook/*` y `/v1/test/events` — todo lo que sirve para probar y
 * recuperar la entrega de eventos sin tocar un provider real.
 *
 *   POST /v1/webhook/test    → `ping` firmado a tu URL (no crea Delivery)
 *   POST /v1/webhook/resume  → levanta la auto-pausa y libera lo retenido
 *   POST /v1/test/events     → evento sintético (ping | message.received)
 */
import { Router } from 'express';
import { z } from 'zod';

import { createDelivery } from '../../core/inbound.service';
import { channelSlug, type ChannelsEvent } from '../../core/types';
import { windowState } from '../../core/window';
import { resumeSubscriberWebhook, sendTestPing } from '../../jobs/handlers/deliver.handler';
import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { wrap } from '../../shared/http';
import { newId, randomToken } from '../../shared/ids';
import { prisma } from '../../shared/prisma';

import { requireRoutedConnection } from './v1.access';

const TestEventSchema = z.object({
  type: z.enum(['ping', 'message.received']).default('ping'),
  connectionId: z.string().min(1).optional(),
  text: z.string().min(1).max(1_000).optional(),
});

export function v1WebhookRoutes(): Router {
  const router = Router();

  // POST /v1/webhook/test
  router.post(
    '/webhook/test',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const result = await sendTestPing(sub);
      res.json({ ok: result.ok, status: result.status, id: result.id, ...(result.error ? { error: result.error } : {}) });
    }),
  );

  // POST /v1/webhook/resume
  router.post(
    '/webhook/resume',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const resumed = await resumeSubscriberWebhook(sub.id);
      res.json({ ok: true, webhookPaused: false, resumed });
    }),
  );

  // GET /v1/webhook — estado actual del endpoint del proyecto.
  router.get(
    '/webhook',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const fresh = await prisma.subscriber.findUnique({
        where: { id: sub.id },
        select: { webhookUrl: true, webhookPausedAt: true, webhookFailStreak: true },
      });
      res.json({
        webhookUrl: fresh?.webhookUrl ?? null,
        paused: Boolean(fresh?.webhookPausedAt),
        pausedAt: fresh?.webhookPausedAt ?? null,
        failStreak: fresh?.webhookFailStreak ?? 0,
      });
    }),
  );

  /**
   * POST /v1/test/events — dispara un evento sintético hacia el propio proyecto
   * (lo usa la CLI `channels trigger`). No toca providers ni persiste mensajes.
   */
  router.post(
    ['/test/events', '/test/trigger'],
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const body = TestEventSchema.parse(req.body ?? {});
      const now = new Date();
      const id = newId('dlv');

      if (body.type === 'ping') {
        const event = { id, type: 'ping', occurredAt: now.toISOString(), test: true } as unknown as ChannelsEvent;
        const deliveryId = await createDelivery(event, sub.id, null, null);
        res.status(202).json({ deliveryId, type: 'ping' });
        return;
      }

      if (!body.connectionId) throw new AppError('BAD_REQUEST', 'connection_id_required');
      const conn = await requireRoutedConnection(sub.id, body.connectionId);
      const full = await prisma.connection.findUnique({ where: { id: conn.id }, include: { tenant: true } });
      if (!full) throw new AppError('NOT_FOUND', 'connection_not_found');
      const ref = await prisma.tenantRef.findUnique({
        where: { subscriberId_tenantId: { subscriberId: sub.id, tenantId: full.tenantId } },
        select: { externalRef: true },
      });

      const peerId = `test_${randomToken(8)}`;
      const event = {
        id,
        type: 'message.received',
        occurredAt: now.toISOString(),
        connection: {
          id: full.id,
          channel: channelSlug(full.channel),
          provider: full.provider,
          externalId: full.externalId,
          displayName: full.displayName,
          status: full.status,
        },
        tenant: { id: full.tenantId, ref: ref?.externalRef ?? null, name: full.tenant.name },
        contact: { id: `ct_${peerId}`, peerId, name: 'Contacto de prueba', handle: null },
        message: {
          id: newId('msg'),
          direction: 'inbound',
          origin: 'api',
          kind: 'text',
          providerMessageId: `test_${randomToken(10)}`,
          from: { id: peerId, name: 'Contacto de prueba' },
          to: { id: full.externalId },
          text: body.text ?? 'Mensaje de prueba',
          media: [],
          thread: null,
          timestamp: now.toISOString(),
        },
        window: windowState(full.channel, now, now, null),
        test: true,
      } as unknown as ChannelsEvent;

      const deliveryId = await createDelivery(event, sub.id, null, null);
      res.status(202).json({ deliveryId, type: 'message.received', peerId });
    }),
  );

  return router;
}
