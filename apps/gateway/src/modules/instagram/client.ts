/**
 * Cliente de la Instagram Graph API — "Instagram API with Instagram Login".
 *
 * Elegimos esta variante (y no la de Facebook Login) porque NO exige que el
 * cliente tenga una página de Facebook vinculada: conecta con su login de
 * Instagram y listo. Menos fricción en el onboarding, que es donde se pierde
 * gente.
 *
 * A diferencia de WhatsApp (donde Kapso es el Tech Provider e intermedia todo),
 * acá hablamos con Meta directo. Eso implica dos cosas que Kapso nos resolvía:
 *   - el token es POR CUENTA y vence a los 60 días (ver refreshLongLivedToken y
 *     `refresh.ts`);
 *   - el webhook es UNO SOLO para todas las cuentas conectadas: el ruteo lo
 *     hacemos nosotros por `igUserId` (ver `instagram.routes.ts`).
 *
 * Hosts (son distintos y NO son intercambiables):
 *   - www.instagram.com   → ventana de autorización (paso 1 del OAuth)
 *   - api.instagram.com   → canje del código por token corto
 *   - graph.instagram.com → todo lo demás (token largo, cuenta, envío, perfil,
 *     comentarios, messenger_profile, conversaciones)
 *
 * Versión de Graph: v25.0. Meta rota versiones (~2 años de vida) y además
 * introduce breaking changes DENTRO de una versión, así que la constante está
 * en un solo lugar.
 *
 * Nunca se loguean tokens: `redactUrl`/`redactBody` los tapan antes de pino.
 * Con FAKE_PROVIDERS=1 ninguna función sale a la red: devuelven fakes plausibles.
 */
import { loadEnv } from '../../config/env';
import { AppError, type ErrorCode } from '../../shared/errors';
import { randomToken } from '../../shared/ids';
import { logger } from '../../shared/logger';

const AUTHORIZE_HOST = 'https://www.instagram.com';
const OAUTH_HOST = 'https://api.instagram.com';
const GRAPH_HOST = 'https://graph.instagram.com';
export const GRAPH_VERSION = 'v25.0';
const DEFAULT_TIMEOUT_MS = 20_000;

/** Tope de descarga de adjuntos (los DMs de IG no superan esto en la práctica). */
export const MEDIA_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Límites duros de Meta. Los validamos ANTES de salir a la red: un 400 de Meta
 * por un título de 21 chars es un error de integración, no del cliente.
 */
export const IG_LIMITS = {
  /** Texto de un DM: 1000 BYTES en UTF-8 (no chars). */
  textBytes: 1000,
  imageBytes: 8 * 1024 * 1024,
  mediaBytes: 25 * 1024 * 1024,
  quickReplies: 13,
  quickReplyTitle: 20,
  buttons: 3,
  buttonTemplateText: 640,
  genericElements: 10,
  genericTitle: 80,
  iceBreakers: 4,
  persistentMenuItems: 5,
} as const;

/**
 * Permisos. `manage_comments` habilita moderación de comentarios y las private
 * replies (comentario → DM), que son media plataforma de Instagram. Pedir de más
 * hace fallar el App Review, pedir de menos deja el producto a medias.
 */
export const INSTAGRAM_SCOPES = [
  'instagram_business_basic',
  'instagram_business_manage_messages',
  'instagram_business_manage_comments',
] as const;

/**
 * Campos de webhook a suscribir por cuenta. Nombres de la REFERENCIA de webhooks
 * (singular `message_reactions` / `messaging_referral`): la guía de Send Messages
 * los lista en plural y con esos nombres la suscripción falla entera con
 * `(#100) Param subscribed_fields[N] must be one of {…}`.
 *
 * `message_echoes` NO va: en esta API los echoes llegan dentro de `messages` con
 * `is_echo: true`, y suscribirlo revienta la llamada (que es atómica → la cuenta
 * queda sin suscribir a NADA).
 */
export const INSTAGRAM_WEBHOOK_FIELDS = [
  'messages',
  'messaging_postbacks',
  'messaging_seen',
  'message_reactions',
  'messaging_referral',
  'comments',
] as const;

function isFake(): boolean {
  return loadEnv().FAKE_PROVIDERS;
}

function appId(): string {
  const id = loadEnv().INSTAGRAM_APP_ID;
  if (!id) throw new AppError('INTERNAL', 'instagram_not_configured');
  return id;
}

function appSecret(): string {
  const secret = loadEnv().INSTAGRAM_APP_SECRET;
  if (!secret) throw new AppError('INTERNAL', 'instagram_not_configured');
  return secret;
}

/**
 * Callback OAuth. Debe coincidir EXACTO con la redirect URI cargada en el panel
 * de Meta o el canje del código falla con un error poco descriptivo.
 */
export function redirectUri(): string {
  const env = loadEnv();
  return env.INSTAGRAM_REDIRECT_URI ?? `${env.PUBLIC_URL}/oauth/instagram/callback`;
}

/** URL versionada del Graph de Instagram. `path` empieza con '/'. */
function graph(path: string): string {
  return `${GRAPH_HOST}/${GRAPH_VERSION}${path}`;
}

// ── Errores de Meta → slugs tipados ─────────────────────────────────────────

interface GraphErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    error_user_title?: string;
    error_user_msg?: string;
    fbtrace_id?: string;
  };
  error_type?: string;
  error_message?: string;
}

/** Cabeceras de cuota que Meta devuelve en (casi) toda respuesta del Graph. */
export interface GraphUsage {
  app?: unknown;
  businessUseCase?: unknown;
  /** Segundos sugeridos de espera (de `estimated_time_to_regain_access`, en minutos). */
  retryAfter?: number;
}

function parseJsonHeader(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * `X-App-Usage` (cuota de la app) y `X-Business-Use-Case-Usage` (cuota por
 * cuenta profesional). Sin esto uno se entera del rate limit cuando ya está
 * bloqueado; con esto se puede frenar antes.
 */
export function parseUsageHeaders(headers: Headers): GraphUsage {
  const app = parseJsonHeader(headers.get('x-app-usage'));
  const buc = parseJsonHeader(headers.get('x-business-use-case-usage'));
  const usage: GraphUsage = {};
  if (app !== undefined) usage.app = app;
  if (buc !== undefined) usage.businessUseCase = buc;

  // BUC: { "<id>": [{ estimated_time_to_regain_access: <minutos>, … }] }
  let minutes = 0;
  if (buc && typeof buc === 'object') {
    for (const entries of Object.values(buc as Record<string, unknown>)) {
      for (const e of Array.isArray(entries) ? entries : []) {
        const m = (e as { estimated_time_to_regain_access?: number })?.estimated_time_to_regain_access;
        if (typeof m === 'number' && m > minutes) minutes = m;
      }
    }
  }
  const retryAfterHeader = Number(headers.get('retry-after') ?? '');
  const retryAfter = minutes > 0 ? minutes * 60 : Number.isFinite(retryAfterHeader) ? retryAfterHeader : 0;
  if (retryAfter > 0) usage.retryAfter = retryAfter;
  return usage;
}

export interface MetaErrorMapping {
  slug: string;
  code: ErrorCode;
}

/**
 * Traduce el error de Meta a un slug estable que el suscriptor pueda matchear.
 * El orden importa: los subcódigos son más específicos que los códigos.
 *
 *   190 / OAuthException  → instagram_token_invalid   (hay que reconectar)
 *   10 · 2534022          → window_expired            (fuera de las 24 h)
 *   200 · 2534041         → messages_access_disabled  ("Allow access to messages" OFF)
 *   100 · 2534025         → private_reply_invalid     (>7 días, borrado, bloqueado)
 *   10900                 → already_replied           (1 private reply por comentario)
 *   4 · 17 · 32 · 368 · 613 · HTTP 429 → rate_limited
 */
export function mapMetaError(status: number, json: unknown): MetaErrorMapping {
  const body = json as GraphErrorBody | undefined;
  const e = body?.error;
  const code = e?.code;
  const sub = e?.error_subcode;
  const type = e?.type ?? body?.error_type;

  if (sub === 2534022) return { slug: 'window_expired', code: 'UNPROCESSABLE' };
  if (sub === 2534041) return { slug: 'messages_access_disabled', code: 'UNPROCESSABLE' };
  if (sub === 2534025) return { slug: 'private_reply_invalid', code: 'UNPROCESSABLE' };
  if (sub === 1404169) return { slug: 'rate_limited', code: 'RATE_LIMITED' };
  if (sub === 2534037) return { slug: 'not_thread_owner', code: 'UNPROCESSABLE' };
  if (sub === 2018300) return { slug: 'thread_controlled_by_other_app', code: 'UNPROCESSABLE' };

  if (code === 10900) return { slug: 'already_replied', code: 'UNPROCESSABLE' };
  if (code === 190 || type === 'OAuthException') return { slug: 'instagram_token_invalid', code: 'UNAUTHORIZED' };
  if (code === 10) return { slug: 'window_expired', code: 'UNPROCESSABLE' };
  if (code === 200) return { slug: 'messages_access_disabled', code: 'UNPROCESSABLE' };
  if (code === 4 || code === 17 || code === 32 || code === 368 || code === 613) {
    return { slug: 'rate_limited', code: 'RATE_LIMITED' };
  }
  if (status === 429) return { slug: 'rate_limited', code: 'RATE_LIMITED' };
  if (status === 401 || status === 403) return { slug: 'instagram_token_invalid', code: 'UNAUTHORIZED' };
  return { slug: `instagram_request_failed_${status}`, code: 'BAD_REQUEST' };
}

/**
 * Token revocado/vencido. Se mantiene exportado porque `provider.ts` y
 * `refresh.ts` reaccionan marcando la conexión EXPIRED.
 */
export function isTokenError(status: number, json: unknown): boolean {
  return mapMetaError(status, json).slug === 'instagram_token_invalid';
}

// ── HTTP con redacción de tokens ─────────────────────────────────────────────

function redactUrl(url: string): string {
  return url.replace(/(access_token=)[^&]*/g, '$1***').replace(/(client_secret=)[^&]*/g, '$1***');
}

function redactBody(s: string): string {
  return s
    .replace(/"access_token"\s*:\s*"[^"]*"/g, '"access_token":"***"')
    .replace(/(access_token=)[^&"]*/g, '$1***');
}

async function request<T>(url: string, init: RequestInit & { timeoutMs?: number }, label: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let status = 0;
  let raw = '';
  let usage: GraphUsage = {};
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    status = res.status;
    raw = await res.text();
    usage = parseUsageHeaders(res.headers);
  } catch (err) {
    logger.error({ err, label }, 'instagram: request falló (red/timeout)');
    throw new AppError('INTERNAL', 'instagram_request_failed');
  } finally {
    clearTimeout(timer);
  }

  if (usage.app !== undefined || usage.businessUseCase !== undefined) {
    logger.info({ label, usage }, 'instagram: cuota de la Graph API');
  }

  let json: unknown;
  try {
    json = raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    json = undefined;
  }

  if (status < 200 || status >= 300) {
    const detail = redactBody(raw.slice(0, 500));
    const mapped = mapMetaError(status, json);
    const err = (json as GraphErrorBody | undefined)?.error;
    logger.error(
      { label, status, url: redactUrl(url), slug: mapped.slug, code: err?.code, subcode: err?.error_subcode, body: detail },
      'instagram: request failed',
    );
    throw new AppError(mapped.code, mapped.slug, {
      status,
      ...(err?.code !== undefined ? { metaCode: err.code } : {}),
      ...(err?.error_subcode !== undefined ? { metaSubcode: err.error_subcode } : {}),
      ...(err?.fbtrace_id ? { fbtraceId: err.fbtrace_id } : {}),
      ...(usage.retryAfter ? { retryAfter: usage.retryAfter } : {}),
      detail,
    });
  }
  return json as T;
}

function jsonPost(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

// ── OAuth ────────────────────────────────────────────────────────────────────

/**
 * URL a la que mandamos al cliente para que autorice su cuenta.
 *
 * La ventana de autorización vive en `www.instagram.com/oauth/authorize` (el
 * host de la doc oficial de Business Login). `force_reauth=true` fuerza a
 * reintroducir credenciales: es lo que queremos en un reconnect, donde el
 * riesgo es que el navegador tenga la sesión de OTRA cuenta.
 */
export function authorizeUrl(state: string, opts: { forceReauth?: boolean } = {}): string {
  if (isFake()) {
    // Modo fake: saltamos Meta y volvemos derecho a nuestro callback con un code
    // de mentira, para poder recorrer el onboarding completo sin cuenta real.
    return `${loadEnv().PUBLIC_URL}/oauth/instagram/callback?code=fake_code&state=${encodeURIComponent(state)}`;
  }
  const params = new URLSearchParams({
    client_id: appId(),
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: INSTAGRAM_SCOPES.join(','),
    state,
    ...(opts.forceReauth ? { force_reauth: 'true' } : {}),
  });
  return `${AUTHORIZE_HOST}/oauth/authorize?${params.toString()}`;
}

export interface ShortLivedToken {
  access_token: string;
  /** OJO: este es el Instagram Business ID (el mismo que manda el webhook). */
  user_id: string | number;
  permissions?: string[] | string;
}

/** Paso 1: canjea el `code` del redirect por un token corto (1 hora). */
export async function exchangeCode(code: string): Promise<ShortLivedToken> {
  if (isFake()) {
    return { access_token: 'fake_short', user_id: '0', permissions: INSTAGRAM_SCOPES.join(',') };
  }
  const body = new URLSearchParams({
    client_id: appId(),
    client_secret: appSecret(),
    grant_type: 'authorization_code',
    redirect_uri: redirectUri(),
    code,
  });
  // Meta devuelve a veces { data: [ {...} ] } y a veces el objeto plano.
  const res = await request<ShortLivedToken & { data?: ShortLivedToken[] }>(
    `${OAUTH_HOST}/oauth/access_token`,
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body },
    'oauth/access_token',
  );
  return res?.data?.[0] ?? res;
}

export interface LongLivedToken {
  access_token: string;
  token_type?: string;
  /** Segundos hasta el vencimiento (típico: 60 días = 5184000). */
  expires_in: number;
}

/** Paso 2: cambia el token corto por uno largo (60 días). El corto muere en 1 h. */
export async function exchangeForLongLivedToken(shortToken: string): Promise<LongLivedToken> {
  if (isFake()) return { access_token: 'fake_long', expires_in: 5_184_000 };
  const params = new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: appSecret(),
    access_token: shortToken,
  });
  return request<LongLivedToken>(`${GRAPH_HOST}/access_token?${params.toString()}`, {}, 'access_token');
}

/**
 * Renueva un token largo por otros 60 días.
 *
 * Meta solo lo permite si el token tiene **más de 24 horas de vida** y no está
 * vencido. Una vez vencido no hay refresh posible: el cliente tiene que volver a
 * autorizar. Por eso el cron corre con 15 días de margen (ver `refresh.ts`).
 */
export async function refreshLongLivedToken(longToken: string): Promise<LongLivedToken> {
  if (isFake()) return { access_token: 'fake_long', expires_in: 5_184_000 };
  const params = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: longToken });
  return request<LongLivedToken>(`${GRAPH_HOST}/refresh_access_token?${params.toString()}`, {}, 'refresh_access_token');
}

// ── Cuenta ───────────────────────────────────────────────────────────────────

export interface InstagramAccount {
  id: string;
  username?: string;
  name?: string;
  profile_picture_url?: string;
}

/**
 * Datos de la cuenta conectada. OJO con el id: en esta API `/me` devuelve DOS
 * ids distintos:
 *   - `id`      → id app-scoped (ej. 2794…). NO es el que usa el webhook.
 *   - `user_id` → el Instagram Business ID / IGID (ej. 17841…). **Este es el que
 *     el webhook manda como `entry.id`** y con el que hay que rutear + enviar.
 * Es un problema conocido y sin doc oficial. Devolvemos `user_id` como `id`.
 */
export async function getAccount(token: string): Promise<InstagramAccount> {
  if (isFake()) {
    return { id: `fake_ig_${randomToken(6)}`, username: 'fake_business', name: 'Fake Business' };
  }
  const params = new URLSearchParams({
    fields: 'user_id,id,username,name,profile_picture_url',
    access_token: token,
  });
  const data = await request<InstagramAccount & { user_id?: string | number }>(graph(`/me?${params.toString()}`), {}, 'me');
  return { ...data, id: String(data.user_id ?? data.id) };
}

/** Perfil completo de la cuenta conectada (lo que muestra `GET …/profile`). */
export interface InstagramAccountProfile {
  /** IG Professional Account ID (`17841…`) — el de `entry[].id` del webhook. */
  user_id?: string;
  /** Id app-scoped que devuelve `/me?fields=id`. */
  id?: string;
  username?: string;
  name?: string;
  /** BUSINESS | CREATOR | PERSONAL — si no es de las dos primeras, no sirve. */
  account_type?: string;
  profile_picture_url?: string;
  followers_count?: number;
  follows_count?: number;
  media_count?: number;
  biography?: string;
  website?: string;
}

const ACCOUNT_PROFILE_FIELDS =
  'user_id,id,username,name,account_type,profile_picture_url,followers_count,follows_count,media_count,biography,website';

export async function getAccountProfile(token: string): Promise<InstagramAccountProfile> {
  if (isFake()) {
    return {
      user_id: `1784100000${randomToken(4)}`,
      id: `2803${randomToken(8)}`,
      username: 'fake_business',
      name: 'Fake Business',
      account_type: 'BUSINESS',
      profile_picture_url: 'https://example.invalid/pic.jpg',
      followers_count: 1234,
      follows_count: 42,
      media_count: 17,
      biography: 'Cuenta de prueba',
      website: 'https://example.invalid',
    };
  }
  const params = new URLSearchParams({ fields: ACCOUNT_PROFILE_FIELDS, access_token: token });
  const data = await request<InstagramAccountProfile & { user_id?: string | number }>(
    graph(`/me?${params.toString()}`),
    {},
    'me:profile',
  );
  return { ...data, ...(data.user_id !== undefined ? { user_id: String(data.user_id) } : {}) };
}

/**
 * Suscribe la app a los webhooks de ESTA cuenta.
 *
 * Sin esto Meta no manda nada aunque el webhook esté configurado a nivel de app:
 * la config del panel declara qué campos querés, pero cada cuenta tiene que
 * suscribirse explícitamente. Es el paso que más se olvida (y el toggle gris
 * "Unsubscribe" del panel engaña: gris = inactivo).
 *
 * La llamada es ATÓMICA: un solo nombre de campo mal escrito deja la cuenta sin
 * suscribir a nada. Por eso la lista vive en `INSTAGRAM_WEBHOOK_FIELDS`.
 */
export async function subscribeAccount(
  token: string,
  fields: readonly string[] = INSTAGRAM_WEBHOOK_FIELDS,
): Promise<void> {
  if (isFake()) return;
  const params = new URLSearchParams({ subscribed_fields: fields.join(','), access_token: token });
  const r = await request<{ success?: boolean }>(
    graph(`/me/subscribed_apps?${params.toString()}`),
    { method: 'POST' },
    'me/subscribed_apps:POST',
  );
  logger.info({ success: r?.success, fields }, 'instagram: cuenta suscrita al webhook');
}

/** Desuscribe la cuenta del webhook (al desconectar/eliminar). Best-effort. */
export async function unsubscribeAccount(token: string): Promise<void> {
  if (isFake()) return;
  const params = new URLSearchParams({ access_token: token });
  await request<{ success?: boolean }>(
    graph(`/me/subscribed_apps?${params.toString()}`),
    { method: 'DELETE' },
    'me/subscribed_apps:DELETE',
  );
}

export interface SubscribedApp {
  /** Campos a los que está suscrita la app para esta cuenta. */
  subscribed_fields?: string[];
  [k: string]: unknown;
}

/** Diagnóstico: ¿la cuenta sigue suscrita al webhook? (health de la consola). */
export async function getSubscribedApps(token: string): Promise<SubscribedApp[]> {
  if (isFake()) return [{ subscribed_fields: [...INSTAGRAM_WEBHOOK_FIELDS] }];
  const params = new URLSearchParams({ access_token: token });
  const r = await request<{ data?: SubscribedApp[] }>(
    graph(`/me/subscribed_apps?${params.toString()}`),
    {},
    'me/subscribed_apps:GET',
  );
  return r?.data ?? [];
}

/** Campos del webhook realmente activos para la cuenta (unión de todas las apps). */
export function subscribedFieldsOf(apps: SubscribedApp[]): string[] {
  return [...new Set(apps.flatMap((a) => a.subscribed_fields ?? []))];
}

// ── Perfil del contacto ──────────────────────────────────────────────────────

export interface InstagramUserProfile {
  name?: string;
  username?: string;
  profile_pic?: string;
  follower_count?: number;
  is_user_follow_business?: boolean;
  is_business_follow_user?: boolean;
  is_verified_user?: boolean;
}

const USER_PROFILE_FIELDS =
  'name,username,profile_pic,follower_count,is_user_follow_business,is_business_follow_user,is_verified_user';

/**
 * Perfil público de quien nos escribe (para ponerle nombre al contacto).
 *
 * Solo funciona **después de que el usuario mandó un DM** (o tocó un ice breaker
 * / el menú): el consentimiento se setea ahí. Para alguien que solo comentó, no
 * hay perfil. `profile_pic` es una URL de CDN que expira en días → re-hospedar.
 */
export async function getUserProfile(igsid: string, token: string): Promise<InstagramUserProfile | null> {
  if (isFake()) return { name: 'Fake Peer', username: 'fake_peer', follower_count: 10, is_verified_user: false };
  try {
    const params = new URLSearchParams({ fields: USER_PROFILE_FIELDS, access_token: token });
    return await request<InstagramUserProfile>(
      graph(`/${encodeURIComponent(igsid)}?${params.toString()}`),
      {},
      'user-profile',
    );
  } catch (err) {
    // El nombre es decorativo: si falla, el contacto igual queda con su IGSID.
    logger.debug({ err, igsid }, 'instagram: perfil del peer no disponible');
    return null;
  }
}

// ── Envío ────────────────────────────────────────────────────────────────────

export interface InstagramSendResult {
  recipient_id?: string;
  message_id?: string;
}

export type InstagramAttachmentType = 'image' | 'audio' | 'video' | 'file';
export type InstagramSenderAction = 'mark_seen' | 'typing_on' | 'typing_off';

export interface SendOpts {
  /** Tag HUMAN_AGENT: extiende la ventana a 7 días. SOLO respuestas humanas. */
  humanAgent?: boolean;
  /** `reply_to: { mid }` — citar un mensaje concreto del hilo. */
  replyTo?: string;
}

function tagFields(opts: SendOpts): Record<string, unknown> {
  return opts.humanAgent ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' } : {};
}

function replyFields(opts: SendOpts): Record<string, unknown> {
  return opts.replyTo ? { reply_to: { mid: opts.replyTo } } : {};
}

async function postMessages(igUserId: string, body: Record<string, unknown>, label = 'messages'): Promise<InstagramSendResult> {
  if (isFake()) return { message_id: `fake_mid_${randomToken(10)}` };
  return request<InstagramSendResult>(graph(`/${encodeURIComponent(igUserId)}/messages`), jsonPost(body), label);
}

/** Longitud en bytes UTF-8 (el límite de Meta es en bytes, no en caracteres). */
export function utf8Bytes(s: string): number {
  return Buffer.byteLength(s, 'utf8');
}

function assertText(text: string): void {
  if (!text) throw new AppError('BAD_REQUEST', 'text_required');
  if (utf8Bytes(text) > IG_LIMITS.textBytes) {
    throw new AppError('UNPROCESSABLE', 'text_too_long', { maxBytes: IG_LIMITS.textBytes, bytes: utf8Bytes(text) });
  }
}

/**
 * Manda un DM de texto.
 *
 * Ventana de 24 h: fuera de ella Meta rechaza el envío y NO hay plantillas para
 * reabrir (a diferencia de WhatsApp). El chequeo previo vive en el núcleo
 * (`core/messages.service`); acá solo propagamos el error.
 *
 * `humanAgent` agrega `tag: 'HUMAN_AGENT'`, que extiende la ventana a 7 días —
 * **solo para humanos reales**. Usarlo desde un bot es motivo de baja de la app.
 */
export async function sendText(
  igUserId: string,
  recipientIgsid: string,
  text: string,
  token: string,
  opts: SendOpts = {},
): Promise<InstagramSendResult> {
  assertText(text);
  return postMessages(igUserId, {
    recipient: { id: recipientIgsid },
    message: { text, ...replyFields(opts) },
    ...tagFields(opts),
    access_token: token,
  });
}

/** Manda un adjunto por URL pública (Meta lo descarga; no subimos bytes). */
export async function sendAttachment(
  igUserId: string,
  recipientIgsid: string,
  attachment: { type: InstagramAttachmentType; url: string },
  token: string,
  opts: SendOpts = {},
): Promise<InstagramSendResult> {
  return postMessages(igUserId, {
    recipient: { id: recipientIgsid },
    message: { attachment: { type: attachment.type, payload: { url: attachment.url } }, ...replyFields(opts) },
    ...tagFields(opts),
    access_token: token,
  });
}

/** Comparte un post PROPIO de la cuenta como mensaje. Ajeno → error de Meta. */
export async function sendMediaShare(
  igUserId: string,
  recipientIgsid: string,
  postId: string,
  token: string,
  opts: SendOpts = {},
): Promise<InstagramSendResult> {
  return postMessages(igUserId, {
    recipient: { id: recipientIgsid },
    message: { attachment: { type: 'MEDIA_SHARE', payload: { id: postId } } },
    ...tagFields(opts),
    access_token: token,
  });
}

/** Acciones no-mensaje: acuse de lectura y "escribiendo…". */
export async function sendAction(
  igUserId: string,
  recipientIgsid: string,
  action: InstagramSenderAction,
  token: string,
): Promise<void> {
  if (isFake()) return;
  // La request SOLO debe llevar recipient + sender_action (nada de `message`).
  await request<InstagramSendResult>(
    graph(`/${encodeURIComponent(igUserId)}/messages`),
    jsonPost({ recipient: { id: recipientIgsid }, sender_action: action, access_token: token }),
    'messages:sender_action',
  );
}

/** Reacciona a un mensaje del peer (API de reacciones, dic-2025). */
export async function sendReaction(
  igUserId: string,
  recipientIgsid: string,
  mid: string,
  emoji: string,
  token: string,
): Promise<InstagramSendResult> {
  return postMessages(
    igUserId,
    {
      recipient: { id: recipientIgsid },
      sender_action: 'react',
      payload: { message_id: mid, reaction: emoji },
      access_token: token,
    },
    'messages:react',
  );
}

/** Quita la reacción puesta por la cuenta a un mensaje. */
export async function sendUnreaction(
  igUserId: string,
  recipientIgsid: string,
  mid: string,
  token: string,
): Promise<InstagramSendResult> {
  return postMessages(
    igUserId,
    {
      recipient: { id: recipientIgsid },
      sender_action: 'unreact',
      payload: { message_id: mid },
      access_token: token,
    },
    'messages:unreact',
  );
}

export interface IgQuickReply {
  title: string;
  payload: string;
  contentType?: 'text' | 'user_phone_number' | 'user_email';
}

/**
 * Texto + quick replies. Máx. 13 opciones, título ≤ 20 chars.
 * **No se ven en Instagram desktop** — documentarlo, no es un bug nuestro.
 */
export async function sendQuickReplies(
  igUserId: string,
  recipientIgsid: string,
  text: string,
  quickReplies: IgQuickReply[],
  token: string,
  opts: SendOpts = {},
): Promise<InstagramSendResult> {
  assertText(text);
  if (quickReplies.length === 0) throw new AppError('BAD_REQUEST', 'quick_replies_required');
  if (quickReplies.length > IG_LIMITS.quickReplies) {
    throw new AppError('UNPROCESSABLE', 'too_many_quick_replies', { max: IG_LIMITS.quickReplies });
  }
  const bad = quickReplies.find((q) => q.title.length > IG_LIMITS.quickReplyTitle);
  if (bad) throw new AppError('UNPROCESSABLE', 'quick_reply_title_too_long', { max: IG_LIMITS.quickReplyTitle, title: bad.title });

  return postMessages(
    igUserId,
    {
      recipient: { id: recipientIgsid },
      message: {
        text,
        quick_replies: quickReplies.map((q) => ({
          content_type: q.contentType ?? 'text',
          title: q.title,
          payload: q.payload,
        })),
        ...replyFields(opts),
      },
      ...tagFields(opts),
      access_token: token,
    },
    'messages:quick_replies',
  );
}

export interface IgButton {
  type: 'web_url' | 'postback';
  title: string;
  url?: string;
  payload?: string;
}

function metaButton(b: IgButton): Record<string, unknown> {
  if (b.type === 'web_url') {
    if (!b.url) throw new AppError('BAD_REQUEST', 'button_url_required', { title: b.title });
    return { type: 'web_url', title: b.title, url: b.url };
  }
  if (!b.payload) throw new AppError('BAD_REQUEST', 'button_payload_required', { title: b.title });
  return { type: 'postback', title: b.title, payload: b.payload };
}

function assertButtons(buttons: IgButton[]): void {
  if (buttons.length < 1) throw new AppError('BAD_REQUEST', 'buttons_required');
  if (buttons.length > IG_LIMITS.buttons) {
    throw new AppError('UNPROCESSABLE', 'too_many_buttons', { max: IG_LIMITS.buttons });
  }
}

/** Button template: texto ≤ 640 chars + 1–3 botones. */
export async function sendButtonTemplate(
  igUserId: string,
  recipientIgsid: string,
  text: string,
  buttons: IgButton[],
  token: string,
  opts: SendOpts = {},
): Promise<InstagramSendResult> {
  if (!text) throw new AppError('BAD_REQUEST', 'text_required');
  if (text.length > IG_LIMITS.buttonTemplateText) {
    throw new AppError('UNPROCESSABLE', 'text_too_long', { max: IG_LIMITS.buttonTemplateText });
  }
  assertButtons(buttons);
  return postMessages(
    igUserId,
    {
      recipient: { id: recipientIgsid },
      message: {
        attachment: {
          type: 'template',
          payload: { template_type: 'button', text, buttons: buttons.map(metaButton) },
        },
      },
      ...tagFields(opts),
      access_token: token,
    },
    'messages:button_template',
  );
}

export interface IgGenericElement {
  title: string;
  subtitle?: string;
  imageUrl?: string;
  defaultActionUrl?: string;
  buttons?: IgButton[];
}

/** Generic template (carrusel): máx. 10 elementos, 3 botones por elemento. */
export async function sendGenericTemplate(
  igUserId: string,
  recipientIgsid: string,
  elements: IgGenericElement[],
  token: string,
  opts: SendOpts = {},
): Promise<InstagramSendResult> {
  if (elements.length === 0) throw new AppError('BAD_REQUEST', 'elements_required');
  if (elements.length > IG_LIMITS.genericElements) {
    throw new AppError('UNPROCESSABLE', 'too_many_elements', { max: IG_LIMITS.genericElements });
  }
  const mapped = elements.map((el) => {
    if (!el.title) throw new AppError('BAD_REQUEST', 'element_title_required');
    if (el.buttons) assertButtons(el.buttons);
    return {
      title: el.title.slice(0, IG_LIMITS.genericTitle),
      ...(el.subtitle ? { subtitle: el.subtitle.slice(0, IG_LIMITS.genericTitle) } : {}),
      ...(el.imageUrl ? { image_url: el.imageUrl } : {}),
      ...(el.defaultActionUrl
        ? { default_action: { type: 'web_url', url: el.defaultActionUrl } }
        : {}),
      ...(el.buttons?.length ? { buttons: el.buttons.map(metaButton) } : {}),
    };
  });

  return postMessages(
    igUserId,
    {
      recipient: { id: recipientIgsid },
      message: {
        attachment: { type: 'template', payload: { template_type: 'generic', elements: mapped } },
      },
      ...tagFields(opts),
      access_token: token,
    },
    'messages:generic_template',
  );
}

/**
 * Private reply: contesta por DM a quien comentó. `recipient: { comment_id }`.
 *
 * Reglas de Meta (las validamos antes en la ruta v1):
 *   - 7 días desde el comentario (en Live: solo durante la emisión);
 *   - UN SOLO mensaje por comentario (`10900 Activity already replied to`);
 *   - **no abre la ventana de 24 h**: hasta que el usuario conteste, no se puede
 *     seguir escribiendo.
 */
export async function sendPrivateReply(
  igUserId: string,
  commentId: string,
  text: string,
  token: string,
): Promise<InstagramSendResult> {
  assertText(text);
  return postMessages(
    igUserId,
    { recipient: { comment_id: commentId }, message: { text }, access_token: token },
    'messages:private_reply',
  );
}

// ── Comentarios ──────────────────────────────────────────────────────────────

export interface IgComment {
  id: string;
  text?: string;
  timestamp?: string;
  username?: string;
  hidden?: boolean;
  like_count?: number;
  parent_id?: string;
  from?: { id?: string; username?: string };
  media?: { id?: string; media_product_type?: string };
}

const COMMENT_FIELDS = 'id,text,timestamp,username,hidden,like_count,parent_id,from,media{id,media_product_type}';

/** Comentarios de un post/reel propio. */
export async function listComments(mediaId: string, token: string, limit = 50): Promise<IgComment[]> {
  if (isFake()) return [{ id: `fake_c_${randomToken(6)}`, text: 'qué lindo', username: 'fake_peer' }];
  const params = new URLSearchParams({ fields: COMMENT_FIELDS, limit: String(limit), access_token: token });
  const r = await request<{ data?: IgComment[] }>(
    graph(`/${encodeURIComponent(mediaId)}/comments?${params.toString()}`),
    {},
    'media/comments',
  );
  return r?.data ?? [];
}

/** Detalle de un comentario. El webhook a veces llega sin `text`. */
export async function getComment(commentId: string, token: string): Promise<IgComment | null> {
  if (isFake()) return { id: commentId, text: 'comentario falso', username: 'fake_peer', from: { id: 'fake_peer_id' } };
  try {
    const params = new URLSearchParams({ fields: COMMENT_FIELDS, access_token: token });
    return await request<IgComment>(graph(`/${encodeURIComponent(commentId)}?${params.toString()}`), {}, 'comment');
  } catch (err) {
    logger.debug({ err, commentId }, 'instagram: no se pudo leer el comentario');
    return null;
  }
}

/** Responde EN EL HILO del comentario (público). Devuelve el id del nuevo comentario. */
export async function replyToComment(commentId: string, text: string, token: string): Promise<{ id?: string }> {
  if (isFake()) return { id: `fake_c_${randomToken(6)}` };
  const params = new URLSearchParams({ message: text, access_token: token });
  return request<{ id?: string }>(
    graph(`/${encodeURIComponent(commentId)}/replies?${params.toString()}`),
    { method: 'POST' },
    'comment/replies',
  );
}

/** Oculta / muestra un comentario. Los propios del dueño nunca se ocultan. */
export async function setCommentHidden(commentId: string, hide: boolean, token: string): Promise<void> {
  if (isFake()) return;
  const params = new URLSearchParams({ hide: hide ? 'true' : 'false', access_token: token });
  await request<{ success?: boolean }>(
    graph(`/${encodeURIComponent(commentId)}?${params.toString()}`),
    { method: 'POST' },
    'comment:hide',
  );
}

/** Borra un comentario. Meta solo deja borrar los AUTORADOS por la cuenta. */
export async function deleteComment(commentId: string, token: string): Promise<void> {
  if (isFake()) return;
  const params = new URLSearchParams({ access_token: token });
  await request<{ success?: boolean }>(
    graph(`/${encodeURIComponent(commentId)}?${params.toString()}`),
    { method: 'DELETE' },
    'comment:delete',
  );
}

/** Activa/desactiva los comentarios de un post propio. */
export async function setCommentsEnabled(mediaId: string, enabled: boolean, token: string): Promise<void> {
  if (isFake()) return;
  const params = new URLSearchParams({ comment_enabled: enabled ? 'true' : 'false', access_token: token });
  await request<{ success?: boolean }>(
    graph(`/${encodeURIComponent(mediaId)}?${params.toString()}`),
    { method: 'POST' },
    'media:comment_enabled',
  );
}

// ── messenger_profile: ice breakers y menú persistente ──────────────────────

export interface IceBreakerCta {
  question: string;
  payload: string;
}

/** Un bloque por locale (`default` si no se especifica). Máx. 4 preguntas c/u. */
export interface IceBreakerGroup {
  locale?: string;
  call_to_actions: IceBreakerCta[];
}

export interface MenuItem {
  type: 'postback' | 'web_url';
  title: string;
  payload?: string;
  url?: string;
}

export interface PersistentMenuGroup {
  locale?: string;
  call_to_actions: MenuItem[];
}

async function getMessengerProfile<T>(field: string, token: string): Promise<T[]> {
  const params = new URLSearchParams({ fields: field, access_token: token, platform: 'instagram' });
  const r = await request<{ data?: Record<string, T[]>[] }>(
    graph(`/me/messenger_profile?${params.toString()}`),
    {},
    `messenger_profile:${field}`,
  );
  return r?.data?.[0]?.[field] ?? [];
}

async function setMessengerProfile(body: Record<string, unknown>, igUserId: string, token: string, label: string): Promise<void> {
  await request<{ result?: string }>(
    graph(`/${encodeURIComponent(igUserId)}/messenger_profile?access_token=${encodeURIComponent(token)}`),
    jsonPost({ platform: 'instagram', ...body }),
    label,
  );
}

async function deleteMessengerProfile(field: string, igUserId: string, token: string): Promise<void> {
  await request<{ result?: string }>(
    graph(`/${encodeURIComponent(igUserId)}/messenger_profile?access_token=${encodeURIComponent(token)}`),
    { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: [field] }) },
    `messenger_profile:${field}:DELETE`,
  );
}

export async function getIceBreakers(token: string): Promise<IceBreakerGroup[]> {
  if (isFake()) return [{ call_to_actions: [{ question: '¿Cómo compro?', payload: 'HOW_TO_BUY' }] }];
  return getMessengerProfile<IceBreakerGroup>('ice_breakers', token);
}

/**
 * Ice breakers: las preguntas que Instagram ofrece ANTES del primer mensaje.
 * Máx. 4 por locale. Las respuestas llegan por `messaging_postbacks`.
 */
export async function setIceBreakers(igUserId: string, groups: IceBreakerGroup[], token: string): Promise<void> {
  for (const g of groups) {
    if (g.call_to_actions.length > IG_LIMITS.iceBreakers) {
      throw new AppError('UNPROCESSABLE', 'too_many_ice_breakers', { max: IG_LIMITS.iceBreakers, locale: g.locale });
    }
  }
  if (isFake()) return;
  await setMessengerProfile({ ice_breakers: groups }, igUserId, token, 'messenger_profile:ice_breakers:POST');
}

export async function deleteIceBreakers(igUserId: string, token: string): Promise<void> {
  if (isFake()) return;
  await deleteMessengerProfile('ice_breakers', igUserId, token);
}

export async function getPersistentMenu(token: string): Promise<PersistentMenuGroup[]> {
  if (isFake()) return [{ call_to_actions: [{ type: 'postback', title: 'Hablar con alguien', payload: 'HUMAN' }] }];
  return getMessengerProfile<PersistentMenuGroup>('persistent_menu', token);
}

/**
 * Menú persistente: máx. 5 ítems, sin anidación, sin `composer_input_disabled`
 * ni personalización por IGSID (limitaciones de Instagram, no de Messenger).
 * No se refresca en tiempo real en conversaciones ya abiertas.
 */
export async function setPersistentMenu(igUserId: string, groups: PersistentMenuGroup[], token: string): Promise<void> {
  for (const g of groups) {
    if (g.call_to_actions.length > IG_LIMITS.persistentMenuItems) {
      throw new AppError('UNPROCESSABLE', 'too_many_menu_items', { max: IG_LIMITS.persistentMenuItems, locale: g.locale });
    }
    for (const item of g.call_to_actions) {
      if (item.type === 'web_url' && !item.url) throw new AppError('BAD_REQUEST', 'menu_url_required', { title: item.title });
      if (item.type === 'postback' && !item.payload) {
        throw new AppError('BAD_REQUEST', 'menu_payload_required', { title: item.title });
      }
    }
  }
  if (isFake()) return;
  await setMessengerProfile({ persistent_menu: groups }, igUserId, token, 'messenger_profile:persistent_menu:POST');
}

export async function deletePersistentMenu(igUserId: string, token: string): Promise<void> {
  if (isFake()) return;
  await deleteMessengerProfile('persistent_menu', igUserId, token);
}

// ── Conversations API (reconciliación) ──────────────────────────────────────

export interface IgConversationMessage {
  id: string;
  created_time?: string;
  from?: { id?: string; username?: string };
  to?: { data?: { id?: string; username?: string }[] };
  message?: string;
}

export interface IgConversation {
  id: string;
  updated_time?: string;
  messages?: { data?: IgConversationMessage[] };
}

export interface IgConversationsPage {
  conversations: IgConversation[];
  after?: string;
}

/**
 * 2 llamadas por segundo por cuenta — es EL límite de diseño de la Conversations
 * API. Un throttle global simple (gap mínimo entre llamadas) alcanza: la
 * reconciliación es un job de fondo, no una ruta caliente.
 */
const CONVERSATIONS_MIN_GAP_MS = 550;
let lastConversationsCallAt = 0;

async function throttleConversations(): Promise<void> {
  const wait = lastConversationsCallAt + CONVERSATIONS_MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastConversationsCallAt = Date.now();
}

/**
 * Conversaciones recientes con sus últimos mensajes. La usamos para reconciliar
 * lo que el webhook se comió: la pérdida silenciosa de webhooks de Instagram
 * está confirmada (reportes de entregas parciales desde feb-2026).
 */
export async function listConversations(
  igUserId: string,
  token: string,
  opts: { after?: string; limit?: number } = {},
): Promise<IgConversationsPage> {
  if (isFake()) {
    return {
      conversations: [
        {
          id: 'fake_conv',
          updated_time: new Date().toISOString(),
          messages: {
            data: [
              {
                id: `fake_mid_${randomToken(8)}`,
                created_time: new Date().toISOString(),
                from: { id: 'fake_peer_id', username: 'fake_peer' },
                message: 'mensaje recuperado',
              },
            ],
          },
        },
      ],
    };
  }
  await throttleConversations();
  const params = new URLSearchParams({
    platform: 'instagram',
    fields: 'id,updated_time,messages.limit(20){id,created_time,from,to,message}',
    limit: String(Math.min(opts.limit ?? 20, 50)),
    access_token: token,
    ...(opts.after ? { after: opts.after } : {}),
  });
  const r = await request<{ data?: IgConversation[]; paging?: { cursors?: { after?: string }; next?: string } }>(
    graph(`/${encodeURIComponent(igUserId)}/conversations?${params.toString()}`),
    {},
    'conversations',
  );
  const after = r?.paging?.next ? r.paging.cursors?.after : undefined;
  return { conversations: r?.data ?? [], ...(after ? { after } : {}) };
}

// ── Media entrante ───────────────────────────────────────────────────────────

export interface FetchedMediaPayload {
  buffer: Buffer;
  contentType: string;
  filename?: string;
}

function filenameFromUrl(url: string): string | undefined {
  try {
    const base = new URL(url).pathname.split('/').filter(Boolean).pop();
    return base && base.length > 0 ? decodeURIComponent(base) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Baja el adjunto de un DM. Meta entrega URLs firmadas por CDN que **viven 7
 * días** (24 h para stories), así que el núcleo las marca `cache: true` y copia
 * los bytes al media store al recibirlas. Esta función es la que hace la bajada.
 */
export async function fetchMediaUrl(url: string): Promise<FetchedMediaPayload> {
  if (isFake()) {
    return { buffer: Buffer.from('fake-media'), contentType: 'application/octet-stream', filename: 'fake.bin' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      logger.warn({ status: res.status }, 'instagram: descarga de adjunto falló');
      throw new AppError('BAD_REQUEST', `instagram_media_fetch_failed_${res.status}`);
    }
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > MEDIA_MAX_BYTES) {
      throw new AppError('UNPROCESSABLE', 'instagram_media_too_large');
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.byteLength > MEDIA_MAX_BYTES) throw new AppError('UNPROCESSABLE', 'instagram_media_too_large');
    const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
    const filename = filenameFromUrl(url);
    return { buffer, contentType, ...(filename ? { filename } : {}) };
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.error({ err }, 'instagram: descarga de adjunto falló (red/timeout)');
    throw new AppError('INTERNAL', 'instagram_media_fetch_failed');
  } finally {
    clearTimeout(timer);
  }
}
