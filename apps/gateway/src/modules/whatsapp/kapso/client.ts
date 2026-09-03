/**
 * Cliente HTTP de Kapso (WhatsApp Cloud API oficial vía Tech Provider).
 *
 * Auth: header `X-API-Key` (KAPSO_API_KEY, la key del proyecto). La misma key
 * sirve para la Platform API (customers, setup links, webhooks por número) y
 * para el passthrough de Meta (envío de mensajes, media, templates).
 *
 * Bases:
 *   - Platform API:  {KAPSO_API_URL}/platform/v1/...
 *   - Meta:          {KAPSO_API_URL}/meta/whatsapp/v24.0/...
 *
 * Kapso es el dueño de la app de Meta: hace el demux de webhooks del lado de
 * ellos y nos entrega eventos por número. Nosotros solo ruteamos por
 * `phone_number_id` → Connection.externalId.
 *
 * Con FAKE_PROVIDERS=1 ninguna función sale a la red: devuelven datos plausibles
 * (`fake_…`) para poder correr el flujo completo local y en tests.
 */
import { loadEnv } from '../../../config/env';
import { AppError } from '../../../shared/errors';
import { httpJson } from '../../../shared/fetch';
import { randomToken } from '../../../shared/ids';
import { logger } from '../../../shared/logger';

function fake(): boolean {
  return loadEnv().FAKE_PROVIDERS;
}

function apiBase(): string {
  return loadEnv().KAPSO_API_URL.replace(/\/+$/, '');
}

function apiKey(): string {
  const k = loadEnv().KAPSO_API_KEY;
  if (!k) throw new AppError('INTERNAL', 'kapso_not_configured');
  return k;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

async function call<T>(path: string, body?: unknown, method: Method = 'POST'): Promise<T> {
  const res = await httpJson<T>(`${apiBase()}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey() },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    // El body ya lo loguea httpJson (sin secretos: nunca mandamos la key en el body).
    throw new AppError('BAD_REQUEST', `kapso_request_failed_${res.status}`);
  }
  return (res.json ?? ({} as T)) as T;
}

/** Kapso a veces envuelve la entidad en `data` y a veces la devuelve plana. */
function unwrap<T>(r: ({ data?: T } & T) | undefined): T {
  const any = (r ?? {}) as { data?: T };
  return (any.data ?? (r as T)) ?? ({} as T);
}

// ── Customers ────────────────────────────────────────────────────────────────

export interface KapsoCustomer {
  id: string;
  external_customer_id?: string;
  name?: string;
}

/** Crea un customer de Kapso. `externalCustomerId` = Tenant.id de Channels. */
export async function createCustomer(name: string, externalCustomerId: string): Promise<KapsoCustomer> {
  if (fake()) return { id: `fake_cus_${randomToken(8)}`, external_customer_id: externalCustomerId, name };
  const r = await call<{ data?: KapsoCustomer } & KapsoCustomer>('/platform/v1/customers', {
    customer: { name, external_customer_id: externalCustomerId },
  });
  return unwrap<KapsoCustomer>(r);
}

/** Busca un customer por su `external_customer_id` (único en Kapso). */
export async function findCustomerByExternal(externalCustomerId: string): Promise<KapsoCustomer | null> {
  if (fake()) return null;
  const r = await call<{ data?: KapsoCustomer[]; customers?: KapsoCustomer[] }>(
    `/platform/v1/customers?external_customer_id=${encodeURIComponent(externalCustomerId)}`,
    undefined,
    'GET',
  );
  const list = r.data ?? r.customers ?? [];
  return list.find((c) => c.external_customer_id === externalCustomerId) ?? list[0] ?? null;
}

/**
 * Customer idempotente: reusa el que ya exista para ese tenant.
 *
 * `external_customer_id` es único del lado de Kapso: un segundo intento de
 * conectar (p. ej. si el primer setup link se abandonó) respondía 422 "External
 * customer has already been taken" y dejaba al cliente trabado. Buscamos primero
 * y, si la creación pierde una carrera, volvemos a buscar en vez de propagar.
 */
export async function ensureCustomer(name: string, externalCustomerId: string): Promise<KapsoCustomer> {
  const existing = await findCustomerByExternal(externalCustomerId);
  if (existing) return existing;
  try {
    return await createCustomer(name, externalCustomerId);
  } catch (err) {
    const again = await findCustomerByExternal(externalCustomerId);
    if (again) return again;
    throw err;
  }
}

// ── Setup links (Embedded Signup de Meta hospedado por Kapso) ────────────────

export interface KapsoSetupLink {
  id: string;
  url: string;
  expires_at?: string;
}

export interface CreateSetupLinkParams {
  customerId: string;
  /** 'dedicated' (Cloud API puro) | 'coexistence' (mantiene la app). Ambos = elige el cliente. */
  allowedConnectionTypes?: ('dedicated' | 'coexistence')[];
  successRedirectUrl?: string;
  failureRedirectUrl?: string;
  language?: string;
  /**
   * 'customer_managed' = el cliente pone su tarjeta en Meta y Meta le cobra a él
   * los templates (pass-through del costo). 'partner_managed' = créditos del proyecto.
   */
  metaBillingMode?: 'customer_managed' | 'partner_managed';
}

export async function createSetupLink(p: CreateSetupLinkParams): Promise<KapsoSetupLink> {
  if (fake()) {
    const base = p.successRedirectUrl ?? `${loadEnv().PUBLIC_URL}/connect/whatsapp`;
    return {
      id: `fake_setup_${randomToken(8)}`,
      url: `${base}${base.includes('?') ? '&' : '?'}fake=1`,
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
  }
  // Ojo: la Platform API exige el wrapper `setup_link` (Rails con
  // `params.require(:setup_link)`). Sin él responde 400 "param is missing or the
  // value is empty or invalid: setup_link" — y con un objeto vacío, también.
  const r = await call<{ data?: KapsoSetupLink } & KapsoSetupLink>(
    `/platform/v1/customers/${encodeURIComponent(p.customerId)}/setup_links`,
    {
      setup_link: {
        ...(p.allowedConnectionTypes?.length ? { allowed_connection_types: p.allowedConnectionTypes } : {}),
        ...(p.successRedirectUrl ? { success_redirect_url: p.successRedirectUrl } : {}),
        ...(p.failureRedirectUrl ? { failure_redirect_url: p.failureRedirectUrl } : {}),
        ...(p.language ? { language: p.language } : {}),
        ...(p.metaBillingMode ? { meta_billing_mode: p.metaBillingMode } : {}),
      },
    },
  );
  return unwrap<KapsoSetupLink>(r);
}

// ── Números de WhatsApp ──────────────────────────────────────────────────────

export interface KapsoNumber {
  phone_number_id: string;
  display_phone_number?: string;
  business_account_id?: string;
  messaging_enabled?: boolean;
  name?: string;
}

/** Números conectados de un customer (para resolver el número tras el signup). */
export async function listCustomerNumbers(customerId: string): Promise<KapsoNumber[]> {
  if (fake()) {
    return [
      {
        phone_number_id: `fake_pnid_${customerId}`,
        display_phone_number: '+56 9 0000 0000',
        business_account_id: 'fake_waba',
        messaging_enabled: true,
      },
    ];
  }
  const r = await call<{ data?: KapsoNumber[]; whatsapp_numbers?: KapsoNumber[] }>(
    `/platform/v1/whatsapp/phone_numbers?customer_id=${encodeURIComponent(customerId)}`,
    undefined,
    'GET',
  );
  return r.data ?? r.whatsapp_numbers ?? [];
}

/**
 * Teardown de un número en Kapso: deja de recibir/enviar y lo da de baja en Kapso.
 * `phoneNumberId` es el de Meta (nuestro `Connection.externalId`).
 */
export async function deletePhoneNumber(phoneNumberId: string): Promise<void> {
  if (fake()) return;
  await call(`/platform/v1/phone-numbers/${encodeURIComponent(phoneNumberId)}`, undefined, 'DELETE');
}

// ── Webhooks por número ──────────────────────────────────────────────────────

export interface RegisterWebhookParams {
  phoneNumberId: string;
  url: string;
  secretKey: string;
  events?: string[];
}

/**
 * Registra el webhook `kapso` (payload estructurado) para un número.
 * `whatsapp.message.sent` es imprescindible en coexistencia: por ahí llegan los
 * mensajes que el equipo escribe desde WhatsApp Web o la app del teléfono.
 */
export async function registerNumberWebhook(p: RegisterWebhookParams): Promise<void> {
  if (fake()) return;
  await call(`/platform/v1/whatsapp/phone_numbers/${encodeURIComponent(p.phoneNumberId)}/webhooks`, {
    whatsapp_webhook: {
      kind: 'kapso',
      url: p.url,
      events: p.events ?? ['whatsapp.message.received', 'whatsapp.message.sent'],
      secret_key: p.secretKey,
      active: true,
    },
  });
}

// ── Envío (passthrough Meta v24) ─────────────────────────────────────────────

/** Respuesta de POST .../messages (shape de Meta): `{ messages: [{ id }] }`. */
export interface KapsoSendResult {
  messages?: { id?: string }[];
}

function fakeSend(): KapsoSendResult {
  return { messages: [{ id: `fake_wamid_${randomToken(16)}` }] };
}

export async function sendText(phoneNumberId: string, toPhone: string, text: string): Promise<KapsoSendResult> {
  if (fake()) return fakeSend();
  return call<KapsoSendResult>(`/meta/whatsapp/v24.0/${encodeURIComponent(phoneNumberId)}/messages`, {
    messaging_product: 'whatsapp',
    to: toPhone,
    type: 'text',
    text: { body: text },
  });
}

export type WaMediaType = 'image' | 'video' | 'audio' | 'document';

/**
 * Adjunto por `link` público que Meta descarga al momento del envío.
 * `caption` no aplica a audio; `filename` solo a document.
 */
export async function sendMedia(
  phoneNumberId: string,
  toPhone: string,
  media: { link: string; type: WaMediaType; filename?: string; caption?: string },
): Promise<KapsoSendResult> {
  if (fake()) return fakeSend();
  const payload: Record<string, unknown> = { link: media.link };
  if (media.caption && media.type !== 'audio') payload.caption = media.caption;
  if (media.type === 'document' && media.filename) payload.filename = media.filename;
  return call<KapsoSendResult>(`/meta/whatsapp/v24.0/${encodeURIComponent(phoneNumberId)}/messages`, {
    messaging_product: 'whatsapp',
    to: toPhone,
    type: media.type,
    [media.type]: payload,
  });
}

export interface TemplateComponent {
  type: string;
  parameters?: unknown[];
}

/** Template aprobado: única forma de iniciar/reabrir fuera de la ventana de 24h. */
export async function sendTemplate(
  phoneNumberId: string,
  toPhone: string,
  templateName: string,
  languageCode: string,
  components?: TemplateComponent[],
): Promise<KapsoSendResult> {
  if (fake()) return fakeSend();
  return call<KapsoSendResult>(`/meta/whatsapp/v24.0/${encodeURIComponent(phoneNumberId)}/messages`, {
    messaging_product: 'whatsapp',
    to: toPhone,
    type: 'template',
    template: {
      name: templateName,
      language: { code: languageCode },
      ...(components && components.length ? { components } : {}),
    },
  });
}

// ── Media entrante ───────────────────────────────────────────────────────────

const MEDIA_MAX_BYTES = 25 * 1024 * 1024; // tope de Meta para la mayoría de tipos
const MEDIA_FETCH_TIMEOUT_MS = 20_000;

interface KapsoMediaMeta {
  url?: string;
  mime_type?: string;
  file_size?: number;
}

/**
 * Descarga un adjunto entrante. Dos pasos (shape de Meta v24):
 * `GET /meta/whatsapp/v24.0/{mediaId}` → `{ url, mime_type }`, luego GET a esa URL
 * con la API key. Best-effort: null si algo falla (nunca rompe el intake).
 * `link` saltea el paso 1 cuando el webhook ya trajo la URL.
 */
export async function downloadMedia(
  mediaId: string | undefined,
  link?: string,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  if (fake()) return { buffer: Buffer.from(`fake-media:${mediaId ?? link ?? 'none'}`), contentType: 'application/octet-stream' };
  try {
    let url = link;
    let contentType = 'application/octet-stream';

    if (!url) {
      if (!mediaId) return null;
      const meta = await call<{ data?: KapsoMediaMeta } & KapsoMediaMeta>(
        `/meta/whatsapp/v24.0/${encodeURIComponent(mediaId)}`,
        undefined,
        'GET',
      );
      const m = unwrap<KapsoMediaMeta>(meta);
      url = m.url;
      if (m.mime_type) contentType = m.mime_type;
      if (m.file_size && m.file_size > MEDIA_MAX_BYTES) {
        logger.warn({ mediaId, fileSize: m.file_size }, 'kapso: media demasiado grande, se omite');
        return null;
      }
    }
    if (!url) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), MEDIA_FETCH_TIMEOUT_MS);
    try {
      // La URL de Meta suele exigir auth; a través de Kapso vale la API key. Si es
      // un CDN público, el header extra no molesta.
      const res = await fetch(url, { headers: { 'X-API-Key': apiKey() }, signal: controller.signal });
      if (!res.ok) {
        logger.warn({ mediaId, status: res.status }, 'kapso: descarga de media falló');
        return null;
      }
      const ct = res.headers.get('content-type');
      if (ct && ct !== 'application/octet-stream') contentType = ct;
      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength > MEDIA_MAX_BYTES) {
        logger.warn({ mediaId, bytes: arrayBuf.byteLength }, 'kapso: media excede el tope, se omite');
        return null;
      }
      return { buffer: Buffer.from(arrayBuf), contentType };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    logger.warn({ err, mediaId }, 'kapso: downloadMedia error');
    return null;
  }
}

// ── Historial (backfill) ─────────────────────────────────────────────────────

export interface KapsoMessagesPage {
  /** Cada item tiene el shape de un mensaje de Kapso (id, type, text, kapso{…}). */
  data?: unknown[];
  paging?: { next?: string | null; cursors?: { after?: string | null } };
}

/**
 * Mensajes históricos de un número (Platform API). Kapso NO reenvía webhooks
 * (solo reintenta ~2.5 min); esto recupera los inbound perdidos mientras el
 * server estuvo caído, re-inyectándolos por el intake (idempotente).
 */
export async function listMessages(params: {
  phoneNumberId: string;
  direction?: 'inbound' | 'outbound';
  after?: string;
  limit?: number;
}): Promise<KapsoMessagesPage> {
  if (fake()) return { data: [] };
  const q = new URLSearchParams({
    phone_number_id: params.phoneNumberId,
    limit: String(Math.min(Math.max(1, params.limit ?? 100), 100)),
    ...(params.direction ? { direction: params.direction } : {}),
    ...(params.after ? { after: params.after } : {}),
  });
  return call<KapsoMessagesPage>(`/platform/v1/whatsapp/messages?${q.toString()}`, undefined, 'GET');
}

// ── Templates (por WABA) ─────────────────────────────────────────────────────

export interface KapsoTemplate {
  id?: string;
  name?: string;
  language?: string;
  category?: string;
  /** PENDING | APPROVED | REJECTED | DISABLED */
  status?: string;
  components?: unknown[];
}

/** Payload de creación de template (shape de Meta). */
export interface CreateTemplatePayload {
  name: string;
  category: 'UTILITY' | 'MARKETING' | 'AUTHENTICATION';
  language: string;
  parameter_format?: 'POSITIONAL' | 'NAMED';
  components: unknown[];
}

export async function createTemplate(
  businessAccountId: string,
  payload: CreateTemplatePayload,
): Promise<KapsoTemplate> {
  if (fake()) {
    return {
      id: `fake_tpl_${randomToken(8)}`,
      name: payload.name,
      language: payload.language,
      category: payload.category,
      status: 'PENDING',
      components: payload.components,
    };
  }
  const r = await call<{ data?: KapsoTemplate } & KapsoTemplate>(
    `/meta/whatsapp/v24.0/${encodeURIComponent(businessAccountId)}/message_templates`,
    payload,
  );
  return unwrap<KapsoTemplate>(r);
}

export async function listTemplates(businessAccountId: string): Promise<KapsoTemplate[]> {
  if (fake()) {
    return [
      { id: `fake_tpl_${randomToken(6)}`, name: 'ticket_creado', language: 'es', category: 'UTILITY', status: 'APPROVED' },
      { id: `fake_tpl_${randomToken(6)}`, name: 'nueva_respuesta', language: 'es', category: 'UTILITY', status: 'PENDING' },
    ];
  }
  const r = await call<{ data?: KapsoTemplate[] }>(
    `/meta/whatsapp/v24.0/${encodeURIComponent(businessAccountId)}/message_templates`,
    undefined,
    'GET',
  );
  return r.data ?? [];
}
