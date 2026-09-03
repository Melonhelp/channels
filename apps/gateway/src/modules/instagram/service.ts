/**
 * Onboarding hospedado de Instagram (OAuth clásico — mucho más simple que el
 * Embedded Signup de WhatsApp).
 *
 *   1. El suscriptor pide un setup link (`POST /v1/instagram/setup-links`) y se
 *      lo pasa a SU cliente.
 *   2. El cliente abre `/connect/instagram/:token` → `startInstagramConnect`
 *      muestra una página branded con los requisitos y un botón.
 *   3. El botón va a `/oauth/instagram/authorize/:token` → `authorizeRedirect`
 *      redirige a Meta con un `state` FIRMADO (el token viaja por el navegador
 *      del cliente: sin firma cualquiera podría inducir un callback que conecte
 *      una cuenta al tenant equivocado).
 *   4. Meta vuelve a `/oauth/instagram/callback?code=&state=` →
 *      `completeConnect` canjea code → token corto → token largo (60 días), lee
 *      la cuenta, la persiste y **suscribe la cuenta al webhook**.
 *
 * El último paso es el que más se olvida: la config del webhook en el panel de
 * Meta declara qué campos querés, pero cada cuenta debe suscribirse aparte o no
 * llega ni un solo DM.
 */
import type { Connection } from '@prisma/client';
import type { Request, Response } from 'express';

import { loadEnv } from '../../config/env';
import { setConnectionStatus, upsertConnection } from '../../core/connections.service';
import { loadSetupSession, updateSetupState, completeSetupSession, type SetupSessionWithRels } from '../../core/setup.service';
import { hmacHex, safeEqual } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { esc, renderPage } from '../connect/layout';

import { authorizeUrl, exchangeCode, exchangeForLongLivedToken, getAccount, subscribeAccount } from './client';

export function isInstagramEnabled(): boolean {
  const env = loadEnv();
  return Boolean(env.INSTAGRAM_APP_ID && env.INSTAGRAM_APP_SECRET) || env.FAKE_PROVIDERS;
}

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
 * inexistente, ya usada o vencida (SetupSession expira a los 60 min).
 */
export async function resolveStateSession(state: string | undefined): Promise<SetupSessionWithRels | null> {
  if (!state) return null;
  const sessionId = verifyState(state);
  if (!sessionId) return null;
  return loadSetupSession(sessionId, 'INSTAGRAM');
}

// ── Paso 1: página hospedada ─────────────────────────────────────────────────

function authorizeStepUrl(sessionId: string): string {
  return `${loadEnv().PUBLIC_URL}/oauth/instagram/authorize/${sessionId}`;
}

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

  const bodyHtml = `
  <p>Vas a conectar tu cuenta de Instagram para que <strong>${esc(session.subscriber.name)}</strong> pueda
     recibir y responder tus mensajes directos desde ${esc(session.tenant.name)}.</p>
  <p class="muted">Antes de empezar, revisá que se cumpla esto:</p>
  <ul class="steps">
    <li>Tu cuenta de Instagram tiene que ser <strong>Business o Creator</strong>.
        Si es personal, cambiala en la app: <em>Configuración → Tipo de cuenta → Cambiar a cuenta profesional</em>.</li>
    <li>Vas a autorizar con tu <strong>login de Instagram</strong>: no hace falta una página de Facebook.</li>
    <li>Los permisos que pedimos son solo dos: <strong>ver el perfil básico</strong> de la cuenta y
        <strong>leer y responder mensajes directos</strong>.</li>
  </ul>
  <p class="muted">No publicamos nada, no accedemos a tus fotos ni a tus seguidores, y no leemos comentarios.
     Podés revocar el acceso cuando quieras desde Instagram.</p>
  <p><a class="btn" href="${esc(authorizeStepUrl(session.id))}">Conectar Instagram</a></p>
  <p class="muted">Este link vence el ${esc(session.expiresAt.toISOString())}.</p>`;

  res
    .status(200)
    .type('html')
    .send(
      renderPage({
        title: 'Conectá tu Instagram',
        heading: 'Conectá tu Instagram',
        channelLabel: 'Instagram',
        tenantName: session.tenant.name,
        bodyHtml,
      }),
    );
}

/** Paso 2: redirección a Meta con el `state` firmado. */
export function authorizeRedirect(session: SetupSessionWithRels, res: Response): void {
  if (!isInstagramEnabled()) throw new AppError('INTERNAL', 'instagram_not_configured');
  res.redirect(302, authorizeUrl(signState(session.id)));
}

// ── Paso 3: callback ─────────────────────────────────────────────────────────

export interface CompleteConnectResult {
  session: SetupSessionWithRels;
  connection: Connection;
}

/**
 * Canje del `code` → conexión activa y suscrita. Lanza:
 *   - `invalid_state` si el state no valida o la sesión venció
 *   - `connection_already_linked` (409) si esa cuenta de IG ya es de otro tenant
 *   - `instagram_request_failed_*` / `instagram_token_invalid` si Meta rechaza
 */
export async function completeConnect(params: { code: string; state: string }): Promise<CompleteConnectResult> {
  if (!isInstagramEnabled()) throw new AppError('INTERNAL', 'instagram_not_configured');

  const session = await resolveStateSession(params.state);
  if (!session) throw new AppError('BAD_REQUEST', 'invalid_state');

  const short = await exchangeCode(params.code);
  const long = await exchangeForLongLivedToken(short.access_token);
  const account = await getAccount(long.access_token);

  const tokenExpiresAt = new Date(Date.now() + long.expires_in * 1000);

  // `(provider, externalId)` es único global: reconectar la misma cuenta
  // actualiza en vez de duplicar, y una cuenta tomada por otro tenant explota
  // con CONFLICT connection_already_linked (lo maneja la ruta del callback).
  const connection = await upsertConnection({
    tenantId: session.tenantId,
    channel: 'INSTAGRAM',
    provider: 'INSTAGRAM',
    externalId: account.id,
    displayName: account.username ? `@${account.username}` : account.name ?? account.id,
    status: 'ACTIVE',
    credentials: { accessToken: long.access_token },
    tokenExpiresAt,
    meta: {
      ...(account.username ? { username: account.username } : {}),
      ...(account.name ? { name: account.name } : {}),
      ...(account.profile_picture_url ? { profilePictureUrl: account.profile_picture_url } : {}),
    },
    subscriberIds: [session.subscriberId],
  });

  // Sin esto Meta no entrega NADA aunque el webhook esté bien configurado.
  // Best-effort: la conexión queda igual y se puede reintentar con
  // `POST /v1/instagram/accounts/:id/resubscribe`.
  try {
    await subscribeAccount(long.access_token);
  } catch (err) {
    logger.error(
      { err, connectionId: connection.id, igUserId: account.id },
      'instagram: la cuenta se conectó pero falló la suscripción al webhook',
    );
  }

  await completeSetupSession(session.id, connection.id);
  logger.info({ connectionId: connection.id, sessionId: session.id }, 'instagram: cuenta conectada');
  return { session, connection };
}

/** Marca la conexión como vencida (el cliente tiene que volver a autorizar). */
export async function markExpired(connectionId: string): Promise<void> {
  await setConnectionStatus(connectionId, 'EXPIRED', 'token_expired');
}
