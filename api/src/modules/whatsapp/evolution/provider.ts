/**
 * Provider EVOLUTION — WhatsApp self-hosted (Baileys, Evolution API v2).
 *
 * `Connection.externalId` = nombre de la instancia (clave de ruteo del webhook).
 * `Connection.credentials.instanceToken` = apikey de esa instancia (cifrada).
 */
import type { Connection } from '@prisma/client';

import { loadEnv } from '../../../config/env';
import { getCredentials } from '../../../core/connections.service';
import type { ChannelProvider, OutboundMedia, SendResult } from '../../../core/providers/registry';
import type { MediaKind } from '../../../core/types';
import { AppError } from '../../../shared/errors';

import { deleteInstance, sendMedia as evoSendMedia, sendText as evoSendText, setWebhook } from './client';

/** URL pública que Evolution llama para entregar los eventos de la instancia. */
export function evolutionWebhookUrl(): string {
  return `${loadEnv().PUBLIC_URL}/webhooks/evolution`;
}

export interface EvolutionCredentials extends Record<string, unknown> {
  instanceToken?: string;
}

function tokenOf(conn: Connection): string {
  const creds = getCredentials<EvolutionCredentials>(conn);
  const token = creds?.instanceToken;
  if (!token) throw new AppError('BAD_REQUEST', 'evolution_instance_token_missing');
  return token;
}

/** Evolution acepta el número en dígitos (E.164 sin '+'). */
function toNumber(to: string): string {
  const d = to.replace(/\D/g, '');
  return d || to;
}

function mediaTypeOf(kind: MediaKind): 'image' | 'video' | 'document' {
  if (kind === 'image' || kind === 'sticker') return 'image';
  if (kind === 'video') return 'video';
  return 'document';
}

export const evolutionProvider: ChannelProvider = {
  key: 'EVOLUTION',

  enabled(): boolean {
    const env = loadEnv();
    return Boolean(env.EVOLUTION_API_URL && env.EVOLUTION_API_KEY) || env.FAKE_PROVIDERS;
  },

  async sendText(conn: Connection, to: string, text: string): Promise<SendResult> {
    const r = await evoSendText(conn.externalId, tokenOf(conn), toNumber(to), text);
    return r.key?.id ? { providerMessageId: r.key.id } : {};
  },

  async sendMedia(conn: Connection, to: string, media: OutboundMedia): Promise<SendResult> {
    const r = await evoSendMedia(conn.externalId, tokenOf(conn), toNumber(to), {
      url: media.url,
      mediatype: mediaTypeOf(media.kind),
      ...(media.filename ? { fileName: media.filename } : {}),
      ...(media.caption ? { caption: media.caption } : {}),
    });
    return r.key?.id ? { providerMessageId: r.key.id } : {};
  },

  /** Desconectar: cierra la sesión de la instancia (la fila queda DISCONNECTED). */
  async disconnect(conn: Connection): Promise<void> {
    await deleteInstance(conn.externalId);
  },

  async remove(conn: Connection): Promise<void> {
    await deleteInstance(conn.externalId);
  },

  async resubscribe(conn: Connection): Promise<void> {
    await setWebhook(conn.externalId, evolutionWebhookUrl(), loadEnv().EVOLUTION_WEBHOOK_TOKEN);
  },

  async health(conn: Connection): Promise<Record<string, unknown>> {
    const meta = (conn.meta ?? {}) as { phoneNumber?: string };
    return {
      instance: conn.externalId,
      phoneNumber: meta.phoneNumber ?? null,
      hasToken: Boolean(getCredentials<EvolutionCredentials>(conn)?.instanceToken),
      webhook: evolutionWebhookUrl(),
    };
  },
};
