/**
 * Contrato de provider. Cada provider (Kapso, Evolution, Instagram, Slack,
 * Resend) implementa esto y se registra acá; el núcleo (messages.service,
 * media.service, connections.service) solo habla con esta interfaz.
 */
import type { Connection, ProviderKey } from '@prisma/client';

import type { MediaKind } from '../types';

export interface SendResult {
  providerMessageId?: string;
}

export interface SendOptions {
  /** Instagram: enviar con tag HUMAN_AGENT (solo humanos reales). */
  humanAgent?: boolean;
  /** Slack: hilo donde responder. Email: threading. */
  thread?: {
    id?: string;
    channelId?: string;
    threadTs?: string;
    inReplyTo?: string;
    references?: string[];
    subject?: string;
    cc?: string[];
  };
  /** Email: nombre visible del remitente. */
  fromName?: string;
  /** Email: sub-address token para anclar respuestas (`local+token@dominio`). */
  replyToken?: string;
  /** Instagram: responder citando un mensaje concreto (`reply_to: { mid }`). */
  replyTo?: string;
}

// ── Contenido interactivo (Instagram; Messenger-compatible) ─────────────────

/** Reacción a un mensaje del peer. `action` por defecto: `react`. */
export interface OutboundReaction {
  providerMessageId: string;
  emoji?: string;
  action?: 'react' | 'unreact';
}

/** Quick reply: máx. 13 por mensaje, `title` ≤ 20 chars (Instagram). */
export interface OutboundQuickReply {
  title: string;
  payload: string;
  contentType?: 'text' | 'user_phone_number' | 'user_email';
}

/** Botón de un button/generic template: 1–3 por burbuja. */
export interface OutboundButton {
  type: 'web_url' | 'postback';
  title: string;
  url?: string;
  payload?: string;
}

/** Elemento de un generic template (carrusel): máx. 10 por mensaje. */
export interface OutboundGenericElement {
  title: string;
  subtitle?: string;
  imageUrl?: string;
  defaultActionUrl?: string;
  buttons?: OutboundButton[];
}

export interface OutboundMedia {
  url: string;
  kind: MediaKind;
  filename?: string;
  caption?: string;
  mime?: string;
}

export interface OutboundTemplate {
  name: string;
  language: string;
  components?: unknown[];
}

export interface FetchedMedia {
  buffer: Buffer;
  contentType: string;
  filename?: string;
}

export interface PeerProfile {
  name?: string;
  handle?: string;
  profile?: Record<string, unknown>;
}

export interface ChannelProvider {
  key: ProviderKey;
  /** ¿Tiene configuración suficiente para operar? Sin esto no se monta nada suyo. */
  enabled(): boolean;
  sendText(conn: Connection, to: string, text: string, opts?: SendOptions): Promise<SendResult>;
  sendMedia?(conn: Connection, to: string, media: OutboundMedia, opts?: SendOptions): Promise<SendResult>;
  sendTemplate?(conn: Connection, to: string, template: OutboundTemplate): Promise<SendResult>;
  /** Acciones no-mensaje (IG: mark_seen / typing_on / typing_off). */
  sendAction?(conn: Connection, to: string, action: string): Promise<void>;
  /** Reaccionar / quitar la reacción a un mensaje del peer (IG). */
  sendReaction?(conn: Connection, to: string, reaction: OutboundReaction): Promise<SendResult>;
  /** Texto + quick replies (IG: máx. 13, título ≤ 20 chars). */
  sendQuickReplies?(
    conn: Connection,
    to: string,
    text: string,
    quickReplies: OutboundQuickReply[],
    opts?: SendOptions,
  ): Promise<SendResult>;
  /** Button template (IG: texto ≤ 640 chars, 1–3 botones). */
  sendButtons?(
    conn: Connection,
    to: string,
    text: string,
    buttons: OutboundButton[],
    opts?: SendOptions,
  ): Promise<SendResult>;
  /** Generic template / carrusel (IG: máx. 10 elementos, 3 botones c/u). */
  sendGeneric?(
    conn: Connection,
    to: string,
    elements: OutboundGenericElement[],
    opts?: SendOptions,
  ): Promise<SendResult>;
  /** Private reply a un comentario (IG: 7 días, un solo mensaje, no abre ventana). */
  sendPrivateReply?(conn: Connection, commentId: string, text: string): Promise<SendResult>;
  /** Baja un adjunto entrante por su ref (ver MediaRef.ref). */
  fetchMedia?(
    conn: Connection,
    ref: { id?: string; url?: string; headers?: Record<string, string> },
  ): Promise<FetchedMedia | null>;
  /** Perfil del peer (nombre/handle) si el provider lo expone. */
  fetchPeerProfile?(conn: Connection, peerId: string): Promise<PeerProfile | null>;
  /** Desconectar (soft): deja de recibir; conserva la fila. */
  disconnect?(conn: Connection): Promise<void>;
  /** Eliminar (hard): teardown en el provider antes de borrar la fila. */
  remove?(conn: Connection): Promise<void>;
  /** Re-registrar el webhook/suscripción del provider para esta conexión. */
  resubscribe?(conn: Connection): Promise<void>;
  /** Estado de salud/diagnóstico para la consola. */
  health?(conn: Connection): Promise<Record<string, unknown>>;
}

const registry = new Map<ProviderKey, ChannelProvider>();

export function registerProvider(p: ChannelProvider): void {
  registry.set(p.key, p);
}

export function getProvider(key: ProviderKey): ChannelProvider {
  const p = registry.get(key);
  if (!p) throw new Error(`provider_not_registered:${key}`);
  return p;
}

export function findProvider(key: ProviderKey): ChannelProvider | undefined {
  return registry.get(key);
}

export function listProviders(): ChannelProvider[] {
  return [...registry.values()];
}
