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
 *   - api.instagram.com   → OAuth (authorize + canje del código)
 *   - graph.instagram.com → todo lo demás (token largo, cuenta, envío, perfil)
 *
 * Nunca se loguean tokens: `redactUrl`/`redactBody` los tapan antes de pino.
 * Con FAKE_PROVIDERS=1 ninguna función sale a la red: devuelven fakes plausibles.
 */
import { loadEnv } from '../../config/env';
import { AppError } from '../../shared/errors';
import { randomToken } from '../../shared/ids';
import { logger } from '../../shared/logger';

const OAUTH_HOST = 'https://api.instagram.com';
const GRAPH_HOST = 'https://graph.instagram.com';
const DEFAULT_TIMEOUT_MS = 20_000;

/** Tope de descarga de adjuntos (los DMs de IG no superan esto en la práctica). */
export const MEDIA_MAX_BYTES = 25 * 1024 * 1024;

/** Permisos mínimos para leer y responder DMs. Pedir de más hace fallar el App Review. */
export const INSTAGRAM_SCOPES = ['instagram_business_basic', 'instagram_business_manage_messages'] as const;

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

// ── HTTP con redacción de tokens ─────────────────────────────────────────────

function redactUrl(url: string): string {
  return url.replace(/(access_token=)[^&]*/g, '$1***').replace(/(client_secret=)[^&]*/g, '$1***');
}

function redactBody(s: string): string {
  return s.replace(/"access_token"\s*:\s*"[^"]*"/g, '"access_token":"***"');
}

interface GraphErrorBody {
  error?: { message?: string; type?: string; code?: number; error_subcode?: number; fbtrace_id?: string };
  error_type?: string;
  error_message?: string;
}

/**
 * Token revocado/vencido: Meta lo señala con 401/403 o con `error.code === 190`
 * / `OAuthException`. Lo distinguimos porque el provider reacciona marcando la
 * conexión EXPIRED (y no reintentando eternamente).
 */
export function isTokenError(status: number, json: unknown): boolean {
  if (status === 401 || status === 403) return true;
  const body = json as GraphErrorBody | undefined;
  const e = body?.error;
  if (e && (e.code === 190 || e.type === 'OAuthException')) return true;
  return body?.error_type === 'OAuthException';
}

async function request<T>(url: string, init: RequestInit & { timeoutMs?: number }, label: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let status = 0;
  let raw = '';
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    status = res.status;
    raw = await res.text();
  } catch (err) {
    logger.error({ err, label }, 'instagram: request falló (red/timeout)');
    throw new AppError('INTERNAL', 'instagram_request_failed');
  } finally {
    clearTimeout(timer);
  }

  let json: unknown;
  try {
    json = raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    json = undefined;
  }

  if (status < 200 || status >= 300) {
    const detail = redactBody(raw.slice(0, 500));
    logger.error({ label, status, url: redactUrl(url), body: detail }, 'instagram: request failed');
    if (isTokenError(status, json)) throw new AppError('UNAUTHORIZED', 'instagram_token_invalid', { status });
    throw new AppError('BAD_REQUEST', `instagram_request_failed_${status}`, { detail });
  }
  return json as T;
}

// ── OAuth ────────────────────────────────────────────────────────────────────

/** URL a la que mandamos al cliente para que autorice su cuenta. */
export function authorizeUrl(state: string): string {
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
  });
  return `${OAUTH_HOST}/oauth/authorize?${params.toString()}`;
}

export interface ShortLivedToken {
  access_token: string;
  /** OJO: este es el Instagram Business ID (el mismo que manda el webhook). */
  user_id: string | number;
  permissions?: string[];
}

/** Paso 1: canjea el `code` del redirect por un token corto (1 hora). */
export async function exchangeCode(code: string): Promise<ShortLivedToken> {
  if (isFake()) return { access_token: 'fake_short', user_id: '0' };
  const body = new URLSearchParams({
    client_id: appId(),
    client_secret: appSecret(),
    grant_type: 'authorization_code',
    redirect_uri: redirectUri(),
    code,
  });
  return request<ShortLivedToken>(
    `${OAUTH_HOST}/oauth/access_token`,
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body },
    'oauth/access_token',
  );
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
 * autorizar. Por eso el cron corre con 10 días de margen (ver `refresh.ts`).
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
  const data = await request<InstagramAccount & { user_id?: string | number }>(
    `${GRAPH_HOST}/me?${params.toString()}`,
    {},
    'me',
  );
  return { ...data, id: String(data.user_id ?? data.id) };
}

/**
 * Suscribe la app a los webhooks de ESTA cuenta.
 *
 * Sin esto Meta no manda nada aunque el webhook esté configurado a nivel de app:
 * la config del panel declara qué campos querés, pero cada cuenta tiene que
 * suscribirse explícitamente. Es el paso que más se olvida.
 *
 * `subscribed_fields=messages` y NADA MÁS: esta API no acepta `message_echoes`
 * (es un campo del Messenger Platform). Meta responde 400 y, como la llamada es
 * atómica, la cuenta queda SIN suscribir a nada → no llegan los DMs. Acá los
 * echoes vienen dentro del propio campo `messages` con `is_echo: true`.
 */
export async function subscribeAccount(token: string): Promise<void> {
  if (isFake()) return;
  const params = new URLSearchParams({ subscribed_fields: 'messages', access_token: token });
  const r = await request<{ success?: boolean }>(
    `${GRAPH_HOST}/me/subscribed_apps?${params.toString()}`,
    { method: 'POST' },
    'me/subscribed_apps:POST',
  );
  logger.info({ success: r?.success }, 'instagram: cuenta suscrita al webhook (messages)');
}

/** Desuscribe la cuenta del webhook (al desconectar/eliminar). Best-effort. */
export async function unsubscribeAccount(token: string): Promise<void> {
  if (isFake()) return;
  const params = new URLSearchParams({ access_token: token });
  await request<{ success?: boolean }>(
    `${GRAPH_HOST}/me/subscribed_apps?${params.toString()}`,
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
  if (isFake()) return [{ subscribed_fields: ['messages'] }];
  const params = new URLSearchParams({ access_token: token });
  const r = await request<{ data?: SubscribedApp[] }>(
    `${GRAPH_HOST}/me/subscribed_apps?${params.toString()}`,
    {},
    'me/subscribed_apps:GET',
  );
  return r?.data ?? [];
}

export interface InstagramUserProfile {
  name?: string;
  username?: string;
  profile_pic?: string;
}

/** Perfil público de quien nos escribe (para ponerle nombre al contacto). */
export async function getUserProfile(igsid: string, token: string): Promise<InstagramUserProfile | null> {
  if (isFake()) return { name: 'Fake Peer', username: 'fake_peer' };
  try {
    const params = new URLSearchParams({ fields: 'name,username,profile_pic', access_token: token });
    return await request<InstagramUserProfile>(
      `${GRAPH_HOST}/${encodeURIComponent(igsid)}?${params.toString()}`,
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

async function postMessages(igUserId: string, body: Record<string, unknown>): Promise<InstagramSendResult> {
  if (isFake()) return { message_id: `fake_mid_${randomToken(10)}` };
  return request<InstagramSendResult>(
    `${GRAPH_HOST}/${encodeURIComponent(igUserId)}/messages`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    'messages',
  );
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
  opts: { humanAgent?: boolean } = {},
): Promise<InstagramSendResult> {
  return postMessages(igUserId, {
    recipient: { id: recipientIgsid },
    message: { text },
    ...(opts.humanAgent ? { tag: 'HUMAN_AGENT' } : {}),
    access_token: token,
  });
}

/** Manda un adjunto por URL pública (Meta lo descarga; no subimos bytes). */
export async function sendAttachment(
  igUserId: string,
  recipientIgsid: string,
  attachment: { type: InstagramAttachmentType; url: string },
  token: string,
  opts: { humanAgent?: boolean } = {},
): Promise<InstagramSendResult> {
  return postMessages(igUserId, {
    recipient: { id: recipientIgsid },
    message: { attachment: { type: attachment.type, payload: { url: attachment.url } } },
    ...(opts.humanAgent ? { tag: 'HUMAN_AGENT' } : {}),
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
  await request<InstagramSendResult>(
    `${GRAPH_HOST}/${encodeURIComponent(igUserId)}/messages`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id: recipientIgsid }, sender_action: action, access_token: token }),
    },
    'messages:sender_action',
  );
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
 * Baja el adjunto de un DM. Meta entrega URLs firmadas y efímeras en el propio
 * webhook (`attachments[].payload.url`), así que NO copiamos nada: guardamos la
 * URL en el MediaRef y bajamos on-demand desde `GET /v1/media/:id`.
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
