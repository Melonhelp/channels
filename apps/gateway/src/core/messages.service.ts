/**
 * Envíos salientes. Único camino para mandar algo a un provider:
 *
 *   sendMessage() valida la conexión y la ventana de 24h, persiste el
 *   OutboundMessage en estado QUEUED y encola el job `send`. El envío real lo
 *   hace jobs/handlers/send.handler.ts (así el POST /v1/messages responde 202
 *   sin esperar a Meta/Slack/Resend).
 *
 * Ventana: solo WhatsApp e Instagram la tienen. Fuera de ventana un texto o un
 * adjunto se rechaza con 422 window_expired; las plantillas (WhatsApp) y las
 * acciones (typing/mark_seen) pasan siempre, e Instagram admite `humanAgent`
 * dentro de los 7 días del último mensaje del cliente.
 */
import type { Connection, Contact, OutboundMessage, Prisma } from '@prisma/client';

import { JOB, outboundQueue, safeJobId } from '../jobs/queues';
import { AppError } from '../shared/errors';
import { newId } from '../shared/ids';
import { prisma } from '../shared/prisma';

import { incrementUsage } from './usage';
import type { OutboundMedia, OutboundTemplate, SendOptions } from './providers/registry';
import type { EventMedia, WindowState } from './types';
import { windowState } from './window';

export type OutboundKind = 'text' | 'media' | 'template' | 'action';
export type MessageAction = 'mark_seen' | 'typing_on' | 'typing_off';

export interface SendMessageInput {
  connectionId: string;
  to: string;
  text?: string;
  media?: OutboundMedia;
  template?: OutboundTemplate;
  action?: MessageAction | string;
  options?: SendOptions;
  /** Suscriptor que pidió el envío (recibe el evento message.status). */
  subscriberId?: string;
  /** Quién lo pidió (email del admin en la consola) — solo para auditoría. */
  actor?: string;
}

/** Payload persistido en OutboundMessage.payload (el input sin connectionId). */
export interface OutboundPayload {
  to: string;
  text?: string;
  media?: OutboundMedia;
  template?: OutboundTemplate;
  action?: string;
  options?: SendOptions;
  subscriberId?: string;
  actor?: string;
}

function kindOf(input: SendMessageInput): OutboundKind {
  if (input.action) return 'action';
  if (input.template) return 'template';
  if (input.media) return 'media';
  if (typeof input.text === 'string' && input.text.length > 0) return 'text';
  throw new AppError('BAD_REQUEST', 'empty_message');
}

/** Contacto de destino: se crea vacío si es el primer contacto saliente. */
async function upsertPeerContact(connectionId: string, peerId: string): Promise<Contact> {
  const existing = await prisma.contact.findUnique({ where: { connectionId_peerId: { connectionId, peerId } } });
  if (existing) return existing;
  try {
    return await prisma.contact.create({ data: { id: newId('ct'), connectionId, peerId } });
  } catch {
    // Carrera con un inbound del mismo peer.
    const again = await prisma.contact.findUnique({ where: { connectionId_peerId: { connectionId, peerId } } });
    if (again) return again;
    throw new AppError('INTERNAL', 'contact_upsert_failed');
  }
}

/**
 * Valida y encola un envío. Devuelve el OutboundMessage en estado QUEUED.
 * Lanza 404 connection_not_found, 422 connection_not_active o 422 window_expired.
 */
export async function sendMessage(input: SendMessageInput): Promise<OutboundMessage> {
  const conn = await prisma.connection.findUnique({ where: { id: input.connectionId } });
  if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
  if (conn.status !== 'ACTIVE') {
    throw new AppError('UNPROCESSABLE', 'connection_not_active', { status: conn.status });
  }

  const kind = kindOf(input);
  const contact = await upsertPeerContact(conn.id, input.to);
  const now = new Date();
  const window = windowState(conn.channel, contact.lastInboundAt, now, contact.humanAgentUntil);

  const windowedChannel = conn.channel === 'WHATSAPP' || conn.channel === 'INSTAGRAM';
  const needsWindow = windowedChannel && (kind === 'text' || kind === 'media');
  if (needsWindow) assertWindow(conn, window, input);

  const payload: OutboundPayload = { to: input.to };
  if (input.text !== undefined) payload.text = input.text;
  if (input.media !== undefined) payload.media = input.media;
  if (input.template !== undefined) payload.template = input.template;
  if (input.action !== undefined) payload.action = input.action;
  if (input.options !== undefined) payload.options = input.options;
  if (input.subscriberId !== undefined) payload.subscriberId = input.subscriberId;
  if (input.actor !== undefined) payload.actor = input.actor;

  const out = await prisma.outboundMessage.create({
    data: {
      id: newId('out'),
      connectionId: conn.id,
      subscriberId: input.subscriberId ?? null,
      contactId: contact.id,
      peerId: input.to,
      kind,
      payload: payload as unknown as Prisma.InputJsonValue,
      status: 'QUEUED',
    },
  });

  if (input.subscriberId) await incrementUsage(input.subscriberId, 'outbound');

  await outboundQueue().add(
    JOB.send,
    { outboundId: out.id },
    { jobId: safeJobId(`send-${out.id}`), attempts: 3, backoff: { type: 'exponential', delay: 2_000 } },
  );

  return out;
}

/**
 * Reglas de ventana para texto/adjuntos en WhatsApp e Instagram:
 *
 *   open        → pasa
 *   human_agent → solo con `options.humanAgent` (IG: lo manda un humano real),
 *                 si no 422 human_agent_required
 *   closed      → 422 window_expired (o human_agent_window_expired si el envío
 *                 pedía HUMAN_AGENT y esa ventana de 7 días también venció)
 */
function assertWindow(conn: Connection, window: WindowState, input: SendMessageInput): void {
  if (window.state === 'open') return;
  const wantsHumanAgent = input.options?.humanAgent === true;

  if (window.state === 'human_agent') {
    if (wantsHumanAgent) return;
    throw new AppError('UNPROCESSABLE', 'human_agent_required', { window });
  }
  if (wantsHumanAgent && conn.channel === 'INSTAGRAM') {
    throw new AppError('UNPROCESSABLE', 'human_agent_window_expired', { window });
  }
  throw new AppError('UNPROCESSABLE', 'window_expired', { window });
}

/** Vista pública de un envío (sin datos internos). */
export function publicOutbound(out: OutboundMessage) {
  return {
    id: out.id,
    connectionId: out.connectionId,
    peerId: out.peerId,
    kind: out.kind,
    status: out.status,
    payload: out.payload ?? {},
    providerMessageId: out.providerMessageId,
    error: out.error,
    sentAt: out.sentAt,
    createdAt: out.createdAt,
  };
}

/** Vista pública de un contacto, con su ventana calculada. */
export function publicContact(contact: Contact, conn: Pick<Connection, 'channel'>, now = new Date()) {
  return {
    id: contact.id,
    peerId: contact.peerId,
    name: contact.name,
    handle: contact.handle,
    lastInboundAt: contact.lastInboundAt,
    lastOutboundAt: contact.lastOutboundAt,
    createdAt: contact.createdAt,
    window: windowState(conn.channel, contact.lastInboundAt, now, contact.humanAgentUntil),
  };
}

// ── Historial unificado (inbound + echo + outbound) ──────────────────────────

export interface UnifiedMessage {
  id: string;
  direction: 'inbound' | 'echo' | 'outbound';
  peerId: string;
  text: string;
  media?: EventMedia[];
  kind?: string;
  status?: string;
  providerMessageId: string | null;
  error?: string | null;
  createdAt: Date;
}

export interface ListMessagesOptions {
  peerId?: string;
  limit?: number;
  /** ISO del `createdAt` del último item de la página anterior. */
  cursor?: string;
  direction?: 'inbound' | 'echo' | 'outbound';
}

export interface ListMessagesResult {
  messages: UnifiedMessage[];
  nextCursor: string | null;
}

function outboundText(payload: unknown): string {
  const p = (payload ?? {}) as OutboundPayload;
  if (typeof p.text === 'string') return p.text;
  if (p.media?.caption) return p.media.caption;
  if (p.template) return `[template:${p.template.name}]`;
  if (p.action) return `[action:${p.action}]`;
  return '';
}

/**
 * Mensajes de una conexión (entrantes, echoes y salientes) intercalados por
 * fecha descendente. `cursor` es el timestamp ISO del último item devuelto.
 */
export async function listMessagesForConnection(
  connectionId: string,
  opts: ListMessagesOptions = {},
): Promise<ListMessagesResult> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const before = opts.cursor ? new Date(opts.cursor) : undefined;
  const beforeValid = before && !Number.isNaN(before.getTime()) ? before : undefined;

  const wantInbound = opts.direction !== 'outbound';
  const wantOutbound = opts.direction === undefined || opts.direction === 'outbound';

  const inbound = wantInbound
    ? await prisma.inboundMessage.findMany({
        where: {
          connectionId,
          ...(opts.peerId ? { peerId: opts.peerId } : {}),
          ...(opts.direction === 'inbound' ? { direction: 'INBOUND' as const } : {}),
          ...(opts.direction === 'echo' ? { direction: 'ECHO' as const } : {}),
          ...(beforeValid ? { receivedAt: { lt: beforeValid } } : {}),
        },
        orderBy: { receivedAt: 'desc' },
        take: limit,
      })
    : [];

  const outbound = wantOutbound
    ? await prisma.outboundMessage.findMany({
        where: {
          connectionId,
          ...(opts.peerId ? { peerId: opts.peerId } : {}),
          ...(beforeValid ? { createdAt: { lt: beforeValid } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      })
    : [];

  const merged: UnifiedMessage[] = [
    ...inbound.map((m) => ({
      id: m.id,
      direction: (m.direction === 'ECHO' ? 'echo' : 'inbound') as 'inbound' | 'echo',
      peerId: m.peerId,
      text: m.text,
      media: Array.isArray(m.media) ? (m.media as unknown as EventMedia[]) : [],
      providerMessageId: m.providerMessageId,
      createdAt: m.receivedAt,
    })),
    ...outbound.map((m) => ({
      id: m.id,
      direction: 'outbound' as const,
      peerId: m.peerId,
      text: outboundText(m.payload),
      kind: m.kind,
      status: m.status,
      providerMessageId: m.providerMessageId,
      error: m.error,
      createdAt: m.createdAt,
    })),
  ];

  merged.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const page = merged.slice(0, limit);
  const last = page.length === limit ? page[page.length - 1] : undefined;
  return { messages: page, nextCursor: last ? last.createdAt.toISOString() : null };
}

export type { WindowState };
