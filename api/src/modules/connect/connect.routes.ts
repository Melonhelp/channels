/**
 * Onboarding hospedado: `/connect/:channel/:token`.
 *
 * El núcleo solo resuelve la sesión (token = SetupSession.id) y delega en el
 * módulo del canal, que escribe la respuesta él mismo (redirect a Meta/Slack,
 * página intermedia de activación, etc.).
 */
import { Router, type Request, type Response } from 'express';

import { loadSetupSession, type SetupSessionWithRels } from '../../core/setup.service';
import { channelKindFromSlug } from '../../core/types';
import { wrap } from '../../shared/http';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';
import { startInstagramConnect } from '../instagram/service';
import { startSlackConnect } from '../slack/service';
import { finishKapsoConnect, startKapsoConnect } from '../whatsapp/kapso/service';

import { renderErrorPage } from './layout';

type ConnectHandler = (session: SetupSessionWithRels, req: Request, res: Response) => Promise<void>;

const STARTERS: Record<string, ConnectHandler | undefined> = {
  whatsapp: startKapsoConnect,
  instagram: startInstagramConnect,
  slack: startSlackConnect,
};

function gone(res: Response, reason: string, hint?: string): void {
  res.status(410).type('html').send(renderErrorPage(reason, hint));
}

export function connectRoutes(): Router {
  const router = Router();

  // WhatsApp/Kapso vuelve acá desde su setup link para resolver los números.
  router.get(
    '/whatsapp/:token/done',
    wrap(async (req, res) => {
      const session = await loadSetupSession(req.params.token ?? '', 'WHATSAPP');
      if (!session) {
        gone(res, 'setup_expired');
        return;
      }
      await finishKapsoConnect(session, req, res);
    }),
  );

  // Polling desde la UI del producto: acá una sesión completada/vencida es info válida.
  router.get(
    '/:channel/:token/status',
    wrap(async (req, res) => {
      const session = await prisma.setupSession.findUnique({
        where: { id: req.params.token ?? '' },
        select: { status: true, connectionId: true, expiresAt: true },
      });
      if (!session) {
        res.status(404).json({ error: 'setup_not_found' });
        return;
      }
      const expired = session.status === 'pending' && session.expiresAt < new Date();
      res.json({ status: expired ? 'expired' : session.status, connectionId: session.connectionId });
    }),
  );

  router.get(
    '/:channel/:token',
    wrap(async (req, res) => {
      const slug = (req.params.channel ?? '').toLowerCase();
      const kind = channelKindFromSlug(slug);
      const start = STARTERS[slug];
      if (!kind || !start) {
        gone(res, 'unsupported_channel', 'Ese canal no se conecta desde esta página.');
        return;
      }
      const session = await loadSetupSession(req.params.token ?? '', kind);
      if (!session) {
        gone(res, 'setup_expired');
        return;
      }
      logger.info({ setupId: session.id, channel: slug, tenantId: session.tenantId }, 'connect: iniciando onboarding');
      await start(session, req, res);
    }),
  );

  return router;
}
