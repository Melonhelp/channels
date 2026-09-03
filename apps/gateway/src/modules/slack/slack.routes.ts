/**
 * Webhooks y callback OAuth de Slack.
 *
 *   POST /webhooks/slack/events         Events API (firma v0)
 *   POST /webhooks/slack/interactivity  ack 200 (sin handlers por ahora)
 *   POST /webhooks/slack/commands       ack 200 (sin handlers por ahora)
 *   GET  /oauth/slack/callback          OAuth v2 → Connection
 *
 * Slack exige responder el evento en < 3 s: verificamos firma, contestamos 200 y
 * procesamos después. El ruteo es por `team_id` = `Connection.externalId`.
 */
import { Router, type Request, type Response } from 'express';

import { loadEnv } from '../../config/env';
import { findByExternalId } from '../../core/connections.service';
import { ingestInbound } from '../../core/inbound.service';
import type { InboundMediaInput, MediaKind } from '../../core/types';
import { failSetupSession, finishRedirect } from '../../core/setup.service';
import { AppError } from '../../shared/errors';
import { rawBodyOf, wrap } from '../../shared/http';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';
import { renderErrorPage } from '../connect/layout';

import { verifySlackSignature } from './client';
import { completeSlackConnect } from './service';

interface SlackFile {
  id?: string;
  name?: string;
  mimetype?: string;
  size?: number;
  url_private?: string;
}

interface SlackEvent {
  type?: string;
  subtype?: string;
  bot_id?: string;
  user?: string;
  text?: string;
  channel?: string;
  ts?: string;
  thread_ts?: string;
  files?: SlackFile[];
}

interface SlackEnvelope {
  type?: string;
  challenge?: string;
  team_id?: string;
  event_id?: string;
  event?: SlackEvent;
}

function mediaKind(mime: string | undefined): MediaKind {
  if (!mime) return 'document';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'document';
}

/**
 * Verifica la firma del request. Devuelve false y ya respondió si algo falla.
 * Fail-closed: sin signing secret (y sin FAKE_PROVIDERS) no aceptamos nada.
 */
function checkSignature(req: Request, res: Response): boolean {
  const env = loadEnv();
  if (!env.SLACK_SIGNING_SECRET) {
    if (env.FAKE_PROVIDERS) return true;
    res.status(503).json({ error: 'slack_not_configured' });
    return false;
  }
  const raw = rawBodyOf(req);
  const ok = verifySlackSignature(
    raw ?? Buffer.alloc(0),
    req.header('x-slack-request-timestamp'),
    req.header('x-slack-signature'),
    env.SLACK_SIGNING_SECRET,
  );
  if (!ok) {
    logger.warn({ ip: req.ip }, 'slack: firma inválida');
    res.status(401).json({ error: 'invalid_signature' });
    return false;
  }
  return true;
}

/** Procesa el evento ya con 200 respondido (best-effort, nunca lanza al request). */
async function processEvent(envelope: SlackEnvelope): Promise<void> {
  if (envelope.type !== 'event_callback') return;
  const teamId = envelope.team_id;
  const event = envelope.event;
  if (!teamId || !event) return;

  // `app_mention` llega DUPLICADO junto al `message` del mismo `ts`: solo
  // ingestamos `message` para no crear dos entradas del mismo texto.
  if (event.type === 'app_mention') {
    logger.debug({ teamId, ts: event.ts }, 'slack: app_mention ignorado (llega también como message)');
    return;
  }
  if (event.type !== 'message') return;
  if (event.bot_id) return; // lo escribió un bot (incluidos nuestros propios envíos)
  if (event.subtype && event.subtype !== 'file_share') return; // joins, edits, deletes…
  if (!event.channel || !event.ts) return;

  const conn = await findByExternalId('SLACK', teamId);
  if (!conn) {
    logger.warn({ teamId }, 'slack: evento sin conexión para el team');
    return;
  }

  const meta = (conn.meta as Record<string, unknown> | null) ?? {};
  if (event.user && event.user === meta.botUserId) return; // mensaje del propio bot
  if (!event.user) return;

  const media: InboundMediaInput[] = (event.files ?? [])
    .filter((f): f is SlackFile & { url_private: string } => Boolean(f.url_private))
    .map((f) => ({
      kind: mediaKind(f.mimetype),
      ...(f.mimetype ? { mime: f.mimetype } : {}),
      ...(f.name ? { filename: f.name } : {}),
      ...(typeof f.size === 'number' ? { size: f.size } : {}),
      ref: { provider: 'SLACK' as const, ...(f.id ? { id: f.id } : {}), url: f.url_private },
    }));

  const seconds = Number(event.ts);
  await ingestInbound({
    connectionId: conn.id,
    direction: 'inbound',
    providerMessageId: `${event.channel}:${event.ts}`,
    peer: { id: event.user },
    text: event.text ?? '',
    ...(media.length ? { media } : {}),
    timestamp: Number.isFinite(seconds) ? new Date(seconds * 1000) : new Date(),
    thread: { channelId: event.channel, threadTs: event.thread_ts ?? event.ts },
    raw: event,
  });
}

async function eventsWebhook(req: Request, res: Response): Promise<void> {
  if (!checkSignature(req, res)) return;

  const body = (req.body ?? {}) as SlackEnvelope;

  // Handshake de configuración del Events API.
  if (body.type === 'url_verification') {
    res.status(200).json({ challenge: body.challenge });
    return;
  }

  res.status(200).json({ ok: true });

  void processEvent(body).catch((err) => {
    logger.error({ err, teamId: body.team_id, eventId: body.event_id }, 'slack: fallo procesando evento');
  });
}

function ackOnly(req: Request, res: Response): void {
  if (!checkSignature(req, res)) return;
  res.status(200).json({});
}

export function slackWebhookRoutes(): Router {
  const router = Router();
  router.post('/slack/events', wrap(eventsWebhook));
  router.post('/slack/interactivity', wrap(ackOnly));
  router.post('/slack/commands', wrap(ackOnly));
  return router;
}

// ── OAuth ───────────────────────────────────────────────────────────────────

async function oauthCallback(req: Request, res: Response): Promise<void> {
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const error = typeof req.query.error === 'string' ? req.query.error : '';

  // Solo para poder redirigir al returnUrl aun cuando la sesión ya no sea válida.
  const session = state
    ? await prisma.setupSession.findUnique({ where: { id: state }, select: { returnUrl: true, channel: true } })
    : null;

  const fail = async (reason: string): Promise<void> => {
    logger.warn({ reason, state }, 'slack: onboarding falló');
    if (state) await failSetupSession(state, reason).catch(() => undefined);
    if (session) {
      finishRedirect(session, res, { status: 'failed', reason });
      return;
    }
    res.status(400).type('html').send(renderErrorPage(reason));
  };

  if (error || !code || !state) {
    await fail(error || 'missing_code');
    return;
  }

  try {
    const { connection, session: setup } = await completeSlackConnect({ code, state });
    finishRedirect(setup, res, { status: 'connected', connectionId: connection.id });
  } catch (err) {
    await fail(err instanceof AppError ? err.message : 'slack_connect_failed');
  }
}

export function slackOAuthRoutes(): Router {
  const router = Router();
  router.get('/slack/callback', wrap(oauthCallback));
  return router;
}
