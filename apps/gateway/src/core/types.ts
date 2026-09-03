/**
 * Contratos del núcleo: lo que un provider entrega al pipeline (InboundInput) y
 * lo que Channels entrega a los suscriptores (ChannelsEvent).
 */
import type { ChannelKind, ProviderKey } from '@prisma/client';

export type MediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker' | 'file';

/** Adjunto entrante, aún sin descargar: referencia al provider. */
export interface InboundMediaInput {
  kind: MediaKind;
  mime?: string;
  filename?: string;
  size?: number;
  /** Cómo bajarlo después (GET /v1/media/:id): id de media del provider y/o URL directa. */
  ref: { provider: ProviderKey; id?: string; url?: string; headers?: Record<string, string> };
  /** true = la URL del provider es efímera (IG: 7 días): copiar los bytes al media store al recibir. */
  cache?: boolean;
}

/** Contexto de hilo (email / Slack). */
export interface InboundThreadInput {
  id?: string;
  subject?: string;
  inReplyTo?: string;
  references?: string[];
  cc?: string[];
  /** Slack: canal donde ocurrió. */
  channelId?: string;
  /** Slack: ts del mensaje raíz del hilo. */
  threadTs?: string;
}

/**
 * Lo que cada provider construye desde su webhook y entrega a `ingestInbound`.
 * `direction: 'echo'` = lo escribió el equipo desde la app nativa (WhatsApp Web,
 * app de Instagram): el peer sigue siendo el cliente.
 */
export type MessageOrigin = 'customer' | 'business_app' | 'api' | 'backfill';
export type MessageKind =
  | 'text'
  | 'media'
  | 'reaction'
  | 'postback'
  | 'story_reply'
  | 'story_mention'
  | 'referral'
  | 'unsupported'
  | 'deleted';

export interface InboundInput {
  connectionId: string;
  direction: 'inbound' | 'echo';
  /** customer (default para inbound) | business_app (default para echo) | api | backfill */
  origin?: MessageOrigin;
  /** text (default) | media | story_reply | story_mention | referral | unsupported | deleted */
  kind?: MessageKind;
  /** Extras del canal: replyTo, quickReply, story, referral… (se entrega en message.extra) */
  extra?: Record<string, unknown>;
  /** Id del mensaje en el provider (wamid, mid, ts de Slack, Message-ID). Idempotencia por conexión. */
  providerMessageId: string;
  peer: { id: string; name?: string; handle?: string; profile?: Record<string, unknown> };
  text: string;
  media?: InboundMediaInput[];
  timestamp?: Date;
  thread?: InboundThreadInput;
  raw?: unknown;
}

/**
 * Ventana de servicio (WhatsApp/Instagram 24h).
 *   open        — dentro de las 24h del último mensaje del cliente
 *   human_agent — fuera de las 24h pero dentro de los 7 días de HUMAN_AGENT (IG)
 *   closed      — no se puede escribir texto libre (WhatsApp: plantilla)
 * `open` es `state !== 'closed'` (compat con el contrato anterior).
 */
export type WindowStateName = 'open' | 'human_agent' | 'closed';

export interface WindowState {
  state: WindowStateName;
  open: boolean;
  expiresAt: string | null;
  humanAgentExpiresAt: string | null;
  lastInboundAt: string | null;
}

export interface EventMedia {
  id: string;
  kind: MediaKind;
  mime: string | null;
  filename: string | null;
  size: number | null;
  url: string;
}

export interface EventMessage {
  id: string;
  direction: 'inbound' | 'echo';
  providerMessageId: string;
  from: { id: string; name: string | null };
  to: { id: string };
  text: string;
  media: EventMedia[];
  thread: InboundThreadInput | null;
  timestamp: string;
  /** Debounce: partes agrupadas cuando el evento coalesció una ráfaga. */
  parts?: { id: string; providerMessageId: string; text: string; timestamp: string }[];
}

/** Evento entregado a los suscriptores (body del POST firmado). */
/** Tipos del catálogo (docs/CONTRACT.md). Los módulos pueden emitir otros con emitConnectionEvent. */
export type ChannelsEventType =
  | 'message.received'
  | 'message.echo'
  | 'message.reaction'
  | 'message.read'
  | 'message.postback'
  | 'message.status'
  | 'comment.received'
  | 'conversation.window_expiring'
  | 'conversation.window_closed'
  | 'connection.updated'
  | 'connection.token_expiring'
  | 'connection.token_expired'
  | 'setup.completed'
  | 'ping';

export interface ChannelsEvent {
  id: string;
  type: ChannelsEventType;
  occurredAt: string;
  connection: {
    id: string;
    channel: ChannelSlug;
    provider: ProviderKey;
    externalId: string;
    displayName: string | null;
    status: string;
  };
  tenant: { id: string; ref: string | null; name: string };
  contact?: { id: string; peerId: string; name: string | null; handle: string | null };
  message?: EventMessage;
  window?: WindowState;
  /** connection.updated */
  change?: { status: string; previous?: string; reason?: string };
  /** message.status (entregado/leído/fallido en el provider) */
  delivery?: { outboundMessageId: string; providerMessageId?: string; status: string; error?: string };
}

export type ChannelSlug = 'whatsapp' | 'instagram' | 'slack' | 'email';

export function channelSlug(k: ChannelKind): ChannelSlug {
  return k.toLowerCase() as ChannelSlug;
}

export function channelKindFromSlug(s: string): ChannelKind | null {
  const u = s.toUpperCase();
  return u === 'WHATSAPP' || u === 'INSTAGRAM' || u === 'SLACK' || u === 'EMAIL' ? (u as ChannelKind) : null;
}
