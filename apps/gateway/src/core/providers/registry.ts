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
