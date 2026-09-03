/**
 * Cliente HTTP de Evolution API v2 (WhatsApp self-hosted, Baileys).
 *
 * Auth: header `apikey`. El token GLOBAL (EVOLUTION_API_KEY) gestiona instancias;
 * el token de CADA instancia (el `hash` que devuelve /instance/create) envía
 * mensajes y se guarda cifrado en `Connection.credentials.instanceToken`.
 *
 * NOTA: el shape exacto de algunos endpoints (webhook/set) varía entre versiones
 * de Evolution; por eso setWebhook se invoca best-effort y su fallo no rompe la
 * creación de la conexión (ver service.ts).
 *
 * Con FAKE_PROVIDERS=1 nada sale a la red: se devuelven datos plausibles.
 */
import { loadEnv } from '../../../config/env';
import { AppError } from '../../../shared/errors';
import { httpJson } from '../../../shared/fetch';
import { randomToken } from '../../../shared/ids';
import { logger } from '../../../shared/logger';

const WEBHOOK_EVENTS = ['MESSAGES_UPSERT', 'CONNECTION_UPDATE', 'QRCODE_UPDATED'];

/** QR de mentira para el modo fake (PNG 1x1 transparente). */
const FAKE_QR_BASE64 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function fake(): boolean {
  return loadEnv().FAKE_PROVIDERS;
}

function baseUrl(): string {
  const url = loadEnv().EVOLUTION_API_URL;
  if (!url) throw new AppError('INTERNAL', 'evolution_not_configured');
  return url.replace(/\/+$/, '');
}

function globalKey(): string {
  const k = loadEnv().EVOLUTION_API_KEY;
  if (!k) throw new AppError('INTERNAL', 'evolution_api_key_missing');
  return k;
}

async function call<T>(
  path: string,
  apikey: string,
  body?: unknown,
  method: 'GET' | 'POST' | 'DELETE' = 'POST',
): Promise<T> {
  const res = await httpJson<T>(`${baseUrl()}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', apikey },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) throw new AppError('BAD_REQUEST', `evolution_request_failed_${res.status}`);
  return (res.json ?? ({} as T)) as T;
}

// ── Tipos del provider (solo lo que usamos) ─────────────────────────────────

export interface EvolutionCreateInstanceResult {
  instance?: { instanceName?: string; status?: string };
  /** Token de la instancia: algunas versiones devuelven string, otras { apikey }. */
  hash?: string | { apikey?: string };
  qrcode?: { base64?: string; code?: string };
}

/** Respuesta de /message/send*: `{ key: { id, remoteJid, fromMe }, status }`. */
export interface EvolutionSendResult {
  key?: { id?: string; remoteJid?: string; fromMe?: boolean };
}

/** El `hash` de create-instance puede venir como string o como { apikey }. */
export function instanceTokenOf(hash: unknown): string | null {
  if (typeof hash === 'string') return hash || null;
  if (hash && typeof hash === 'object' && 'apikey' in hash) {
    const v = (hash as { apikey?: unknown }).apikey;
    if (typeof v === 'string') return v;
  }
  return null;
}

function webhookPayload(webhookUrl: string, webhookToken?: string) {
  return {
    enabled: true,
    url: webhookUrl,
    byEvents: false,
    base64: true,
    ...(webhookToken ? { headers: { 'x-webhook-token': webhookToken } } : {}),
    events: WEBHOOK_EVENTS,
  };
}

// ── Instancias ───────────────────────────────────────────────────────────────

export interface CreateInstanceParams {
  instanceName: string;
  phoneNumber?: string;
  webhookUrl: string;
  webhookToken?: string;
}

export async function createInstance(p: CreateInstanceParams): Promise<EvolutionCreateInstanceResult> {
  if (fake()) {
    return {
      instance: { instanceName: p.instanceName, status: 'created' },
      hash: `fake_inst_${randomToken(16)}`,
      qrcode: { base64: FAKE_QR_BASE64, code: `fake-qr-${p.instanceName}` },
    };
  }
  return call<EvolutionCreateInstanceResult>('/instance/create', globalKey(), {
    instanceName: p.instanceName,
    integration: 'WHATSAPP-BAILEYS',
    qrcode: true,
    ...(p.phoneNumber ? { number: p.phoneNumber } : {}),
    webhook: webhookPayload(p.webhookUrl, p.webhookToken),
  });
}

/** (Re)configura el webhook de una instancia existente. */
export async function setWebhook(instanceName: string, webhookUrl: string, webhookToken?: string): Promise<void> {
  if (fake()) return;
  await call(`/webhook/set/${encodeURIComponent(instanceName)}`, globalKey(), {
    webhook: webhookPayload(webhookUrl, webhookToken),
  });
}

export async function fetchQrCode(instanceName: string): Promise<{ base64?: string; code?: string }> {
  if (fake()) return { base64: FAKE_QR_BASE64, code: `fake-qr-${instanceName}` };
  return call(`/instance/connect/${encodeURIComponent(instanceName)}`, globalKey(), undefined, 'GET');
}

/** Cierra la sesión y borra la instancia. Best-effort: cada paso atrapa su error. */
export async function deleteInstance(instanceName: string): Promise<void> {
  if (fake()) return;
  try {
    await call(`/instance/logout/${encodeURIComponent(instanceName)}`, globalKey(), undefined, 'DELETE');
  } catch (err) {
    logger.warn({ err, instanceName }, 'evolution: logout falló');
  }
  try {
    await call(`/instance/delete/${encodeURIComponent(instanceName)}`, globalKey(), undefined, 'DELETE');
  } catch (err) {
    logger.warn({ err, instanceName }, 'evolution: delete falló');
  }
}

// ── Envío ────────────────────────────────────────────────────────────────────

export async function sendText(
  instanceName: string,
  instanceToken: string,
  number: string,
  text: string,
): Promise<EvolutionSendResult> {
  if (fake()) return { key: { id: `fake_evo_${randomToken(12)}`, remoteJid: number, fromMe: true } };
  return call<EvolutionSendResult>(`/message/sendText/${encodeURIComponent(instanceName)}`, instanceToken, {
    number,
    text,
  });
}

/** Adjunto por URL pública (Evolution la descarga al enviar). */
export async function sendMedia(
  instanceName: string,
  instanceToken: string,
  number: string,
  media: { url: string; mediatype: 'image' | 'video' | 'document'; fileName?: string; caption?: string },
): Promise<EvolutionSendResult> {
  if (fake()) return { key: { id: `fake_evo_${randomToken(12)}`, remoteJid: number, fromMe: true } };
  return call<EvolutionSendResult>(`/message/sendMedia/${encodeURIComponent(instanceName)}`, instanceToken, {
    number,
    mediatype: media.mediatype,
    media: media.url,
    ...(media.fileName ? { fileName: media.fileName } : {}),
    ...(media.caption ? { caption: media.caption } : {}),
  });
}
