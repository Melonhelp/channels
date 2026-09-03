/**
 * Webhook de Instagram (GET verify + POST eventos) y las dos patas OAuth.
 *
 * **Acá vive el demux.** Meta manda los DMs de TODAS las cuentas conectadas a
 * esta única URL — no hay una URL por cuenta como en Kapso. El ruteo lo hacemos
 * con `entry[].id` (el Instagram Business ID de la cuenta) contra
 * `Connection.externalId`. Si no matchea, el evento se descarta con un warn.
 *
 * Seguridad: HMAC-SHA256 del body CRUDO con el **app secret**, comparado
 * timing-safe contra `X-Hub-Signature-256` (`sha256=<hex>`). Fail-closed: sin
 * secret respondemos 503 en vez de aceptar sin validar, porque esta URL es
 * pública y conocida por Meta.
 */
import { Router } from 'express';

import { loadEnv } from '../../config/env';
import { findByExternalId } from '../../core/connections.service';
import { enqueueEcho, ingestInbound } from '../../core/inbound.service';
import type { InboundMediaInput, MediaKind } from '../../core/types';
import { failSetupSession, finishRedirect, loadSetupSession } from '../../core/setup.service';
import { hmacHex, safeEqual } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { rawBodyOf, queryString, wrap } from '../../shared/http';
import { logger } from '../../shared/logger';
import { renderErrorPage } from '../connect/layout';

import { authorizeRedirect, completeConnect, resolveStateSession } from './service';

// ── Tipos del payload de Meta ────────────────────────────────────────────────

export interface IgAttachment {
  /** image | video | audio | file | share | story_mention | (reel, ig_reel…) */
  type?: string;
  payload?: { url?: string; title?: string };
}

export interface IgMessaging {
  sender?: { id?: string };
  recipient?: { id?: string };
  /** Epoch en MILISEGUNDOS (a diferencia de WhatsApp, que manda segundos). */
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    attachments?: IgAttachment[];
    is_deleted?: boolean;
    is_unsupported?: boolean;
  };
  /** Eventos que ignoramos, presentes para poder distinguirlos en el log. */
  reaction?: unknown;
  read?: unknown;
  postback?: unknown;
}

export interface IgChange {
  field?: string;
  value?: IgMessaging;
}

export interface IgEntry {
  /** Id de la cuenta de Instagram del negocio — la clave de ruteo. */
  id?: string;
  time?: number;
  messaging?: IgMessaging[];
  changes?: IgChange[];
}

export interface IgWebhookBody {
  object?: string;
  entry?: IgEntry[];
}

// ── Helpers puros (testeados sin DB) ─────────────────────────────────────────

/**
 * Normaliza un entry a su lista de eventos de mensajería soportando los DOS
 * formatos: `messaging[]` (Messenger) y `changes[{field:'messages', value}]`
 * (Instagram con login de Instagram — el que usa Meta hoy). Vimos los dos en
 * producción según la versión de la app, así que aceptamos ambos.
 */
export function extractMessagingEvents(entry: IgEntry): IgMessaging[] {
  return [
    ...(entry.messaging ?? []),
    ...(entry.changes ?? []).filter((c) => c.field === 'messages' && c.value).map((c) => c.value as IgMessaging),
  ];
}

/**
 * Adjuntos de Meta → media del núcleo. No descargamos nada acá: la URL firmada
 * queda en el MediaRef y se baja on-demand desde `GET /v1/media/:id`.
 * `share` y `story_mention` (respuestas a historias, posts compartidos) no
 * tienen un kind propio: van como archivo con nombre `share`.
 */
export function mapAttachments(attachments: IgAttachment[] | undefined): InboundMediaInput[] {
  const out: InboundMediaInput[] = [];
  for (const a of attachments ?? []) {
    const url = a.payload?.url;
    if (!url) continue;
    const type = a.type ?? '';
    const kind: MediaKind = type === 'image' || type === 'video' || type === 'audio' ? type : 'file';
    const isShare = type === 'share' || type === 'story_mention';
    out.push({
      kind,
      ...(isShare ? { filename: 'share' } : {}),
      ref: { provider: 'INSTAGRAM', url },
    });
  }
  return out;
}

/** Firma de Meta: `X-Hub-Signature-256: sha256=<hex hmac(app_secret, raw)>`. */
export function verifyInstagramSignature(raw: Buffer, header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const [algo, signature] = header.split('=');
  if (algo !== 'sha256' || !signature) return false;
  return safeEqual(signature, hmacHex(secret, raw));
}

// ── Webhook ──────────────────────────────────────────────────────────────────

/** Procesa un entry ya ruteado. Aislado para que un evento roto no tire el lote. */
async function handleEntry(entry: IgEntry): Promise<void> {
  const igUserId = entry.id;
  if (!igUserId) return;

  const conn = await findByExternalId('INSTAGRAM', igUserId);
  if (!conn) {
    // Cuenta desconocida: normalmente una conexión eliminada que nunca se
    // desuscribió del webhook. No hay a quién entregarle el mensaje.
    logger.warn({ igUserId }, 'instagram webhook: DM para una cuenta desconocida — ignorado');
    return;
  }

  for (const ev of extractMessagingEvents(entry)) {
    const m = ev.message;
    if (!m) {
      // Reacciones, acuses de lectura y postbacks: no son mensajes.
      logger.debug(
        {
          igUserId,
          reaction: Boolean(ev.reaction),
          read: Boolean(ev.read),
          postback: Boolean(ev.postback),
        },
        'instagram webhook: evento sin mensaje — ignorado',
      );
      continue;
    }
    if (m.is_deleted || m.is_unsupported) continue;

    const providerMessageId = m.mid;
    if (!providerMessageId) continue;

    const media = mapAttachments(m.attachments);
    const text = m.text ?? '';
    // Texto vacío se acepta solo si hay adjunto (una foto sin caption).
    if (!text.trim() && media.length === 0) continue;

    const timestamp = typeof ev.timestamp === 'number' ? new Date(ev.timestamp) : undefined;

    if (m.is_echo) {
      // Lo escribió el equipo desde la app de Instagram. Se difiere para que, si
      // en realidad fue un envío nuestro, su providerMessageId ya esté guardado
      // y el echo-check lo descarte.
      const toIgsid = ev.recipient?.id;
      if (!toIgsid) continue;
      await enqueueEcho({
        connectionId: conn.id,
        direction: 'echo',
        providerMessageId,
        peer: { id: toIgsid },
        text,
        ...(media.length ? { media } : {}),
        ...(timestamp ? { timestamp } : {}),
        raw: ev,
      });
      continue;
    }

    const fromIgsid = ev.sender?.id;
    if (!fromIgsid) continue;
    await ingestInbound({
      connectionId: conn.id,
      direction: 'inbound',
      providerMessageId,
      peer: { id: fromIgsid },
      text,
      ...(media.length ? { media } : {}),
      ...(timestamp ? { timestamp } : {}),
      raw: ev,
    });
  }
}

export function instagramWebhookRoutes(): Router {
  const r = Router();

  /**
   * GET /webhooks/instagram — verificación de Meta. Pega una sola vez al guardar
   * la URL en el panel y espera el `hub.challenge` en **texto plano**.
   */
  r.get('/instagram', (req, res) => {
    const expected = loadEnv().INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
    if (!expected) {
      res.status(503).end();
      return;
    }
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (mode === 'subscribe' && typeof token === 'string' && safeEqual(token, expected) && typeof challenge === 'string') {
      res.status(200).type('text/plain').send(challenge);
      return;
    }
    logger.warn({ mode }, 'instagram webhook: verificación fallida');
    res.status(403).end();
  });

  /** POST /webhooks/instagram — eventos de mensajería. */
  r.post(
    '/instagram',
    wrap(async (req, res) => {
      const secret = loadEnv().INSTAGRAM_APP_SECRET;
      if (!secret) {
        res.status(503).end();
        return;
      }
      const raw = rawBodyOf(req);
      if (!raw || !verifyInstagramSignature(raw, req.header('x-hub-signature-256'), secret)) {
        res.status(401).end();
        return;
      }

      // 200 inmediato: Meta reintenta ante no-2xx y deshabilita webhooks que
      // fallan seguido. El procesamiento sigue después de responder.
      res.status(200).end();

      const body = req.body as IgWebhookBody;
      if (body?.object && body.object !== 'instagram') return;

      for (const entry of body?.entry ?? []) {
        try {
          await handleEntry(entry);
        } catch (err) {
          logger.error({ err, igUserId: entry?.id }, 'instagram webhook: error procesando entry');
        }
      }
    }),
  );

  return r;
}

// ── OAuth ────────────────────────────────────────────────────────────────────

export function instagramOAuthRoutes(): Router {
  const r = Router();

  /** GET /oauth/instagram/authorize/:token — botón de la página hospedada. */
  r.get(
    '/instagram/authorize/:token',
    wrap(async (req, res) => {
      const session = await loadSetupSession(String(req.params.token), 'INSTAGRAM');
      if (!session) {
        res.status(400).type('html').send(renderErrorPage('setup_link_invalid'));
        return;
      }
      authorizeRedirect(session, res);
    }),
  );

  /** GET /oauth/instagram/callback — vuelta de Meta con `code` o `error`. */
  r.get(
    '/instagram/callback',
    wrap(async (req, res) => {
      const state = queryString(req, 'state');
      const code = queryString(req, 'code');
      const oauthError = queryString(req, 'error_reason') ?? queryString(req, 'error');

      const session = await resolveStateSession(state);
      if (!session) {
        // Sin sesión no hay returnUrl al que volver: página de error.
        res.status(400).type('html').send(renderErrorPage('invalid_state'));
        return;
      }

      if (oauthError) {
        const reason = oauthError === 'user_denied' ? 'user_denied' : 'oauth_error';
        await failSetupSession(session.id, reason);
        finishRedirect(session, res, { status: 'failed', reason });
        return;
      }
      if (!code) {
        await failSetupSession(session.id, 'missing_code');
        finishRedirect(session, res, { status: 'failed', reason: 'missing_code' });
        return;
      }

      try {
        const { connection } = await completeConnect({ code, state: state as string });
        finishRedirect(session, res, { status: 'connected', connectionId: connection.id });
      } catch (err) {
        const reason = err instanceof AppError ? err.message : 'connect_failed';
        logger.error({ err, sessionId: session.id }, 'instagram: el callback falló');
        await failSetupSession(session.id, reason).catch(() => undefined);
        finishRedirect(session, res, { status: 'failed', reason });
      }
    }),
  );

  return r;
}
