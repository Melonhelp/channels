/**
 * Onboarding hospedado de Instagram (OAuth clásico — mucho más simple que el
 * Embedded Signup de WhatsApp: 2–3 pantallas contra 7–8).
 *
 *   1. El suscriptor pide un setup link (`POST /v1/setup-links`) y se lo pasa a
 *      SU cliente.
 *   2. El cliente abre `/connect/instagram/:token` → `startInstagramConnect`
 *      muestra una página branded (tema e idioma del link o del proyecto) con
 *      los requisitos y un botón.
 *   3. El botón va a `/oauth/instagram/authorize/:token` → `authorizeRedirect`
 *      redirige a Meta con un `state` FIRMADO (el token viaja por el navegador
 *      del cliente: sin firma cualquiera podría inducir un callback que conecte
 *      una cuenta al tenant equivocado).
 *   4. Meta vuelve a `/oauth/instagram/callback?code=&state=` →
 *      `completeConnect` canjea code → token corto → token largo (60 días), lee
 *      el perfil, valida que la cuenta sea profesional, la persiste, **suscribe
 *      la cuenta al webhook** y corre un health check.
 *
 * El paso de la suscripción es el que más se olvida: la config del webhook en el
 * panel de Meta declara qué campos querés, pero cada cuenta debe suscribirse
 * aparte o no llega ni un solo DM.
 */
import type { Connection, Prisma } from '@prisma/client';
import type { Request, Response } from 'express';

import { loadEnv } from '../../config/env';
import { setConnectionStatus, upsertConnection } from '../../core/connections.service';
import {
  completeSetupSession,
  languageFor,
  loadSetupSession,
  markSetupProcessing,
  themeFor,
  updateSetupState,
  type SetupLanguage,
  type SetupSessionWithRels,
} from '../../core/setup.service';
import { hmacHex, safeEqual } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';
import { esc, renderPage } from '../connect/layout';

import {
  authorizeUrl,
  exchangeCode,
  exchangeForLongLivedToken,
  getAccountProfile,
  getSubscribedApps,
  subscribeAccount,
  subscribedFieldsOf,
  INSTAGRAM_WEBHOOK_FIELDS,
} from './client';
import { runHealth } from './provider';

export function isInstagramEnabled(): boolean {
  const env = loadEnv();
  return Boolean(env.INSTAGRAM_APP_ID && env.INSTAGRAM_APP_SECRET) || env.FAKE_PROVIDERS;
}

/** Tipos de cuenta que pueden usar la API de mensajería. */
const PROFESSIONAL_TYPES = new Set(['BUSINESS', 'CREATOR', 'MEDIA_CREATOR']);

// ── state firmado ────────────────────────────────────────────────────────────

/**
 * Secreto de firma del `state`. En modo fake puede no haber app secret: usamos
 * una constante de desarrollo para que el flujo local funcione igual.
 */
function stateSecret(): string {
  const env = loadEnv();
  if (env.INSTAGRAM_APP_SECRET) return env.INSTAGRAM_APP_SECRET;
  if (env.FAKE_PROVIDERS) return 'fake_instagram_app_secret';
  throw new AppError('INTERNAL', 'instagram_not_configured');
}

/** `state` = `<setupSessionId>.<hmac>`. La vigencia la da la propia SetupSession. */
export function signState(sessionId: string): string {
  return `${sessionId}.${hmacHex(stateSecret(), sessionId)}`;
}

/** Devuelve el id de sesión si la firma es válida; null si no. */
export function verifyState(state: string): string | null {
  const dot = state.lastIndexOf('.');
  if (dot <= 0) return null;
  const sessionId = state.slice(0, dot);
  const sig = state.slice(dot + 1);
  if (!sig) return null;
  return safeEqual(sig, hmacHex(stateSecret(), sessionId)) ? sessionId : null;
}

/**
 * Sesión de setup detrás de un `state`. null = firma inválida, sesión
 * inexistente, ya usada o vencida.
 */
export async function resolveStateSession(state: string | undefined): Promise<SetupSessionWithRels | null> {
  if (!state) return null;
  const sessionId = verifyState(state);
  if (!sessionId) return null;
  return loadSetupSession(sessionId, 'INSTAGRAM');
}

// ── Ruteo del webhook por cualquiera de los ids conocidos ───────────────────

/**
 * Meta expone (al menos) tres ids por cuenta y hay mismatches confirmados sin
 * fix: `GET /me?fields=id` puede devolver `2803…` mientras el webhook manda
 * `entry[].id = 17841…`. Guardamos todos los observados en `meta.igIds` y
 * ruteamos por cualquiera.
 *
 * Primero por `externalId` (índice único, una query); recién si no matchea
 * buscamos entre las conexiones de Instagram por `meta.igIds`.
 */
export async function findInstagramConnection(entryId: string): Promise<Connection | null> {
  const direct = await prisma.connection.findUnique({
    where: { provider_externalId: { provider: 'INSTAGRAM', externalId: entryId } },
  });
  if (direct) return direct;

  const candidates = await prisma.connection.findMany({
    where: { provider: 'INSTAGRAM', status: { not: 'DISCONNECTED' } },
    select: { id: true, meta: true },
  });
  const hit = candidates.find((c) => {
    const meta = (c.meta as Record<string, unknown> | null) ?? {};
    const ids = Array.isArray(meta.igIds) ? (meta.igIds as unknown[]) : [];
    return ids.some((v) => String(v) === entryId);
  });
  if (!hit) return null;
  logger.info({ entryId, connectionId: hit.id }, 'instagram: ruteo por meta.igIds (id alternativo)');
  return prisma.connection.findUnique({ where: { id: hit.id } });
}

/** Agrega un id observado a `meta.igIds` sin duplicar. */
export async function rememberIgId(conn: Connection, igId: string): Promise<void> {
  const meta = (conn.meta as Record<string, unknown> | null) ?? {};
  const ids = new Set((Array.isArray(meta.igIds) ? (meta.igIds as unknown[]) : []).map(String));
  if (ids.has(igId)) return;
  ids.add(igId);
  await prisma.connection.update({
    where: { id: conn.id },
    data: { meta: { ...meta, igIds: [...ids] } as Prisma.InputJsonValue },
  });
}

// ── Paso 1: página hospedada ─────────────────────────────────────────────────

function authorizeStepUrl(sessionId: string): string {
  return `${loadEnv().PUBLIC_URL}/oauth/instagram/authorize/${sessionId}`;
}

interface ConnectCopy {
  title: string;
  heading: string;
  intro: (subscriber: string, tenant: string) => string;
  requirementsLead: string;
  reqProfessional: string;
  reqLogin: string;
  reqToggle: string;
  reqScopes: string;
  privacy: string;
  cta: string;
  expires: (iso: string) => string;
  reconnect: string;
}

/**
 * Copys de la página hospedada. El punto no negociable es el toggle
 * "Permitir acceso a los mensajes": si está apagado, la cuenta conecta pero
 * Meta responde `200 / 2534041` en cada envío y el cliente cree que fallamos
 * nosotros. Se resetea cada vez que re-autoriza.
 */
const COPY: Record<SetupLanguage, ConnectCopy> = {
  es: {
    title: 'Conectá tu Instagram',
    heading: 'Conectá tu Instagram',
    intro: (s, t) =>
      `Vas a conectar tu cuenta de Instagram para que <strong>${s}</strong> pueda recibir y responder tus mensajes directos desde ${t}.`,
    requirementsLead: 'Antes de empezar, revisá que se cumpla esto:',
    reqProfessional:
      'Tu cuenta de Instagram tiene que ser <strong>Business o Creator</strong>. Si es personal, cambiala en la app: <em>Configuración → Tipo de cuenta → Cambiar a cuenta profesional</em>.',
    reqLogin: 'Vas a autorizar con tu <strong>login de Instagram</strong>: no hace falta una página de Facebook.',
    reqToggle:
      'En la app de Instagram, dejá activado <strong>Configuración → Mensajes y respuestas a historias → Herramientas conectadas → Permitir acceso a los mensajes</strong>. Sin eso no podemos responder tus DMs.',
    reqScopes:
      'Los permisos que pedimos: <strong>perfil básico</strong>, <strong>mensajes directos</strong> y <strong>comentarios</strong>.',
    privacy:
      'No publicamos nada en tu nombre sin que lo pidas, no accedemos a tus fotos privadas ni a tus seguidores. Podés revocar el acceso cuando quieras desde Instagram.',
    cta: 'Conectar Instagram',
    expires: (iso) => `Este link vence el ${iso}.`,
    reconnect:
      'Estás <strong>reconectando</strong> una cuenta que ya estaba vinculada: entrá con esa misma cuenta de Instagram.',
  },
  en: {
    title: 'Connect your Instagram',
    heading: 'Connect your Instagram',
    intro: (s, t) =>
      `You are connecting your Instagram account so that <strong>${s}</strong> can receive and reply to your direct messages from ${t}.`,
    requirementsLead: 'Before you start, please check the following:',
    reqProfessional:
      'Your Instagram account must be a <strong>Business or Creator</strong> account. If it is personal, switch it in the app: <em>Settings → Account type → Switch to professional account</em>.',
    reqLogin: 'You will authorize with your <strong>Instagram login</strong>: no Facebook Page required.',
    reqToggle:
      'In the Instagram app, keep <strong>Settings → Messages and story replies → Connected tools → Allow access to messages</strong> turned ON. Without it we cannot reply to your DMs.',
    reqScopes:
      'Permissions we request: <strong>basic profile</strong>, <strong>direct messages</strong> and <strong>comments</strong>.',
    privacy:
      'We never post on your behalf unless you ask, and we do not access your private photos or your followers. You can revoke access from Instagram at any time.',
    cta: 'Connect Instagram',
    expires: (iso) => `This link expires on ${iso}.`,
    reconnect: 'You are <strong>reconnecting</strong> an already linked account: sign in with that same Instagram account.',
  },
  pt: {
    title: 'Conecte seu Instagram',
    heading: 'Conecte seu Instagram',
    intro: (s, t) =>
      `Você vai conectar sua conta do Instagram para que <strong>${s}</strong> possa receber e responder suas mensagens diretas em ${t}.`,
    requirementsLead: 'Antes de começar, confira o seguinte:',
    reqProfessional:
      'Sua conta do Instagram precisa ser <strong>Comercial ou de Criador</strong>. Se for pessoal, mude no app: <em>Configurações → Tipo de conta → Mudar para conta profissional</em>.',
    reqLogin: 'Você vai autorizar com o seu <strong>login do Instagram</strong>: não é preciso ter uma página do Facebook.',
    reqToggle:
      'No app do Instagram, mantenha ativado <strong>Configurações → Mensagens e respostas aos stories → Ferramentas conectadas → Permitir acesso às mensagens</strong>. Sem isso não conseguimos responder seus DMs.',
    reqScopes:
      'As permissões que pedimos: <strong>perfil básico</strong>, <strong>mensagens diretas</strong> e <strong>comentários</strong>.',
    privacy:
      'Não publicamos nada em seu nome sem que você peça, nem acessamos suas fotos privadas ou seus seguidores. Você pode revogar o acesso a qualquer momento pelo Instagram.',
    cta: 'Conectar Instagram',
    expires: (iso) => `Este link expira em ${iso}.`,
    reconnect: 'Você está <strong>reconectando</strong> uma conta já vinculada: entre com essa mesma conta do Instagram.',
  },
};

/**
 * `GET /connect/instagram/:token`. Página branded con los requisitos. Con `?go=1`
 * salta la página y redirige directo a Meta (para clientes que ya la vieron o
 * para integraciones que prefieren un solo hop).
 */
export async function startInstagramConnect(
  session: SetupSessionWithRels,
  req: Request,
  res: Response,
): Promise<void> {
  if (!isInstagramEnabled()) throw new AppError('INTERNAL', 'instagram_not_configured');

  if (req.query.go === '1') {
    authorizeRedirect(session, res);
    return;
  }

  await updateSetupState(session.id, { viewedAt: new Date().toISOString() }).catch((err: unknown) =>
    logger.debug({ err, sessionId: session.id }, 'instagram: no se pudo anotar el viewedAt'),
  );

  const lang = languageFor(session);
  const t = COPY[lang];
  const bodyHtml = `
  <p>${t.intro(esc(session.subscriber.name), esc(session.tenant.name))}</p>
  ${session.reconnectConnectionId ? `<p class="muted">${t.reconnect}</p>` : ''}
  <p class="muted">${esc(t.requirementsLead)}</p>
  <ul class="steps">
    <li>${t.reqProfessional}</li>
    <li>${t.reqLogin}</li>
    <li>${t.reqToggle}</li>
    <li>${t.reqScopes}</li>
  </ul>
  <p class="muted">${esc(t.privacy)}</p>
  <p><a class="btn" href="${esc(authorizeStepUrl(session.id))}">${esc(t.cta)}</a></p>
  <p class="muted">${esc(t.expires(session.expiresAt.toISOString()))}</p>`;

  res.status(200).type('html').send(
    renderPage({
      title: t.title,
      heading: t.heading,
      channelLabel: 'Instagram',
      tenantName: session.tenant.name,
      bodyHtml,
      language: lang,
      theme: themeFor(session),
    }),
  );
}

/** Paso 2: redirección a Meta con el `state` firmado. */
export function authorizeRedirect(session: SetupSessionWithRels, res: Response): void {
  if (!isInstagramEnabled()) throw new AppError('INTERNAL', 'instagram_not_configured');
  void markSetupProcessing(session.id);
  // En un reconnect forzamos re-auth: si el navegador tiene la sesión de otra
  // cuenta, el cliente conectaría la equivocada sin darse cuenta.
  res.redirect(302, authorizeUrl(signState(session.id), { forceReauth: Boolean(session.reconnectConnectionId) }));
}

// ── Paso 3: callback ─────────────────────────────────────────────────────────

export interface CompleteConnectResult {
  session: SetupSessionWithRels;
  connection: Connection;
}

function permissionsOf(raw: string[] | string | undefined): string[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string') return raw.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

/**
 * Canje del `code` → conexión activa y suscrita. Lanza (slug = `reason` del
 * failure redirect):
 *   - `invalid_state` si el state no valida o la sesión venció
 *   - `not_professional_account` si la cuenta no es Business/Creator
 *   - `reconnect_mismatch` si el link era de reconexión y entró con otra cuenta
 *   - `account_already_connected` si esa cuenta ya es de otro tenant
 *   - `token_exchange_failed` / `instagram_token_invalid` si Meta rechaza
 */
export async function completeConnect(params: { code: string; state: string }): Promise<CompleteConnectResult> {
  if (!isInstagramEnabled()) throw new AppError('INTERNAL', 'instagram_not_configured');

  const session = await resolveStateSession(params.state);
  if (!session) throw new AppError('BAD_REQUEST', 'invalid_state');

  let short;
  let long;
  try {
    short = await exchangeCode(params.code);
    long = await exchangeForLongLivedToken(short.access_token);
  } catch (err) {
    logger.error({ err, sessionId: session.id }, 'instagram: falló el canje del código');
    throw new AppError('BAD_REQUEST', 'token_exchange_failed');
  }

  const profile = await getAccountProfile(long.access_token);
  // `user_id` (17841…) es el que manda el webhook y con el que se envía; `id` es
  // app-scoped y NO sirve para rutear. Guardamos los dos.
  const igUserId = String(profile.user_id ?? short.user_id ?? profile.id ?? '');
  const appScopedId = profile.id ? String(profile.id) : undefined;
  if (!igUserId) throw new AppError('BAD_REQUEST', 'instagram_auth_failed');

  const accountType = (profile.account_type ?? '').toUpperCase();
  // En modo fake no hay cuenta real: no bloqueamos el flujo de desarrollo.
  if (accountType && !PROFESSIONAL_TYPES.has(accountType)) {
    logger.warn({ sessionId: session.id, accountType }, 'instagram: la cuenta no es profesional');
    throw new AppError('UNPROCESSABLE', 'not_professional_account');
  }

  // Reconnect acotado: el link exige re-autorizar EXACTAMENTE esa conexión.
  if (session.reconnectConnectionId) {
    const target = await prisma.connection.findUnique({ where: { id: session.reconnectConnectionId } });
    const knownIds = new Set<string>([target?.externalId ?? '']);
    for (const v of (((target?.meta as Record<string, unknown> | null) ?? {}).igIds as unknown[]) ?? []) {
      knownIds.add(String(v));
    }
    if (!target || (!knownIds.has(igUserId) && !(appScopedId && knownIds.has(appScopedId)))) {
      logger.warn(
        { sessionId: session.id, igUserId, expected: target?.externalId },
        'instagram: reconnect con una cuenta distinta',
      );
      throw new AppError('CONFLICT', 'reconnect_mismatch');
    }
  }

  const tokenExpiresAt = new Date(Date.now() + long.expires_in * 1000);
  const igIds = [...new Set([igUserId, ...(appScopedId ? [appScopedId] : [])])];

  // `(provider, externalId)` es único global: reconectar la misma cuenta
  // actualiza en vez de duplicar, y una cuenta tomada por otro tenant explota
  // con CONFLICT connection_already_linked (lo maneja la ruta del callback).
  const connection = await upsertConnection({
    tenantId: session.tenantId,
    channel: 'INSTAGRAM',
    provider: 'INSTAGRAM',
    externalId: igUserId,
    displayName: profile.username ? `@${profile.username}` : profile.name ?? igUserId,
    status: 'ACTIVE',
    credentials: { accessToken: long.access_token },
    tokenExpiresAt,
    meta: {
      igUserId,
      ...(appScopedId ? { appScopedId } : {}),
      igIds,
      ...(profile.username ? { username: profile.username } : {}),
      ...(profile.name ? { name: profile.name } : {}),
      ...(accountType ? { accountType } : {}),
      ...(profile.profile_picture_url ? { profilePictureUrl: profile.profile_picture_url } : {}),
      ...(profile.followers_count !== undefined ? { followersCount: profile.followers_count } : {}),
      ...(profile.follows_count !== undefined ? { followsCount: profile.follows_count } : {}),
      ...(profile.media_count !== undefined ? { mediaCount: profile.media_count } : {}),
      ...(profile.biography ? { biography: profile.biography } : {}),
      ...(profile.website ? { website: profile.website } : {}),
      permissions: permissionsOf(short.permissions),
      connectedAt: new Date().toISOString(),
    },
    subscriberIds: [session.subscriberId],
  });

  // Sin esto Meta no entrega NADA aunque el webhook esté bien configurado.
  // Best-effort: la conexión queda igual y se puede reintentar con
  // `POST /v1/instagram/accounts/:id/resubscribe`.
  let subscribedFields: string[] = [];
  try {
    await subscribeAccount(long.access_token);
    // Verificación explícita: la llamada puede devolver success y no dejar nada.
    subscribedFields = subscribedFieldsOf(await getSubscribedApps(long.access_token));
    const missing = INSTAGRAM_WEBHOOK_FIELDS.filter((f) => !subscribedFields.includes(f));
    if (missing.length) {
      logger.warn({ connectionId: connection.id, missing }, 'instagram: campos de webhook sin suscribir');
    }
  } catch (err) {
    logger.error(
      { err, connectionId: connection.id, igUserId },
      'instagram: la cuenta se conectó pero falló la suscripción al webhook',
    );
  }

  await prisma.connection.update({
    where: { id: connection.id },
    data: {
      meta: {
        ...((connection.meta as Record<string, unknown> | null) ?? {}),
        subscribedFields,
      } as Prisma.InputJsonValue,
      tokenNotifiedAt: null,
    },
  });

  // Health inmediato: si el cliente dejó apagado "Allow access to messages" o
  // faltan permisos, queremos saberlo ahora y no en el primer envío.
  const fresh = await prisma.connection.findUnique({ where: { id: connection.id } });
  if (fresh) await runHealth(fresh).catch((err: unknown) => logger.debug({ err }, 'instagram: health post-connect falló'));

  await completeSetupSession(session.id, connection.id);
  logger.info({ connectionId: connection.id, sessionId: session.id, igUserId }, 'instagram: cuenta conectada');
  return { session, connection: fresh ?? connection };
}

/** Marca la conexión como vencida (el cliente tiene que volver a autorizar). */
export async function markExpired(connectionId: string): Promise<void> {
  await setConnectionStatus(connectionId, 'EXPIRED', 'token_expired');
}
