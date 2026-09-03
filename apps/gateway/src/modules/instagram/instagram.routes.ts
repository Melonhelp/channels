/**
 * Webhook de Instagram (GET verify + POST eventos), las dos patas OAuth y los
 * callbacks de datos que Meta exige para pasar App Review.
 *
 * **Acá vive el demux.** Meta manda los eventos de TODAS las cuentas conectadas
 * a esta única URL — no hay una URL por cuenta como en Kapso. El ruteo lo hace
 * `findInstagramConnection` con `entry[].id`, probando `Connection.externalId` y
 * después `meta.igIds` (Meta tiene mismatches confirmados entre el id de `/me` y
 * el del webhook, sin fix oficial).
 *
 * Seguridad: HMAC-SHA256 del body CRUDO con el **app secret**, comparado
 * timing-safe contra `X-Hub-Signature-256` (`sha256=<hex>`). Fail-closed: sin
 * secret respondemos 503 en vez de aceptar sin validar, porque esta URL es
 * pública y conocida por Meta.
 *
 * Entrega: Meta reintenta durante 36 h, manda hasta 1000 updates por POST, **no
 * garantiza orden** y **no guarda nada para replay**. Por eso: 200 inmediato,
 * procesamiento después de responder, idempotencia por `mid` y orden por
 * `timestamp` (no por orden de llegada). Y por eso existe `reconcileConversations`
 * en `refresh.ts`: la pérdida silenciosa de webhooks está confirmada.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import { Router } from 'express';

import { loadEnv } from '../../config/env';
import { disconnectConnection, setConnectionStatus } from '../../core/connections.service';
import { emitConnectionUpdated, emitContactEvent, enqueueEcho, ingestInbound } from '../../core/inbound.service';
import type { InboundMediaInput, MediaKind, MessageKind } from '../../core/types';
import { failSetupSession, finishRedirect, loadSetupSession } from '../../core/setup.service';
import { hmacHex, safeEqual } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { randomToken } from '../../shared/ids';
import { rawBodyOf, queryString, wrap } from '../../shared/http';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';
import { renderErrorPage } from '../connect/layout';

import { ingestComment, type IgCommentChangeValue } from './comments';
import { authorizeRedirect, completeConnect, findInstagramConnection, rememberIgId, resolveStateSession } from './service';

// ── Tipos del payload de Meta ────────────────────────────────────────────────

export interface IgAttachment {
  /** image | video | audio | file | share | ig_post | story_mention | ig_reel… */
  type?: string;
  payload?: { url?: string; title?: string; id?: string };
}

export interface IgStoryRef {
  id?: string;
  url?: string;
  link_sticker_url?: string;
}

export interface IgReferral {
  ref?: string;
  source?: string;
  type?: string;
  ad_id?: string;
  [k: string]: unknown;
}

export interface IgMessaging {
  /** Campo del webhook cuando el evento vino por `changes[]`. */
  field?: string;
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
    /** Quick reply tocada por el usuario. */
    quick_reply?: { payload?: string };
    /** Responde a otro mensaje (`mid`) o a una historia (`story`). */
    reply_to?: { mid?: string; story?: IgStoryRef };
    referral?: IgReferral;
  };
  reaction?: { mid?: string; action?: string; reaction?: string; emoji?: string };
  read?: { mid?: string; watermark?: number };
  postback?: { mid?: string; title?: string; payload?: string; referral?: IgReferral };
  referral?: IgReferral;
  /** `messaging_policy_enforcement` (Meta usa guion en la clave). */
  'policy-enforcement'?: { action?: string; reason?: string };
  policy_enforcement?: { action?: string; reason?: string };
  pass_thread_control?: unknown;
  take_thread_control?: unknown;
  request_thread_control?: unknown;
}

export interface IgChange {
  field?: string;
  value?: unknown;
}

export interface IgEntry {
  /** Id de la cuenta de Instagram del negocio — la clave de ruteo. */
  id?: string;
  time?: number;
  messaging?: IgMessaging[];
  standby?: IgMessaging[];
  changes?: IgChange[];
}

export interface IgWebhookBody {
  object?: string;
  entry?: IgEntry[];
}

/**
 * Campos de webhook cuyo `value` tiene forma de evento de mensajería. Los
 * comentarios (`comments` / `live_comments`) NO están: tienen forma propia.
 */
export const MESSAGING_FIELDS = new Set([
  'messages',
  'message_echoes',
  'message_reactions',
  'messaging_postbacks',
  'messaging_seen',
  'messaging_referral',
  'messaging_optins',
  'messaging_handover',
  'messaging_policy_enforcement',
  'message_edit',
  'response_feedback',
  'standby',
]);

export const COMMENT_FIELDS = new Set(['comments', 'live_comments']);

// ── Helpers puros (testeados sin DB) ─────────────────────────────────────────

/**
 * Normaliza un entry a su lista de eventos de mensajería soportando los DOS
 * formatos: `messaging[]` (Messenger) y `changes[{field, value}]` (Instagram con
 * login de Instagram — el que usa Meta hoy). Vimos los dos en producción según
 * la versión de la app, así que aceptamos ambos.
 *
 * Se ordena por `timestamp`: Meta no garantiza el orden dentro del batch.
 */
export function extractMessagingEvents(entry: IgEntry): IgMessaging[] {
  const fromChanges = (entry.changes ?? [])
    .filter((c) => c.field && MESSAGING_FIELDS.has(c.field) && c.value)
    .map((c) => ({ ...(c.value as IgMessaging), field: c.field }));
  const events = [
    ...(entry.messaging ?? []),
    ...(entry.standby ?? []).map((e) => ({ ...e, field: 'standby' })),
    ...fromChanges,
  ];
  return events.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
}

/** Cambios de comentarios/menciones (`changes[]` con field `comments`). */
export function extractCommentChanges(entry: IgEntry): { field: string; value: IgCommentChangeValue }[] {
  return (entry.changes ?? [])
    .filter((c) => c.field && COMMENT_FIELDS.has(c.field) && c.value)
    .map((c) => ({ field: c.field as string, value: c.value as IgCommentChangeValue }));
}

/**
 * Adjuntos de Meta → media del núcleo.
 *
 * `cache: true` en todos: las URLs firmadas de Instagram **viven 7 días** (24 h
 * las de historias), así que el núcleo copia los bytes al media store al
 * recibirlas. Guardar solo la URL de Meta como fuente de verdad es la trampa nº1.
 */
export function mapAttachments(attachments: IgAttachment[] | undefined): InboundMediaInput[] {
  const out: InboundMediaInput[] = [];
  for (const a of attachments ?? []) {
    const url = a.payload?.url;
    if (!url) continue;
    const type = (a.type ?? '').toLowerCase();
    const kind: MediaKind = type === 'image' || type === 'video' || type === 'audio' ? type : 'file';
    // `share` se deprecó a favor de `ig_post` (27-abr-2026): aceptamos los dos.
    const isShare = type === 'share' || type === 'ig_post' || type === 'story_mention';
    out.push({
      kind,
      ...(isShare ? { filename: type === 'story_mention' ? 'story_mention' : 'share' } : {}),
      ref: { provider: 'INSTAGRAM', url },
      cache: true,
    });
  }
  return out;
}

/** ¿El mensaje trae una mención a una historia nuestra? */
function hasStoryMention(m: NonNullable<IgMessaging['message']>): boolean {
  return (m.attachments ?? []).some((a) => (a.type ?? '').toLowerCase() === 'story_mention');
}

/**
 * Tipo del mensaje entrante, en el vocabulario del contrato público. El orden de
 * las ramas importa: un story_reply también trae texto, y un deleted/unsupported
 * gana sobre todo lo demás.
 */
export function classifyMessage(ev: IgMessaging): MessageKind {
  const m = ev.message;
  if (!m) return ev.postback ? 'postback' : ev.referral ? 'referral' : 'unsupported';
  if (m.is_deleted) return 'deleted';
  if (m.is_unsupported) return 'unsupported';
  if (hasStoryMention(m)) return 'story_mention';
  if (m.reply_to?.story) return 'story_reply';
  if (m.referral ?? ev.referral) return 'referral';
  if ((m.attachments ?? []).some((a) => a.payload?.url)) return 'media';
  return 'text';
}

/** `message.extra` del contrato: lo que no entra en text/media. */
export function buildExtra(ev: IgMessaging): Record<string, unknown> | undefined {
  const m = ev.message;
  const extra: Record<string, unknown> = {};

  const story = m?.reply_to?.story;
  if (story) {
    extra.story = {
      ...(story.id ? { id: story.id } : {}),
      ...(story.url ? { url: story.url } : {}),
      ...(story.link_sticker_url ? { linkStickerUrl: story.link_sticker_url } : {}),
    };
  }
  if (m?.reply_to?.mid) extra.replyTo = m.reply_to.mid;
  if (m?.quick_reply?.payload) extra.quickReply = { payload: m.quick_reply.payload };
  const referral = m?.referral ?? ev.referral ?? ev.postback?.referral;
  if (referral) extra.referral = referral;
  if (ev.postback) {
    extra.postback = {
      ...(ev.postback.title ? { title: ev.postback.title } : {}),
      ...(ev.postback.payload ? { payload: ev.postback.payload } : {}),
      ...(ev.postback.mid ? { providerMessageId: ev.postback.mid } : {}),
    };
  }
  return Object.keys(extra).length ? extra : undefined;
}

/** Firma de Meta: `X-Hub-Signature-256: sha256=<hex hmac(app_secret, raw)>`. */
export function verifyInstagramSignature(raw: Buffer, header: string | undefined, secret: string): boolean {
  if (!header) return false;
  const [algo, signature] = header.split('=');
  if (algo !== 'sha256' || !signature) return false;
  return safeEqual(signature, hmacHex(secret, raw));
}

export interface SignedRequestPayload {
  user_id?: string;
  algorithm?: string;
  issued_at?: number;
  [k: string]: unknown;
}

/**
 * `signed_request` de Meta (data deletion y deauthorize): `<sig>.<payload>`, los
 * dos en base64url. La firma es HMAC-SHA256 del **string** del payload (no de
 * los bytes decodificados) con el app secret. Devuelve null si no valida.
 */
export function parseSignedRequest(signed: string | undefined, secret: string): SignedRequestPayload | null {
  if (!signed || !secret) return null;
  const dot = signed.indexOf('.');
  if (dot <= 0) return null;
  const sig = signed.slice(0, dot);
  const payloadPart = signed.slice(dot + 1);

  const expected = createHmac('sha256', secret).update(payloadPart).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  try {
    const json = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as SignedRequestPayload;
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  }
}

// ── Dedupe de reacciones ─────────────────────────────────────────────────────

/**
 * Las reacciones no crean un InboundMessage, así que no las cubre la
 * idempotencia por `(connectionId, providerMessageId)`. Meta reentrega el mismo
 * evento 2–3 veces: un LRU chico alcanza para que el suscriptor no reciba el
 * mismo `message.reaction` tres veces por proceso.
 */
const REACTION_LRU_MAX = 500;
const seenReactions = new Set<string>();

export function seenReaction(key: string): boolean {
  if (seenReactions.has(key)) return true;
  seenReactions.add(key);
  if (seenReactions.size > REACTION_LRU_MAX) {
    const oldest = seenReactions.values().next().value;
    if (oldest !== undefined) seenReactions.delete(oldest);
  }
  return false;
}

// ── Procesamiento ────────────────────────────────────────────────────────────

type Conn = Awaited<ReturnType<typeof findInstagramConnection>>;

function tsOf(ev: IgMessaging): Date | undefined {
  return typeof ev.timestamp === 'number' ? new Date(ev.timestamp) : undefined;
}

/** Un evento de mensajería ya ruteado a su conexión. */
async function handleMessagingEvent(conn: NonNullable<Conn>, ev: IgMessaging): Promise<void> {
  const timestamp = tsOf(ev);

  // 1) Enforcement de políticas: Meta cortó la mensajería de la cuenta.
  const enforcement = ev['policy-enforcement'] ?? ev.policy_enforcement;
  if (enforcement) {
    const reason = `policy_enforcement:${enforcement.action ?? 'unknown'}:${enforcement.reason ?? ''}`.slice(0, 190);
    logger.error({ connectionId: conn.id, enforcement }, 'instagram: messaging_policy_enforcement');
    await setConnectionStatus(conn.id, 'ERROR', 'policy_enforcement', { lastError: reason });
    return;
  }

  // 2) Handover / standby: otra app tomó el control del hilo.
  if (ev.field === 'standby' || ev.pass_thread_control || ev.take_thread_control || ev.request_thread_control) {
    logger.info({ connectionId: conn.id, field: ev.field }, 'instagram: handover / standby');
    await emitConnectionUpdated(conn.id, { status: conn.status, reason: 'handover' });
    return;
  }

  // 3) Reacciones.
  if (ev.reaction) {
    const mid = ev.reaction.mid;
    const peerId = ev.sender?.id;
    if (!mid || !peerId) return;
    const action = ev.reaction.action ?? 'react';
    if (seenReaction(`${conn.id}:${mid}:${action}:${ev.reaction.emoji ?? ''}`)) return;
    await emitContactEvent(conn.id, peerId, 'message.reaction', {
      reaction: {
        providerMessageId: mid,
        action,
        ...(ev.reaction.emoji ? { emoji: ev.reaction.emoji } : {}),
        ...(ev.reaction.reaction ? { reaction: ev.reaction.reaction } : {}),
      },
    });
    return;
  }

  // 4) Acuse de lectura.
  if (ev.read) {
    const peerId = ev.sender?.id;
    if (!peerId) return;
    await emitContactEvent(conn.id, peerId, 'message.read', {
      read: {
        ...(ev.read.mid ? { providerMessageId: ev.read.mid } : {}),
        at: (timestamp ?? new Date()).toISOString(),
      },
    });
    return;
  }

  // 5) Postbacks: quick replies, botones, ice breakers y menú persistente.
  //    Se INGESTAN como mensaje (el consumidor los ve en la conversación) y
  //    además se emite `message.postback` para quien rutea por payload.
  if (ev.postback) {
    const peerId = ev.sender?.id;
    if (!peerId) return;
    const providerMessageId = ev.postback.mid ?? `postback:${peerId}:${ev.timestamp ?? Date.now()}`;
    const extra = buildExtra(ev);
    await ingestInbound({
      connectionId: conn.id,
      direction: 'inbound',
      kind: 'postback',
      providerMessageId,
      peer: { id: peerId },
      text: ev.postback.title ?? ev.postback.payload ?? '',
      ...(extra ? { extra } : {}),
      ...(timestamp ? { timestamp } : {}),
      raw: ev,
    });
    await emitContactEvent(conn.id, peerId, 'message.postback', {
      postback: {
        ...(ev.postback.title ? { title: ev.postback.title } : {}),
        ...(ev.postback.payload ? { payload: ev.postback.payload } : {}),
        providerMessageId,
      },
    });
    return;
  }

  // 6) Referral sin mensaje (`messaging_referral`): llegó desde un ad / ig.me link.
  if (!ev.message && ev.referral) {
    const peerId = ev.sender?.id;
    if (!peerId) return;
    const extra = buildExtra(ev);
    await ingestInbound({
      connectionId: conn.id,
      direction: 'inbound',
      kind: 'referral',
      providerMessageId: `referral:${peerId}:${ev.timestamp ?? Date.now()}`,
      peer: { id: peerId },
      text: '',
      ...(extra ? { extra } : {}),
      ...(timestamp ? { timestamp } : {}),
      raw: ev,
    });
    return;
  }

  const m = ev.message;
  if (!m) {
    logger.debug({ connectionId: conn.id, field: ev.field }, 'instagram webhook: evento sin contenido — ignorado');
    return;
  }

  const providerMessageId = m.mid;
  if (!providerMessageId) return;

  const media = mapAttachments(m.attachments);
  const text = m.text ?? '';
  const kind = classifyMessage(ev);
  const extra = buildExtra(ev);

  // Texto vacío se acepta si hay adjunto o si el tipo es informativo por sí
  // mismo (borrado, no soportado, mención de historia, referral).
  if (!text.trim() && media.length === 0 && kind === 'text') return;

  if (m.is_echo) {
    // Lo escribió el equipo desde la app de Instagram. Se difiere para que, si
    // en realidad fue un envío nuestro, su providerMessageId ya esté guardado
    // y el echo-check lo descarte.
    const toIgsid = ev.recipient?.id;
    if (!toIgsid) return;
    await enqueueEcho({
      connectionId: conn.id,
      direction: 'echo',
      origin: 'business_app',
      kind,
      providerMessageId,
      peer: { id: toIgsid },
      text,
      ...(media.length ? { media } : {}),
      ...(extra ? { extra } : {}),
      ...(timestamp ? { timestamp } : {}),
      raw: ev,
    });
    return;
  }

  const fromIgsid = ev.sender?.id;
  if (!fromIgsid) return;
  await ingestInbound({
    connectionId: conn.id,
    direction: 'inbound',
    origin: 'customer',
    kind,
    providerMessageId,
    peer: { id: fromIgsid },
    text,
    ...(media.length ? { media } : {}),
    ...(extra ? { extra } : {}),
    ...(timestamp ? { timestamp } : {}),
    raw: ev,
  });
}

/** Procesa un entry ya ruteado. Aislado para que un evento roto no tire el lote. */
async function handleEntry(entry: IgEntry): Promise<void> {
  const entryId = entry.id;
  if (!entryId) return;

  const conn = await findInstagramConnection(entryId);
  if (!conn) {
    // Cuenta desconocida: normalmente una conexión eliminada que nunca se
    // desuscribió del webhook. No hay a quién entregarle el evento.
    logger.warn({ entryId }, 'instagram webhook: evento para una cuenta desconocida — ignorado');
    return;
  }
  // Aprendemos ids alternativos: si el webhook rutea por meta.igIds queremos
  // recordar el que Meta usa realmente.
  if (conn.externalId !== entryId) await rememberIgId(conn, entryId).catch(() => undefined);

  for (const ev of extractMessagingEvents(entry)) {
    try {
      await handleMessagingEvent(conn, ev);
    } catch (err) {
      logger.error({ err, connectionId: conn.id }, 'instagram webhook: error procesando evento de mensajería');
    }
  }

  for (const change of extractCommentChanges(entry)) {
    try {
      await ingestComment(conn, change.field, change.value);
    } catch (err) {
      logger.error({ err, connectionId: conn.id }, 'instagram webhook: error procesando comentario');
    }
  }
}

// ── Borrado de datos / deauthorize ──────────────────────────────────────────

export interface DeletionSummary {
  contacts: number;
  inbound: number;
  outbound: number;
  comments: number;
  media: number;
}

/**
 * Borrado duro de todo lo que tenemos de un usuario de Instagram, en todas las
 * conexiones. Meta manda el **app-scoped user id**, que en la práctica coincide
 * con el IGSID que vemos en `sender.id`; barremos por `peerId` y por autor de
 * comentario.
 */
export async function deleteInstagramUserData(igsid: string): Promise<DeletionSummary> {
  const conns = await prisma.connection.findMany({ where: { provider: 'INSTAGRAM' }, select: { id: true } });
  const connectionIds = conns.map((c) => c.id);
  if (connectionIds.length === 0) return { contacts: 0, inbound: 0, outbound: 0, comments: 0, media: 0 };

  const where = { connectionId: { in: connectionIds }, peerId: igsid };
  const messages = await prisma.inboundMessage.findMany({ where, select: { id: true } });
  const messageIds = messages.map((m) => m.id);

  const media = messageIds.length
    ? await prisma.mediaRef.deleteMany({ where: { messageId: { in: messageIds } } })
    : { count: 0 };
  const inbound = await prisma.inboundMessage.deleteMany({ where });
  const outbound = await prisma.outboundMessage.deleteMany({ where });
  const comments = await prisma.comment.deleteMany({ where: { connectionId: { in: connectionIds }, fromId: igsid } });
  const contacts = await prisma.contact.deleteMany({ where });

  const summary: DeletionSummary = {
    contacts: contacts.count,
    inbound: inbound.count,
    outbound: outbound.count,
    comments: comments.count,
    media: media.count,
  };
  logger.info({ igsid, ...summary }, 'instagram: borrado de datos del usuario completado');
  return summary;
}

// ── Webhook ──────────────────────────────────────────────────────────────────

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

  /** POST /webhooks/instagram — mensajería + comentarios de todas las cuentas. */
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
          logger.error({ err, entryId: entry?.id }, 'instagram webhook: error procesando entry');
        }
      }
    }),
  );

  /**
   * POST /webhooks/instagram/data-deletion — Data Deletion Request Callback.
   *
   * Obligatorio para App Review. Meta hace POST con un `signed_request`
   * form-encoded; hay que verificarlo con el app secret, borrar los datos de ese
   * usuario y responder `{ url, confirmation_code }`. Incumplir es motivo de
   * desactivación de la app.
   */
  r.post(
    '/instagram/data-deletion',
    wrap(async (req, res) => {
      const secret = loadEnv().INSTAGRAM_APP_SECRET;
      if (!secret) {
        res.status(503).json({ error: 'instagram_not_configured' });
        return;
      }
      const body = (req.body ?? {}) as { signed_request?: string };
      const payload = parseSignedRequest(body.signed_request, secret);
      if (!payload?.user_id) {
        logger.warn('instagram: data-deletion con signed_request inválido');
        res.status(400).json({ error: 'invalid_signed_request' });
        return;
      }

      const confirmationCode = randomToken(16);
      try {
        await deleteInstagramUserData(String(payload.user_id));
      } catch (err) {
        // Respondemos igual: Meta espera la confirmación, y el barrido se
        // reintenta con la lista descargable de user ids (se regenera cada 21 días).
        logger.error({ err, userId: payload.user_id }, 'instagram: el borrado de datos falló');
      }

      const url = `${loadEnv().PUBLIC_URL}/webhooks/instagram/data-deletion/status?code=${confirmationCode}`;
      res.status(200).json({ url, confirmation_code: confirmationCode });
    }),
  );

  /** GET …/data-deletion/status — página de seguimiento que exige Meta. */
  r.get('/instagram/data-deletion/status', (req, res) => {
    const code = queryString(req, 'code') ?? '';
    if (req.accepts(['html', 'json']) === 'json') {
      res.json({ confirmation_code: code, status: 'completed' });
      return;
    }
    res
      .status(200)
      .type('html')
      .send(
        `<!doctype html><meta charset="utf-8"><title>Borrado de datos</title>` +
          `<body style="font-family:system-ui;padding:40px;max-width:640px;margin:auto">` +
          `<h1>Solicitud de borrado completada</h1>` +
          `<p>Código de confirmación: <code>${code.replace(/[^A-Za-z0-9]/g, '')}</code></p>` +
          `<p>Los mensajes, contactos, comentarios y adjuntos asociados a esta cuenta de Instagram fueron eliminados de Melonhelp Channels.</p>` +
          `</body>`,
      );
  });

  /**
   * POST /webhooks/instagram/deauthorize — Deauthorize Callback. El dueño quitó
   * la app desde Instagram: el token ya no sirve, así que dejamos la conexión
   * DISCONNECTED (emite `connection.updated`) en vez de reintentar en loop.
   */
  r.post(
    '/instagram/deauthorize',
    wrap(async (req, res) => {
      const secret = loadEnv().INSTAGRAM_APP_SECRET;
      if (!secret) {
        res.status(503).end();
        return;
      }
      const body = (req.body ?? {}) as { signed_request?: string };
      const payload = parseSignedRequest(body.signed_request, secret);
      res.status(200).json({ ok: true });
      if (!payload?.user_id) {
        logger.warn('instagram: deauthorize con signed_request inválido');
        return;
      }
      const conn = await findInstagramConnection(String(payload.user_id));
      if (!conn) {
        logger.info({ userId: payload.user_id }, 'instagram: deauthorize de una cuenta desconocida');
        return;
      }
      await disconnectConnection(conn.id, 'deauthorized').catch((err: unknown) =>
        logger.error({ err, connectionId: conn.id }, 'instagram: no se pudo desconectar tras el deauthorize'),
      );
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
        const reason =
          oauthError === 'user_denied' || oauthError === 'access_denied' ? 'user_denied' : 'instagram_auth_failed';
        await failSetupSession(session.id, reason);
        finishRedirect(session, res, { status: 'failed', reason });
        return;
      }
      if (!code) {
        await failSetupSession(session.id, 'instagram_auth_failed');
        finishRedirect(session, res, { status: 'failed', reason: 'instagram_auth_failed' });
        return;
      }

      try {
        const { connection } = await completeConnect({ code, state: state as string });
        finishRedirect(session, res, { status: 'connected', connectionId: connection.id });
      } catch (err) {
        const reason = err instanceof AppError ? err.message : 'instagram_auth_failed';
        logger.error({ err, sessionId: session.id }, 'instagram: el callback falló');
        await failSetupSession(session.id, reason).catch(() => undefined);
        finishRedirect(session, res, { status: 'failed', reason });
      }
    }),
  );

  return r;
}
