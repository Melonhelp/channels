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
export interface InboundInput {
  connectionId: string;
  direction: 'inbound' | 'echo';
  /** Id del mensaje en el provider (wamid, mid, ts de Slack, Message-ID). Idempotencia por conexión. */
  providerMessageId: string;
  peer: { id: string; name?: string; handle?: string; profile?: Record<string, unknown> };
  text: string;
  media?: InboundMediaInput[];
  timestamp?: Date;
  thread?: InboundThreadInput;
  raw?: unknown;
}

export interface WindowState {
  open: boolean;
  expiresAt: string | null;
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
export interface ChannelsEvent {
  id: string;
  type: 'message.received' | 'message.echo' | 'connection.updated' | 'message.status';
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
