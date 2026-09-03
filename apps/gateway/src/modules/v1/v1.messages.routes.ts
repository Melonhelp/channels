/** /v1/messages y /v1/media — envío saliente y descarga de adjuntos. */
import { Router } from 'express';
import { z } from 'zod';

import { idempotencyKeyOf, rememberIdempotent, replayIdempotent, requestHash } from '../../core/idempotency';
import { requireMediaForSubscriber } from '../../core/media.service';
import { publicOutbound, sendMessage } from '../../core/messages.service';
import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

import { requireRoutedConnection } from './v1.access';

const MediaSchema = z.object({
  url: z.string().url(),
  kind: z.enum(['image', 'video', 'audio', 'document', 'sticker', 'file']),
  filename: z.string().max(255).optional(),
  caption: z.string().max(4096).optional(),
  mime: z.string().max(120).optional(),
});

const TemplateSchema = z.object({
  name: z.string().min(1).max(200),
  language: z.string().min(2).max(20),
  components: z.array(z.unknown()).optional(),
});

const OptionsSchema = z.object({
  humanAgent: z.boolean().optional(),
  thread: z
    .object({
      id: z.string().optional(),
      channelId: z.string().optional(),
      threadTs: z.string().optional(),
      inReplyTo: z.string().optional(),
      references: z.array(z.string()).optional(),
      subject: z.string().optional(),
      cc: z.array(z.string()).optional(),
    })
    .optional(),
  fromName: z.string().max(200).optional(),
  replyToken: z.string().max(120).optional(),
});

const SendSchema = z
  .object({
    connectionId: z.string().min(1),
    to: z.string().min(1),
    text: z.string().max(20_000).optional(),
    media: MediaSchema.optional(),
    template: TemplateSchema.optional(),
    action: z.enum(['mark_seen', 'typing_on', 'typing_off']).optional(),
    options: OptionsSchema.optional(),
  })
  .refine((v) => Boolean(v.text || v.media || v.template || v.action), {
    message: 'text, media, template o action es obligatorio',
    path: ['text'],
  });

export function v1MessagesRoutes(): Router {
  const router = Router();

  /**
   * POST /v1/messages → 202 (el envío real lo hace el worker).
   *
   * `Idempotency-Key` (opcional, semántica Stripe): con la misma key y el mismo
   * body se devuelve la respuesta guardada; con otro body, 409.
   */
  router.post(
    '/messages',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const key = idempotencyKeyOf(req.headers['idempotency-key']);
      const hash = key ? requestHash(req.body) : '';

      if (key) {
        const stored = await replayIdempotent(sub.id, key, hash);
        if (stored) {
          res.setHeader('Idempotent-Replay', 'true');
          res.status(stored.status).json(stored.body);
          return;
        }
      }

      const body = SendSchema.parse(req.body);
      await requireRoutedConnection(sub.id, body.connectionId);
      const out = await sendMessage({ ...body, subscriberId: sub.id });
      const payload = publicOutbound(out);
      if (key) await rememberIdempotent(sub.id, key, hash, { status: 202, body: payload });
      res.status(202).json(payload);
    }),
  );

  router.get(
    '/messages/:id',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const out = await prisma.outboundMessage.findUnique({ where: { id: req.params.id ?? '' } });
      if (!out) throw new AppError('NOT_FOUND', 'message_not_found');
      await requireRoutedConnection(sub.id, out.connectionId);
      res.json(publicOutbound(out));
    }),
  );

  // GET /v1/media/:id → el adjunto se baja del provider en el momento.
  router.get(
    '/media/:id',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const media = await requireMediaForSubscriber(req.params.id ?? '', sub.id);
      res.setHeader('Content-Type', media.contentType);
      res.setHeader('Content-Length', String(media.buffer.length));
      res.setHeader('Content-Disposition', `inline; filename="${media.filename.replace(/["\\\r\n]/g, '')}"`);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(media.buffer);
    }),
  );

  return router;
}
