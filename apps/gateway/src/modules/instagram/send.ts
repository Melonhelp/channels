/**
 * Envíos ricos de Instagram: reacciones, quick replies, button/generic templates
 * y private replies.
 *
 * El camino normal de salida es `core/messages.service.sendMessage` (valida,
 * persiste QUEUED y encola el job `send`). Hoy ese servicio solo conoce
 * text/media/template/action, así que estos tipos se despachan acá: mismas
 * validaciones (conexión activa + ventana de 24 h), mismo `OutboundMessage` en
 * la tabla, mismos `kind` que ya declara el schema
 * (`reaction | quick_replies | buttons | generic | private_reply`).
 *
 * Diferencia con el camino del núcleo: **es síncrono**. La ruta v1 devuelve el
 * estado final (`sent`/error tipado) en vez de un 202 optimista, y por eso no se
 * emite `message.status` (no habría nada nuevo que contar).
 *
 * Cuando el núcleo acepte estos kinds, esta capa se borra: basta redirigir
 * `sendInstagramRich` a `sendMessage` y agregar los casos al `dispatch` del
 * `send.handler`. La forma del payload persistido ya es la que espera.
 */
import type { Connection, OutboundMessage, Prisma } from '@prisma/client';

import { getProvider } from '../../core/providers/registry';
import type {
  OutboundButton,
  OutboundGenericElement,
  OutboundQuickReply,
  OutboundReaction,
  SendOptions,
  SendResult,
} from '../../core/providers/registry';
import { AppError } from '../../shared/errors';
import { newId } from '../../shared/ids';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';
import { IG_HUMAN_AGENT_MS, windowState } from '../../core/window';

export type IgRichKind = 'reaction' | 'quick_replies' | 'buttons' | 'generic' | 'private_reply';

export interface RichSendInput {
  connectionId: string;
  /** IGSID del destinatario. En `private_reply` se resuelve por `commentId`. */
  to: string;
  kind: IgRichKind;
  text?: string;
  reaction?: OutboundReaction;
  quickReplies?: OutboundQuickReply[];
  buttons?: OutboundButton[];
  generic?: OutboundGenericElement[];
  /** `private_reply`: id del comentario al que se contesta por DM. */
  commentId?: string;
  options?: SendOptions;
  subscriberId?: string;
  actor?: string;
}

/** Tipos que necesitan la ventana de 24 h abierta (private_reply NO: la abre). */
const NEEDS_WINDOW: ReadonlySet<IgRichKind> = new Set(['reaction', 'quick_replies', 'buttons', 'generic']);

function assertWindow(conn: Connection, input: RichSendInput, contact: { lastInboundAt: Date | null; humanAgentUntil: Date | null }): void {
  if (!NEEDS_WINDOW.has(input.kind)) return;
  const now = new Date();
  const window = windowState(conn.channel, contact.lastInboundAt, now, contact.humanAgentUntil);
  if (window.open) return;
  // HUMAN_AGENT: 7 días desde el último mensaje del cliente, y solo si un humano
  // real está respondiendo (el suscriptor lo declara con `humanAgent: true`).
  if (
    input.options?.humanAgent === true &&
    contact.lastInboundAt &&
    now.getTime() - contact.lastInboundAt.getTime() <= IG_HUMAN_AGENT_MS
  ) {
    return;
  }
  throw new AppError('UNPROCESSABLE', 'window_expired', { window });
}

async function dispatch(conn: Connection, input: RichSendInput): Promise<SendResult> {
  const provider = getProvider(conn.provider);
  switch (input.kind) {
    case 'reaction': {
      if (!input.reaction?.providerMessageId) throw new AppError('BAD_REQUEST', 'reaction_message_id_required');
      if (!provider.sendReaction) throw new AppError('UNPROCESSABLE', 'reaction_not_supported');
      return provider.sendReaction(conn, input.to, input.reaction);
    }
    case 'quick_replies': {
      if (!input.text) throw new AppError('BAD_REQUEST', 'text_required');
      if (!input.quickReplies?.length) throw new AppError('BAD_REQUEST', 'quick_replies_required');
      if (!provider.sendQuickReplies) throw new AppError('UNPROCESSABLE', 'quick_replies_not_supported');
      return provider.sendQuickReplies(conn, input.to, input.text, input.quickReplies, input.options);
    }
    case 'buttons': {
      if (!input.text) throw new AppError('BAD_REQUEST', 'text_required');
      if (!input.buttons?.length) throw new AppError('BAD_REQUEST', 'buttons_required');
      if (!provider.sendButtons) throw new AppError('UNPROCESSABLE', 'buttons_not_supported');
      return provider.sendButtons(conn, input.to, input.text, input.buttons, input.options);
    }
    case 'generic': {
      if (!input.generic?.length) throw new AppError('BAD_REQUEST', 'elements_required');
      if (!provider.sendGeneric) throw new AppError('UNPROCESSABLE', 'generic_not_supported');
      return provider.sendGeneric(conn, input.to, input.generic, input.options);
    }
    case 'private_reply': {
      if (!input.commentId) throw new AppError('BAD_REQUEST', 'comment_id_required');
      if (!input.text) throw new AppError('BAD_REQUEST', 'text_required');
      if (!provider.sendPrivateReply) throw new AppError('UNPROCESSABLE', 'private_reply_not_supported');
      return provider.sendPrivateReply(conn, input.commentId, input.text);
    }
    default:
      throw new AppError('BAD_REQUEST', 'unknown_message_kind', { kind: input.kind });
  }
}

function payloadOf(input: RichSendInput): Prisma.InputJsonValue {
  return {
    to: input.to,
    ...(input.text !== undefined ? { text: input.text } : {}),
    ...(input.reaction ? { reaction: input.reaction } : {}),
    ...(input.quickReplies ? { quickReplies: input.quickReplies } : {}),
    ...(input.buttons ? { buttons: input.buttons } : {}),
    ...(input.generic ? { generic: input.generic } : {}),
    ...(input.commentId ? { commentId: input.commentId } : {}),
    ...(input.options ? { options: input.options } : {}),
    ...(input.subscriberId ? { subscriberId: input.subscriberId } : {}),
    ...(input.actor ? { actor: input.actor } : {}),
  } as unknown as Prisma.InputJsonValue;
}

/**
 * Manda un mensaje rico y devuelve el `OutboundMessage` ya resuelto. Lanza el
 * error tipado de Meta (`window_expired`, `already_replied`, `rate_limited`…)
 * después de dejar la fila en FAILED con el motivo.
 */
export async function sendInstagramRich(input: RichSendInput): Promise<OutboundMessage> {
  const conn = await prisma.connection.findUnique({ where: { id: input.connectionId } });
  if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
  if (conn.status !== 'ACTIVE') throw new AppError('UNPROCESSABLE', 'connection_not_active', { status: conn.status });

  const contact =
    (await prisma.contact.findUnique({ where: { connectionId_peerId: { connectionId: conn.id, peerId: input.to } } })) ??
    null;
  assertWindow(conn, input, {
    lastInboundAt: contact?.lastInboundAt ?? null,
    humanAgentUntil: contact?.humanAgentUntil ?? null,
  });

  const out = await prisma.outboundMessage.create({
    data: {
      id: newId('out'),
      connectionId: conn.id,
      subscriberId: input.subscriberId ?? null,
      contactId: contact?.id ?? null,
      peerId: input.to,
      kind: input.kind,
      payload: payloadOf(input),
      status: 'QUEUED',
    },
  });

  try {
    const res = await dispatch(conn, input);
    const now = new Date();
    const updated = await prisma.outboundMessage.update({
      where: { id: out.id },
      data: { status: 'SENT', providerMessageId: res.providerMessageId ?? null, sentAt: now, error: null },
    });
    await prisma.contact.updateMany({
      where: { connectionId: conn.id, peerId: input.to },
      data: {
        lastOutboundAt: now,
        ...(input.options?.humanAgent === true ? { humanAgentUntil: new Date(now.getTime() + IG_HUMAN_AGENT_MS) } : {}),
      },
    });
    logger.info({ outboundId: out.id, connectionId: conn.id, kind: input.kind }, 'instagram: envío rico enviado');
    return updated;
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 2000);
    await prisma.outboundMessage
      .update({ where: { id: out.id }, data: { status: 'FAILED', error: message } })
      .catch(() => undefined);
    throw err;
  }
}
