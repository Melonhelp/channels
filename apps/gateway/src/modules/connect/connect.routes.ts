/**
 * Onboarding hospedado: `/connect/:channel/:token`.
 *
 * El núcleo resuelve la sesión (token = SetupSession.id), decide qué mostrar
 * según su estado (activa → flujo del canal, usada → "ya conectado",
 * vencida/revocada → página de link inválido) y delega en el módulo del canal,
 * que escribe la respuesta él mismo (redirect a Meta/Slack, página intermedia…).
 */
import { Router, type Request, type Response } from 'express';

import {
  effectiveStatus,
  findSetupSession,
  languageFor,
  loadSetupSession,
  themeFor,
  type SetupSessionWithRels,
} from '../../core/setup.service';
import { channelKindFromSlug } from '../../core/types';
import { wrap } from '../../shared/http';
import { logger } from '../../shared/logger';
import { startInstagramConnect } from '../instagram/service';
import { startSlackConnect } from '../slack/service';
import { finishKapsoConnect, startKapsoConnect } from '../whatsapp/kapso/service';

import { renderAlreadyConnectedPage, renderErrorPage, type ChromeOptions } from './layout';

type ConnectHandler = (session: SetupSessionWithRels, req: Request, res: Response) => Promise<void>;

const STARTERS: Record<string, ConnectHandler | undefined> = {
  whatsapp: startKapsoConnect,
  instagram: startInstagramConnect,
  slack: startSlackConnect,
};

function gone(res: Response, reason: string, hint?: string, chrome: ChromeOptions = {}): void {
  res.status(410).type('html').send(renderErrorPage(reason, hint, chrome));
}

function chromeOf(session: SetupSessionWithRels): ChromeOptions {
  return {
    theme: themeFor(session),
    language: languageFor(session),
    tenantName: session.tenant.name,
  };
}

/**
 * Página para una sesión que NO está utilizable. `used` no es un error: el canal
 * ya quedó conectado.
 */
async function renderUnusable(res: Response, token: string): Promise<boolean> {
  const raw = await findSetupSession(token);
  if (!raw) {
    gone(res, 'link_expired');
    return true;
  }
  const status = effectiveStatus(raw);
  if (status === 'active') return false;
  const chrome = chromeOf(raw);
  if (status === 'used') {
    res.status(200).type('html').send(renderAlreadyConnectedPage(raw.connectionId, chrome));
    return true;
  }
  gone(res, status === 'revoked' ? 'link_expired' : 'link_expired', undefined, chrome);
  return true;
}

export function connectRoutes(): Router {
  const router = Router();

  // WhatsApp/Kapso vuelve acá desde su setup link para resolver los números.
  router.get(
    '/whatsapp/:token/done',
    wrap(async (req, res) => {
      const token = req.params.token ?? '';
      const session = await loadSetupSession(token, 'WHATSAPP');
      if (!session) {
        await renderUnusable(res, token);
        return;
      }
      await finishKapsoConnect(session, req, res);
    }),
  );

  // Polling desde la UI del producto: acá una sesión usada/vencida es info válida.
  router.get(
    '/:channel/:token/status',
    wrap(async (req, res) => {
      const session = await findSetupSession(req.params.token ?? '');
      if (!session) {
        res.status(404).json({ error: 'setup_not_found' });
        return;
      }
      res.json({
        status: effectiveStatus(session),
        setupStatus: session.setupStatus,
        setupError: session.setupError,
        connectionId: session.connectionId,
      });
    }),
  );

  router.get(
    '/:channel/:token',
    wrap(async (req, res) => {
      const slug = (req.params.channel ?? '').toLowerCase();
      const token = req.params.token ?? '';
      const kind = channelKindFromSlug(slug);
      const start = STARTERS[slug];
      if (!kind || !start) {
        gone(res, 'unsupported_channel', 'Ese canal no se conecta desde esta página.');
        return;
      }
      const session = await loadSetupSession(token, kind);
      if (!session) {
        await renderUnusable(res, token);
        return;
      }
      logger.info({ setupId: session.id, channel: slug, tenantId: session.tenantId }, 'connect: iniciando onboarding');
      await start(session, req, res);
    }),
  );

  return router;
}
