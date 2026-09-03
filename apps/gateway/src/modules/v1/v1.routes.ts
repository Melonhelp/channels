/**
 * API pública `/v1` — Bearer con la API key del suscriptor (`chk_…`).
 *
 * Todo lo genérico (proyecto, clientes, conexiones, contactos, mensajes, media,
 * eventos, rutas, setup links) vive acá; cada canal agrega su sub-router propio
 * (plantillas, QR, comentarios…). Los sub-routers se montan DESPUÉS de
 * requireSubscriber: pueden asumir `req.subscriber`.
 *
 * Vocabulario público (docs/CONTRACT.md): Subscriber = project,
 * Tenant = customer.
 */
import { Router } from 'express';

import { usageFor } from '../../core/usage';
import { requireSubscriber, subscriberOf } from '../../middleware/service-auth';
import { wrap } from '../../shared/http';
import { emailV1Routes } from '../email/email.v1.routes';
import { instagramV1Routes } from '../instagram/instagram.v1.routes';
import { slackV1Routes } from '../slack/slack.v1.routes';
import { whatsappV1Routes } from '../whatsapp/whatsapp.v1.routes';

import { v1ConnectionsRoutes } from './v1.connections.routes';
import { v1CustomersRoutes } from './v1.customers.routes';
import { v1EventsRoutes } from './v1.events.routes';
import { v1MessagesRoutes } from './v1.messages.routes';
import { v1SetupLinksRoutes } from './v1.setup-links.routes';
import { v1WebhookRoutes } from './v1.webhook.routes';

export function v1Routes(): Router {
  const router = Router();
  router.use(requireSubscriber);

  router.get(
    '/me',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      res.json({
        project: {
          id: sub.id,
          name: sub.name,
          kind: sub.kind,
          slug: sub.slug,
          keyPrefix: sub.keyPrefix,
          active: sub.active,
          createdAt: sub.createdAt,
        },
        webhookUrl: sub.webhookUrl,
        webhookPaused: Boolean(sub.webhookPausedAt),
        usage: await usageFor(sub.id),
      });
    }),
  );

  router.use(v1WebhookRoutes());
  router.use(v1CustomersRoutes());
  router.use(v1SetupLinksRoutes());
  router.use(v1ConnectionsRoutes());
  router.use(v1MessagesRoutes());
  router.use(v1EventsRoutes());

  // Sub-routers por canal.
  router.use('/whatsapp', whatsappV1Routes());
  router.use('/instagram', instagramV1Routes());
  router.use('/slack', slackV1Routes());
  router.use('/email', emailV1Routes());

  return router;
}
