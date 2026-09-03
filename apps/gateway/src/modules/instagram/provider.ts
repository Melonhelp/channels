/**
 * ChannelProvider de Instagram. Es el adaptador entre el núcleo (messages /
 * media / connections service) y `client.ts`.
 *
 * Regla central: cualquier error de token (revocado, vencido, permisos sacados
 * desde la app de Instagram) marca la conexión EXPIRED y se relanza. Si no,
 * acumularíamos fallos silenciosos y el cliente nunca se enteraría de que tiene
 * que reconectar — no hay forma de recuperar un token vencido.
 */
import type { Connection } from '@prisma/client';

import { loadEnv } from '../../config/env';
import { getCredentials, setConnectionStatus } from '../../core/connections.service';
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

import {
  fetchMediaUrl,
  getSubscribedApps,
  getUserProfile,
  sendAction as sendActionApi,
  sendAttachment,
  sendText as sendTextApi,
  subscribeAccount,
  unsubscribeAccount,
  type InstagramAttachmentType,
  type InstagramSenderAction,
} from './client';

export interface InstagramCredentials extends Record<string, unknown> {
  accessToken: string;
}

/** Token de la conexión (descifrado). Sin token no se puede hacer nada útil. */
function tokenOf(conn: Connection): string {
  const creds = getCredentials<InstagramCredentials>(conn);
  const token = creds?.accessToken;
  if (!token) throw new AppError('UNAUTHORIZED', 'instagram_token_missing');
  return token;
}

/** Token del provider si existe, sin lanzar (teardown best-effort). */
function optionalToken(conn: Connection): string | null {
  return getCredentials<InstagramCredentials>(conn)?.accessToken ?? null;
}

/**
 * Ejecuta una llamada y, si Meta responde "token inválido", marca la conexión
 * EXPIRED (lo que emite `connection.updated` a los suscriptores) antes de
 * relanzar el error.
 */
async function guardToken<T>(conn: Connection, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError && err.message === 'instagram_token_invalid') {
      await setConnectionStatus(conn.id, 'EXPIRED', 'token_invalid').catch((e: unknown) =>
        logger.error({ err: e, connectionId: conn.id }, 'instagram: no se pudo marcar EXPIRED'),
      );
    }
    throw err;
  }
}

/** Adjunto saliente: el núcleo habla en MediaKind, Meta en 4 tipos. */
function attachmentType(kind: OutboundMedia['kind']): InstagramAttachmentType {
  switch (kind) {
    case 'image':
    case 'sticker':
      return 'image';
    case 'video':
      return 'video';
    case 'audio':
      return 'audio';
    default:
      return 'file';
  }
}

export const instagramProvider: ChannelProvider = {
  key: 'INSTAGRAM',

  enabled(): boolean {
    const env = loadEnv();
    return Boolean(env.INSTAGRAM_APP_ID && env.INSTAGRAM_APP_SECRET) || env.FAKE_PROVIDERS;
  },

  async sendText(conn: Connection, to: string, text: string, opts?: SendOptions): Promise<SendResult> {
    const token = tokenOf(conn);
    const res = await guardToken(conn, () =>
      sendTextApi(conn.externalId, to, text, token, { ...(opts?.humanAgent ? { humanAgent: true } : {}) }),
    );
    return { ...(res.message_id ? { providerMessageId: res.message_id } : {}) };
  },

  async sendMedia(conn: Connection, to: string, media: OutboundMedia, opts?: SendOptions): Promise<SendResult> {
    const token = tokenOf(conn);
    // Instagram descarga la URL: no hay upload de bytes ni caption por adjunto.
    const res = await guardToken(conn, () =>
      sendAttachment(conn.externalId, to, { type: attachmentType(media.kind), url: media.url }, token, {
        ...(opts?.humanAgent ? { humanAgent: true } : {}),
      }),
    );
    return { ...(res.message_id ? { providerMessageId: res.message_id } : {}) };
  },

  async sendAction(conn: Connection, to: string, action: string): Promise<void> {
    const allowed: InstagramSenderAction[] = ['mark_seen', 'typing_on', 'typing_off'];
    if (!allowed.includes(action as InstagramSenderAction)) {
      throw new AppError('BAD_REQUEST', 'instagram_action_not_supported', { action });
    }
    const token = tokenOf(conn);
    await guardToken(conn, () => sendActionApi(conn.externalId, to, action as InstagramSenderAction, token));
  },

  async fetchMedia(
    _conn: Connection,
    ref: { id?: string; url?: string; headers?: Record<string, string> },
  ): Promise<FetchedMedia | null> {
    // Meta entrega URLs firmadas y efímeras en el propio webhook; no hay media id.
    if (!ref.url) return null;
    const payload = await fetchMediaUrl(ref.url);
    return {
      buffer: payload.buffer,
      contentType: payload.contentType,
      ...(payload.filename ? { filename: payload.filename } : {}),
    };
  },

  async fetchPeerProfile(conn: Connection, peerId: string): Promise<PeerProfile | null> {
    const token = optionalToken(conn);
    if (!token) return null;
    const profile = await getUserProfile(peerId, token);
    if (!profile) return null;
    return {
      ...(profile.name ? { name: profile.name } : {}),
      ...(profile.username ? { handle: profile.username } : {}),
      ...(profile.profile_pic ? { profile: { profilePic: profile.profile_pic } } : {}),
    };
  },

  /**
   * Desconectar (soft). Desuscribimos el webhook MIENTRAS todavía hay token:
   * después el núcleo borra las credenciales y ya no habría con qué hacerlo, y
   * Meta seguiría mandando DMs de una cuenta que dejamos de atender.
   */
  async disconnect(conn: Connection): Promise<void> {
    const token = optionalToken(conn);
    if (!token) return;
    try {
      await unsubscribeAccount(token);
    } catch (err) {
      logger.warn({ err, connectionId: conn.id }, 'instagram: no se pudo desuscribir al desconectar');
    }
  },

  /** Eliminar (hard): mismo teardown, best-effort — nunca traba el borrado. */
  async remove(conn: Connection): Promise<void> {
    const token = optionalToken(conn);
    if (!token) return;
    try {
      await unsubscribeAccount(token);
    } catch (err) {
      logger.warn({ err, connectionId: conn.id }, 'instagram: no se pudo desuscribir al eliminar');
    }
  },

  /** Re-suscribe la cuenta al campo `messages` (el arreglo de "conecta y no llega nada"). */
  async resubscribe(conn: Connection): Promise<void> {
    const token = tokenOf(conn);
    await guardToken(conn, () => subscribeAccount(token));
  },

  async health(conn: Connection): Promise<Record<string, unknown>> {
    const meta = (conn.meta as Record<string, unknown> | null) ?? {};
    const out: Record<string, unknown> = {
      username: meta.username ?? null,
      igUserId: conn.externalId,
      tokenExpiresAt: conn.tokenExpiresAt,
      hasToken: Boolean(optionalToken(conn)),
    };
    const token = optionalToken(conn);
    if (token) {
      try {
        const apps = await getSubscribedApps(token);
        out.subscribed = apps.some((a) => (a.subscribed_fields ?? []).includes('messages'));
        out.subscribedFields = apps.flatMap((a) => a.subscribed_fields ?? []);
      } catch (err) {
        // El health no debe romper la consola: si Meta no responde, se omite.
        logger.debug({ err, connectionId: conn.id }, 'instagram: health sin datos de suscripción');
      }
    }
    return out;
  },
};
