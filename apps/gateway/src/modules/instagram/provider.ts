/**
 * ChannelProvider de Instagram. Es el adaptador entre el núcleo (messages /
 * media / connections service) y `client.ts`.
 *
 * Regla central: cualquier error de token (revocado, vencido, permisos sacados
 * desde la app de Instagram) marca la conexión EXPIRED y se relanza. Si no,
 * acumularíamos fallos silenciosos y el cliente nunca se enteraría de que tiene
 * que reconectar — no hay forma de recuperar un token vencido.
 *
 * Segunda regla: `messages_access_disabled` (el toggle "Allow access to
 * messages" apagado en la app de Instagram) se anota en `lastError`. No es un
 * problema de token ni de permisos de la app: es una casilla del cliente, y el
 * health check tiene que poder decírselo.
 */
import type { Connection, Prisma } from '@prisma/client';

import { loadEnv } from '../../config/env';
import { getCredentials, setConnectionStatus } from '../../core/connections.service';
import type {
  ChannelProvider,
  FetchedMedia,
  OutboundButton,
  OutboundGenericElement,
  OutboundMedia,
  OutboundQuickReply,
  OutboundReaction,
  PeerProfile,
  SendOptions,
  SendResult,
} from '../../core/providers/registry';
import { AppError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

import {
  fetchMediaUrl,
  getAccountProfile,
  getSubscribedApps,
  getUserProfile,
  sendAction as sendActionApi,
  sendAttachment,
  sendButtonTemplate,
  sendGenericTemplate,
  sendPrivateReply as sendPrivateReplyApi,
  sendQuickReplies as sendQuickRepliesApi,
  sendReaction as sendReactionApi,
  sendText as sendTextApi,
  sendUnreaction,
  subscribeAccount,
  subscribedFieldsOf,
  unsubscribeAccount,
  INSTAGRAM_SCOPES,
  type InstagramAttachmentType,
  type InstagramSenderAction,
  type SendOpts,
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

function metaOf(conn: Connection): Record<string, unknown> {
  return (conn.meta as Record<string, unknown> | null) ?? {};
}

/** Id con el que se envía (`POST /<IG_ID>/messages`): el `17841…`, no el app-scoped. */
function igUserId(conn: Connection): string {
  const meta = metaOf(conn);
  return typeof meta.igUserId === 'string' && meta.igUserId ? meta.igUserId : conn.externalId;
}

/**
 * Ejecuta una llamada y traduce las dos condiciones que el cliente tiene que
 * ver reflejadas en la conexión:
 *   - token inválido → EXPIRED (emite `connection.updated`);
 *   - `messages_access_disabled` → se anota en `lastError` para el health check.
 */
async function guardToken<T>(conn: Connection, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError && err.message === 'instagram_token_invalid') {
      await setConnectionStatus(conn.id, 'EXPIRED', 'token_invalid', { lastError: 'instagram_token_invalid' }).catch(
        (e: unknown) => logger.error({ err: e, connectionId: conn.id }, 'instagram: no se pudo marcar EXPIRED'),
      );
    } else if (err instanceof AppError && err.message === 'messages_access_disabled') {
      await prisma.connection
        .update({ where: { id: conn.id }, data: { lastError: 'messages_access_disabled' } })
        .catch(() => undefined);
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

function sendOpts(opts?: SendOptions): SendOpts {
  return {
    ...(opts?.humanAgent ? { humanAgent: true } : {}),
    ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}),
  };
}

function result(res: { message_id?: string }): SendResult {
  return { ...(res.message_id ? { providerMessageId: res.message_id } : {}) };
}

// ── Health ───────────────────────────────────────────────────────────────────

export interface HealthCheck {
  name: 'token_valid' | 'token_expiry' | 'subscribed_apps' | 'permissions' | 'account_type' | 'messages_access';
  passed: boolean;
  detail?: string;
}

export interface HealthReport extends Record<string, unknown> {
  ok: boolean;
  checks: HealthCheck[];
  igUserId: string;
  username: string | null;
  tokenExpiresAt: string | null;
  checkedAt: string;
}

const TOKEN_EXPIRY_WARN_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Diagnóstico de una cuenta. Barato a propósito: dos llamadas a Meta (`/me` y
 * `/me/subscribed_apps`); el resto sale de lo que ya guardamos. Se puede pegar
 * en cada carga de la consola sin quemar cuota.
 */
export async function instagramHealth(conn: Connection): Promise<HealthReport> {
  const meta = metaOf(conn);
  const checks: HealthCheck[] = [];
  const token = optionalToken(conn);

  if (!token) {
    checks.push({ name: 'token_valid', passed: false, detail: 'sin credenciales guardadas' });
  } else {
    try {
      const profile = await getAccountProfile(token);
      checks.push({ name: 'token_valid', passed: true });
      const type = (profile.account_type ?? String(meta.accountType ?? '')).toUpperCase();
      checks.push({
        name: 'account_type',
        passed: type === 'BUSINESS' || type === 'CREATOR' || type === 'MEDIA_CREATOR' || type === '',
        detail: type || 'desconocido',
      });
    } catch (err) {
      const slug = err instanceof AppError ? err.message : 'instagram_request_failed';
      checks.push({ name: 'token_valid', passed: false, detail: slug });
      checks.push({ name: 'account_type', passed: false, detail: 'no se pudo leer el perfil' });
    }
  }

  const expiresAt = conn.tokenExpiresAt;
  checks.push({
    name: 'token_expiry',
    passed: Boolean(expiresAt && expiresAt.getTime() - Date.now() > TOKEN_EXPIRY_WARN_MS),
    detail: expiresAt ? expiresAt.toISOString() : 'sin fecha de vencimiento',
  });

  if (token) {
    try {
      const fields = subscribedFieldsOf(await getSubscribedApps(token));
      checks.push({
        name: 'subscribed_apps',
        passed: fields.includes('messages'),
        detail: fields.length ? fields.join(',') : 'la cuenta no está suscrita a ningún campo',
      });
    } catch (err) {
      checks.push({
        name: 'subscribed_apps',
        passed: false,
        detail: err instanceof AppError ? err.message : 'no se pudo consultar',
      });
    }
  } else {
    checks.push({ name: 'subscribed_apps', passed: false, detail: 'sin token' });
  }

  const granted = Array.isArray(meta.permissions) ? (meta.permissions as unknown[]).map(String) : [];
  const missing = INSTAGRAM_SCOPES.filter((s) => granted.length > 0 && !granted.includes(s));
  checks.push({
    name: 'permissions',
    passed: missing.length === 0,
    detail: granted.length === 0 ? 'no informados por Meta' : missing.length ? `faltan: ${missing.join(',')}` : granted.join(','),
  });

  // "Allow access to messages" no se puede consultar: solo se manifiesta cuando
  // Meta rechaza un envío con 200/2534041. Usamos el último error conocido.
  const blocked = conn.lastError === 'messages_access_disabled';
  checks.push({
    name: 'messages_access',
    passed: !blocked,
    detail: blocked
      ? 'la cuenta tiene apagado Configuración → Mensajes → Herramientas conectadas → Permitir acceso a los mensajes'
      : 'sin errores de acceso registrados',
  });

  return {
    ok: checks.every((c) => c.passed),
    checks,
    igUserId: igUserId(conn),
    username: typeof meta.username === 'string' ? meta.username : null,
    tokenExpiresAt: expiresAt ? expiresAt.toISOString() : null,
    checkedAt: new Date().toISOString(),
  };
}

/** Corre el health y lo persiste en `lastHealth`/`lastHealthAt`. */
export async function runHealth(conn: Connection): Promise<HealthReport> {
  const report = await instagramHealth(conn);
  await prisma.connection
    .update({
      where: { id: conn.id },
      data: { lastHealth: report as unknown as Prisma.InputJsonValue, lastHealthAt: new Date() },
    })
    .catch((err: unknown) => logger.debug({ err, connectionId: conn.id }, 'instagram: no se pudo guardar lastHealth'));
  return report;
}

// ── Provider ─────────────────────────────────────────────────────────────────

export const instagramProvider: ChannelProvider = {
  key: 'INSTAGRAM',

  enabled(): boolean {
    const env = loadEnv();
    return Boolean(env.INSTAGRAM_APP_ID && env.INSTAGRAM_APP_SECRET) || env.FAKE_PROVIDERS;
  },

  async sendText(conn: Connection, to: string, text: string, opts?: SendOptions): Promise<SendResult> {
    const token = tokenOf(conn);
    const res = await guardToken(conn, () => sendTextApi(igUserId(conn), to, text, token, sendOpts(opts)));
    return result(res);
  },

  async sendMedia(conn: Connection, to: string, media: OutboundMedia, opts?: SendOptions): Promise<SendResult> {
    const token = tokenOf(conn);
    // Instagram descarga la URL: no hay upload de bytes ni caption por adjunto.
    const res = await guardToken(conn, () =>
      sendAttachment(igUserId(conn), to, { type: attachmentType(media.kind), url: media.url }, token, sendOpts(opts)),
    );
    return result(res);
  },

  async sendAction(conn: Connection, to: string, action: string): Promise<void> {
    const allowed: InstagramSenderAction[] = ['mark_seen', 'typing_on', 'typing_off'];
    if (!allowed.includes(action as InstagramSenderAction)) {
      throw new AppError('BAD_REQUEST', 'instagram_action_not_supported', { action });
    }
    const token = tokenOf(conn);
    await guardToken(conn, () => sendActionApi(igUserId(conn), to, action as InstagramSenderAction, token));
  },

  async sendReaction(conn: Connection, to: string, reaction: OutboundReaction): Promise<SendResult> {
    const token = tokenOf(conn);
    const action = reaction.action ?? 'react';
    const res = await guardToken(conn, () =>
      action === 'unreact'
        ? sendUnreaction(igUserId(conn), to, reaction.providerMessageId, token)
        : sendReactionApi(igUserId(conn), to, reaction.providerMessageId, reaction.emoji ?? '❤️', token),
    );
    return result(res);
  },

  async sendQuickReplies(
    conn: Connection,
    to: string,
    text: string,
    quickReplies: OutboundQuickReply[],
    opts?: SendOptions,
  ): Promise<SendResult> {
    const token = tokenOf(conn);
    const res = await guardToken(conn, () =>
      sendQuickRepliesApi(
        igUserId(conn),
        to,
        text,
        quickReplies.map((q) => ({
          title: q.title,
          payload: q.payload,
          ...(q.contentType ? { contentType: q.contentType } : {}),
        })),
        token,
        sendOpts(opts),
      ),
    );
    return result(res);
  },

  async sendButtons(
    conn: Connection,
    to: string,
    text: string,
    buttons: OutboundButton[],
    opts?: SendOptions,
  ): Promise<SendResult> {
    const token = tokenOf(conn);
    const res = await guardToken(conn, () =>
      sendButtonTemplate(igUserId(conn), to, text, buttons, token, sendOpts(opts)),
    );
    return result(res);
  },

  async sendGeneric(
    conn: Connection,
    to: string,
    elements: OutboundGenericElement[],
    opts?: SendOptions,
  ): Promise<SendResult> {
    const token = tokenOf(conn);
    const res = await guardToken(conn, () => sendGenericTemplate(igUserId(conn), to, elements, token, sendOpts(opts)));
    return result(res);
  },

  /**
   * Private reply: comentario → DM. No pasa por la ventana de 24 h (es la única
   * forma legal de iniciar una conversación en Instagram), pero tiene sus
   * propias reglas: 7 días y un solo mensaje. Se validan en la ruta v1.
   */
  async sendPrivateReply(conn: Connection, commentId: string, text: string): Promise<SendResult> {
    const token = tokenOf(conn);
    const res = await guardToken(conn, () => sendPrivateReplyApi(igUserId(conn), commentId, text, token));
    return result(res);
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

  /**
   * Perfil del contacto. Solo hay datos si el usuario NOS ESCRIBIÓ antes (o tocó
   * un ice breaker / el menú): el consentimiento se setea ahí. `profile_pic` es
   * una URL de CDN que muere en días, por eso se guarda con marca de tiempo.
   */
  async fetchPeerProfile(conn: Connection, peerId: string): Promise<PeerProfile | null> {
    const token = optionalToken(conn);
    if (!token) return null;
    const profile = await getUserProfile(peerId, token);
    if (!profile) return null;

    const extra: Record<string, unknown> = {};
    if (profile.profile_pic) extra.profilePic = profile.profile_pic;
    if (profile.follower_count !== undefined) extra.followerCount = profile.follower_count;
    if (profile.is_user_follow_business !== undefined) extra.followsBusiness = profile.is_user_follow_business;
    if (profile.is_business_follow_user !== undefined) extra.followedByBusiness = profile.is_business_follow_user;
    if (profile.is_verified_user !== undefined) extra.verified = profile.is_verified_user;

    // Marcamos cuándo se resolvió: `profilePic` caduca y hay que re-pedirlo.
    await prisma.contact
      .updateMany({ where: { connectionId: conn.id, peerId }, data: { profileFetchedAt: new Date() } })
      .catch(() => undefined);

    return {
      ...(profile.name ? { name: profile.name } : {}),
      ...(profile.username ? { handle: profile.username } : {}),
      ...(Object.keys(extra).length ? { profile: extra } : {}),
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

  /** Re-suscribe la cuenta a todos los campos (el arreglo de "conecta y no llega nada"). */
  async resubscribe(conn: Connection): Promise<void> {
    const token = tokenOf(conn);
    await guardToken(conn, () => subscribeAccount(token));
    const fields = await guardToken(conn, async () => subscribedFieldsOf(await getSubscribedApps(token)));
    await prisma.connection.update({
      where: { id: conn.id },
      data: { meta: { ...metaOf(conn), subscribedFields: fields } as Prisma.InputJsonValue },
    });
  },

  async health(conn: Connection): Promise<Record<string, unknown>> {
    return runHealth(conn);
  },
};
