/**
 * Comentarios de Instagram (posts, reels y lives) — la segunda superficie del
 * canal, la que WhatsApp no tiene.
 *
 * Llegan por el webhook `comments` en formato `changes[]` (no `messaging[]`) y
 * son la puerta de entrada de las **private replies**: contestar por DM a quien
 * comentó es la única forma legal de iniciar una conversación en Instagram.
 * Sus reglas son estrictas y las aplicamos nosotros ANTES de llamar a Meta:
 *
 *   - 7 días desde el comentario (en Live, solo durante la emisión);
 *   - UN SOLO mensaje por comentario (`privateReplySentAt`);
 *   - no abre la ventana de 24 h: hasta que el usuario conteste, no se sigue.
 *
 * Idempotencia por `(connectionId, providerCommentId)`: Meta reenvía el mismo
 * cambio 2–3 veces y un doble disparo es la causa típica del `10900 Activity
 * already replied to`.
 *
 * **Menciones**: con Instagram Login no hay campo `mentions` — vienen dentro del
 * mismo webhook `comments`. Las distinguimos por el `@usuario` del negocio en el
 * texto; es heurístico y está documentado como tal.
 */
import type { Comment, Connection, Prisma } from '@prisma/client';

import { getCredentials } from '../../core/connections.service';
import { emitConnectionEvent } from '../../core/inbound.service';
import { AppError } from '../../shared/errors';
import { randomToken } from '../../shared/ids';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

import { getComment } from './client';
import type { InstagramCredentials } from './provider';

/** Ventana de private reply: 7 días desde el comentario. */
export const PRIVATE_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type CommentKind = 'comment' | 'mention' | 'live_comment';

/** `value` del webhook `comments` / `live_comments`. */
export interface IgCommentChangeValue {
  id?: string;
  text?: string;
  /** `add` | `edited` | `remove` (formato viejo: `verb` + `object_id`). */
  verb?: string;
  object_id?: string;
  parent_id?: string;
  created_time?: number | string;
  timestamp?: number | string;
  from?: { id?: string; username?: string };
  media?: { id?: string; media_product_type?: string; ad_id?: string };
  [k: string]: unknown;
}

/** Fecha del comentario: Meta manda epoch en segundos, ISO, o nada. */
export function commentDate(value: IgCommentChangeValue, fallback = new Date()): Date {
  const raw = value.created_time ?? value.timestamp;
  if (typeof raw === 'number') return new Date(raw > 1e12 ? raw : raw * 1000);
  if (typeof raw === 'string') {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return fallback;
}

/**
 * Clasifica el comentario. `live_comments` trae su propio field; una mención se
 * reconoce porque el texto arroba a la cuenta del negocio (Instagram Login no
 * expone un webhook `mentions` aparte).
 */
export function classifyComment(field: string, value: IgCommentChangeValue, businessUsername?: string | null): CommentKind {
  if (field === 'live_comments') return 'live_comment';
  const text = value.text ?? '';
  if (businessUsername && new RegExp(`@${businessUsername}\\b`, 'i').test(text)) return 'mention';
  return 'comment';
}

export interface IngestCommentResult {
  status: 'created' | 'duplicate' | 'ignored';
  comment?: Comment;
}

/** Vista pública de un comentario (GET …/comments y evento `comment.received`). */
export function publicComment(c: Comment) {
  return {
    id: c.id,
    providerCommentId: c.providerCommentId,
    mediaId: c.mediaId,
    parentId: c.parentId,
    from: { id: c.fromId, username: c.fromUsername },
    text: c.text,
    kind: c.kind,
    hidden: c.hidden,
    privateReplySentAt: c.privateReplySentAt,
    receivedAt: c.receivedAt.toISOString(),
  };
}

/**
 * Persiste un comentario del webhook y emite `comment.received`.
 *
 * Si el `value` viene sin texto (Meta manda a veces solo `verb`+`object_id`)
 * pedimos el detalle con `GET /<COMMENT_ID>`. Si ni siquiera hay id de
 * comentario, el evento se descarta: no hay nada accionable.
 */
export async function ingestComment(
  conn: Connection,
  field: string,
  value: IgCommentChangeValue,
): Promise<IngestCommentResult> {
  // Solo `value.id` es un id de comentario. En el formato viejo
  // (`{verb, object_id}`) el `object_id` es el id del MEDIA: no hay comentario
  // que persistir, solo un aviso de que algo cambió en ese post.
  const providerCommentId = value.id;
  if (!providerCommentId) {
    logger.debug({ connectionId: conn.id, field, verb: value.verb }, 'instagram: cambio de comentario sin id — ignorado');
    return { status: 'ignored' };
  }

  // Borrados: no creamos filas nuevas; si lo teníamos, lo dejamos como está
  // (el histórico sirve para auditar qué se respondió).
  if (value.verb === 'remove') {
    logger.info({ connectionId: conn.id, providerCommentId }, 'instagram: comentario borrado en Instagram');
    return { status: 'ignored' };
  }

  const existing = await prisma.comment.findUnique({
    where: { connectionId_providerCommentId: { connectionId: conn.id, providerCommentId } },
  });
  if (existing) return { status: 'duplicate', comment: existing };

  // Enriquecemos con la API solo si hace falta (el webhook suele traer el texto).
  let enriched = value;
  if (!value.text || !value.from?.id) {
    const token = getCredentials<InstagramCredentials>(conn)?.accessToken;
    if (token) {
      const detail = await getComment(providerCommentId, token);
      if (detail) {
        enriched = {
          ...value,
          text: value.text ?? detail.text,
          from: value.from ?? detail.from,
          parent_id: value.parent_id ?? detail.parent_id,
          media: value.media ?? detail.media,
          ...(detail.timestamp ? { created_time: value.created_time ?? detail.timestamp } : {}),
        };
      }
    }
  }

  const meta = (conn.meta as Record<string, unknown> | null) ?? {};
  const kind = classifyComment(field, enriched, typeof meta.username === 'string' ? meta.username : null);
  const receivedAt = commentDate(enriched);

  let comment: Comment;
  try {
    comment = await prisma.comment.create({
      data: {
        id: `cmt_${randomToken(12)}`,
        connectionId: conn.id,
        providerCommentId,
        mediaId: enriched.media?.id ?? enriched.object_id ?? null,
        parentId: enriched.parent_id ?? null,
        fromId: enriched.from?.id ?? null,
        fromUsername: enriched.from?.username ?? null,
        text: enriched.text ?? '',
        kind,
        raw: enriched as unknown as Prisma.InputJsonValue,
        receivedAt,
      },
    });
  } catch (err) {
    // Carrera entre dos entregas del mismo cambio.
    const again = await prisma.comment.findUnique({
      where: { connectionId_providerCommentId: { connectionId: conn.id, providerCommentId } },
    });
    if (again) return { status: 'duplicate', comment: again };
    throw err;
  }

  await emitConnectionEvent(conn.id, 'comment.received', { comment: publicComment(comment) });
  logger.info({ connectionId: conn.id, commentId: comment.id, kind }, 'instagram: comentario recibido');
  return { status: 'created', comment };
}

/**
 * Comentario de una conexión por su id de Meta o por el nuestro. Devuelve 404
 * si no es de esa conexión (nunca 403: no se filtra la existencia de otros).
 */
export async function requireComment(connectionId: string, commentId: string): Promise<Comment> {
  const byProvider = await prisma.comment.findUnique({
    where: { connectionId_providerCommentId: { connectionId, providerCommentId: commentId } },
  });
  if (byProvider) return byProvider;
  const byId = await prisma.comment.findUnique({ where: { id: commentId } });
  if (byId && byId.connectionId === connectionId) return byId;
  throw new AppError('NOT_FOUND', 'comment_not_found');
}

/**
 * ¿Se puede mandar una private reply? Las dos reglas de Meta, aplicadas antes de
 * gastar la llamada (y de quemar el único intento que hay por comentario).
 */
export function assertPrivateReplyAllowed(comment: Comment, now = new Date()): void {
  if (comment.privateReplySentAt) {
    throw new AppError('UNPROCESSABLE', 'already_replied', { sentAt: comment.privateReplySentAt.toISOString() });
  }
  if (now.getTime() - comment.receivedAt.getTime() > PRIVATE_REPLY_WINDOW_MS) {
    throw new AppError('UNPROCESSABLE', 'private_reply_invalid', {
      reason: 'comment_older_than_7_days',
      receivedAt: comment.receivedAt.toISOString(),
    });
  }
}

/** Marca el comentario como ya respondido por DM (el intento es único). */
export async function markPrivateReplySent(id: string): Promise<void> {
  await prisma.comment.update({ where: { id }, data: { privateReplySentAt: new Date() } });
}

export interface ListCommentsOptions {
  since?: Date;
  limit?: number;
  cursor?: string;
}

/** Comentarios almacenados de una conexión, más recientes primero. */
export async function listStoredComments(connectionId: string, opts: ListCommentsOptions = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const before = opts.cursor ? new Date(opts.cursor) : undefined;
  const rows = await prisma.comment.findMany({
    where: {
      connectionId,
      ...(opts.since ? { receivedAt: { gte: opts.since } } : {}),
      ...(before && !Number.isNaN(before.getTime()) ? { receivedAt: { lt: before } } : {}),
    },
    orderBy: { receivedAt: 'desc' },
    take: limit,
  });
  const last = rows.length === limit ? rows[rows.length - 1] : undefined;
  return { comments: rows.map(publicComment), nextCursor: last ? last.receivedAt.toISOString() : null };
}
