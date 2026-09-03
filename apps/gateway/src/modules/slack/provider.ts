/**
 * Provider de Slack: transporte plano de mensajes (recibe en canales/DMs y
 * responde). El `to` de un envío es un canal (`C…`/`G…`/`D…`) o un usuario
 * (`U…`/`W…`) — en ese caso abrimos el DM primero.
 */
import type { Connection } from '@prisma/client';

import { loadEnv } from '../../config/env';
import { getCredentials } from '../../core/connections.service';
import type {
  ChannelProvider,
  FetchedMedia,
  OutboundMedia,
  PeerProfile,
  SendOptions,
  SendResult,
} from '../../core/providers/registry';
import { AppError } from '../../shared/errors';
import { logger } from '../../shared/logger';

import { authRevoke, conversationsOpen, fetchFile, postMessage, usersInfo } from './client';

interface SlackCredentials extends Record<string, unknown> {
  botToken?: string;
}

/** Bot token de la conexión (o el fake si FAKE_PROVIDERS). */
export function botTokenOf(conn: Connection): string {
  const creds = getCredentials<SlackCredentials>(conn);
  if (creds?.botToken) return creds.botToken;
  if (loadEnv().FAKE_PROVIDERS) return 'xoxb-fake';
  throw new AppError('UNPROCESSABLE', 'slack_token_missing');
}

/** `to` puede ser un usuario: en ese caso el canal real es su DM. */
async function resolveChannel(token: string, to: string): Promise<string> {
  if (/^[UW]/.test(to)) return conversationsOpen(token, to);
  return to;
}

function metaOf(conn: Connection): Record<string, unknown> {
  return (conn.meta as Record<string, unknown> | null) ?? {};
}

export const slackProvider: ChannelProvider = {
  key: 'SLACK',

  enabled(): boolean {
    const env = loadEnv();
    return (
      Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET && env.SLACK_SIGNING_SECRET) || env.FAKE_PROVIDERS
    );
  },

  async sendText(conn: Connection, to: string, text: string, opts?: SendOptions): Promise<SendResult> {
    const token = botTokenOf(conn);
    const channel = await resolveChannel(token, to);
    const threadTs = opts?.thread?.threadTs;
    const ts = await postMessage(token, { channel, text, ...(threadTs ? { thread_ts: threadTs } : {}) });
    return { providerMessageId: ts };
  },

  /**
   * Slack no acepta subir archivos por chat.postMessage (files.upload es otro
   * flujo, fuera de alcance): mandamos la URL como texto con el caption.
   */
  async sendMedia(conn: Connection, to: string, media: OutboundMedia, opts?: SendOptions): Promise<SendResult> {
    const text = [media.caption, media.url].filter(Boolean).join('\n');
    return slackProvider.sendText(conn, to, text, opts);
  },

  async fetchPeerProfile(conn: Connection, peerId: string): Promise<PeerProfile | null> {
    try {
      const info = await usersInfo(botTokenOf(conn), peerId);
      if (!info) return null;
      const name = info.real_name || info.display_name || info.name;
      return {
        ...(name ? { name } : {}),
        ...(info.name ? { handle: info.name } : {}),
      };
    } catch (err) {
      logger.debug({ err, peerId }, 'slack: no se pudo traer el perfil del peer');
      return null;
    }
  },

  async fetchMedia(
    conn: Connection,
    ref: { id?: string; url?: string; headers?: Record<string, string> },
  ): Promise<FetchedMedia | null> {
    if (!ref.url) return null;
    return fetchFile(botTokenOf(conn), ref.url);
  },

  /** El núcleo borra las credenciales; en Slack no hay nada más que desarmar. */
  async disconnect(): Promise<void> {
    return undefined;
  },

  async remove(conn: Connection): Promise<void> {
    const creds = getCredentials<SlackCredentials>(conn);
    if (creds?.botToken) await authRevoke(creds.botToken);
  },

  async health(conn: Connection): Promise<Record<string, unknown>> {
    const meta = metaOf(conn);
    return { teamName: meta.teamName ?? conn.displayName, botUserId: meta.botUserId ?? null };
  },
};
