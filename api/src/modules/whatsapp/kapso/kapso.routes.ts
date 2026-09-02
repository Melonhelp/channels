/**
 * Webhook de Kapso — POST /webhooks/kapso.
 *
 * Seguridad: HMAC-SHA256 hex del body CRUDO contra KAPSO_WEBHOOK_SECRET, header
 * `X-Webhook-Signature`, comparación timing-safe. Fail-closed: sin secreto
 * configurado se rechaza todo (la URL es pública → sería inyección de mensajes).
 *
 * Eventos (`X-Webhook-Event`):
 *   - `whatsapp.message.received` → inbound normal (ingestInbound).
 *   - `whatsapp.message.sent`     → en coexistencia, lo que el equipo escribe
 *     desde WhatsApp Web o la app llega acá. Se encola como echo (con delay)
 *     para que el echo-check descarte los ecos de nuestros propios envíos.
 *
 * Soporta el sobre batcheado: `{ batch: true, data: [...] }`.
 * Ruteo: `phone_number_id` = `Connection.externalId` (provider KAPSO).
 */
import { Router, type Request, type Response } from 'express';

import { loadEnv } from '../../../config/env';
import { findByExternalId } from '../../../core/connections.service';
import { enqueueEcho, ingestInbound } from '../../../core/inbound.service';
import type { InboundMediaInput, MediaKind } from '../../../core/types';
import { hmacHex, safeEqual } from '../../../shared/crypto';
import { rawBodyOf } from '../../../shared/http';
import { logger } from '../../../shared/logger';

// ── Shapes del payload (solo lo que usamos) ─────────────────────────────────

/** Objeto de media (shape de Meta: image/document/audio/video/sticker). */
export interface KapsoMedia {
  id?: string;
  mime_type?: string;
  caption?: string;
  filename?: string;
  /** Algunos proveedores adjuntan la URL directa. */
  link?: string;
  url?: string;
}

export interface KapsoMessage {
  id?: string;
  type?: string;
  /** Unix timestamp en SEGUNDOS (string) de llegada del mensaje. */
  timestamp?: string;
  text?: { body?: string };
  image?: KapsoMedia;
  document?: KapsoMedia;
  audio?: KapsoMedia;
  video?: KapsoMedia;
  sticker?: KapsoMedia;
  /** Destinatario en los salientes (en los entrantes viene el peer en `conversation`). */
  to?: string;
  from?: string;
  kapso?: {
    direction?: string; // 'inbound' | 'outbound'
    origin?: string; // 'cloud_api' | 'smb_message_echo' | 'history_sync'
    phone_number?: string;
    phone_number_id?: string;
    contact_name?: string;
  };
}

export interface KapsoMessageEvent {
  message?: KapsoMessage;
  conversation?: { phone_number?: string; phone_number_id?: string; contact_name?: string };
  contact?: { name?: string; profile?: { name?: string } };
  phone_number_id?: string;
}

/** Inbound de Kapso ya normalizado (lo que el router convierte en InboundInput). */
export interface ParsedKapsoInbound {
  phoneNumberId: string;
  peerId: string;
  peerName?: string;
  providerMessageId: string;
  text: string;
  media?: InboundMediaInput[];
  timestamp?: Date;
}

/** Saliente escrito fuera de Melonhelp (coexistencia). */
export interface ParsedKapsoEcho {
  phoneNumberId: string;
  peerId: string;
  providerMessageId: string;
  text: string;
  timestamp?: Date;
}

const MEDIA_KINDS = ['image', 'document', 'audio', 'video', 'sticker'] as const;

/** Extensión por defecto según mime, para nombrar el adjunto sin filename. */
function extFromMime(mime: string | undefined): string {
  const map: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'application/pdf': 'pdf',
    'audio/ogg': 'ogg',
    'audio/mpeg': 'mp3',
    'video/mp4': 'mp4',
  };
  return (mime && map[mime]) || 'bin';
}

export function digitsOnly(phone: string | undefined): string {
  return (phone ?? '').replace(/\D/g, '');
}

/** Adjuntos del mensaje → InboundMediaInput (aún sin descargar). */
function mediaOf(m: KapsoMessage): InboundMediaInput[] {
  const out: InboundMediaInput[] = [];
  for (const kind of MEDIA_KINDS) {
    const md = m[kind];
    if (!md) continue;
    const link = md.link ?? md.url;
    out.push({
      kind: kind as MediaKind,
      ...(md.mime_type ? { mime: md.mime_type } : {}),
      filename: md.filename ?? `${kind}-${(md.id ?? 'file').slice(-8)}.${extFromMime(md.mime_type)}`,
      ref: { provider: 'KAPSO', ...(md.id ? { id: md.id } : {}), ...(link ? { url: link } : {}) },
    });
  }
  return out;
}

/** Extrae los eventos del body, sea single o batch (`{ batch: true, data: [...] }`). */
export function eventsFrom(body: unknown): KapsoMessageEvent[] {
  const b = (body ?? {}) as { batch?: boolean; data?: KapsoMessageEvent[] } & KapsoMessageEvent;
  if (b.batch && Array.isArray(b.data)) return b.data;
  return [b as KapsoMessageEvent];
}

function peerNameOf(ev: KapsoMessageEvent): string | undefined {
  const n =
    ev.contact?.profile?.name ?? ev.contact?.name ?? ev.conversation?.contact_name ?? ev.message?.kapso?.contact_name;
  const t = n?.trim();
  return t ? t : undefined;
}

function timestampOf(m: KapsoMessage): Date | undefined {
  const sec = Number(m.timestamp);
  return Number.isFinite(sec) && sec > 0 ? new Date(sec * 1000) : undefined;
}

/**
 * Mensaje entrante (webhook o historial) → ParsedKapsoInbound.
 *
 * Acepta adjuntos: si no hay ni media ni texto y el tipo es desconocido
 * (location, contacts…) lo logueamos y lo ignoramos, sin romper el flujo.
 */
export function toInbound(ev: KapsoMessageEvent): ParsedKapsoInbound | null {
  const m = ev.message;
  if (!m?.kapso) return null;
  if (m.kapso.direction !== 'inbound') return null; // salientes / ecos de la app

  const media = mediaOf(m);
  // Caption del media (viene dentro del objeto image/document/…) o el texto plano.
  const caption =
    m.text?.body?.trim() ??
    (m.image?.caption ?? m.document?.caption ?? m.video?.caption ?? m.audio?.caption)?.trim();

  if (media.length === 0 && !caption) {
    if (m.type && m.type !== 'text') {
      logger.info({ type: m.type, messageId: m.id }, 'kapso: tipo entrante no soportado (sin media ni texto)');
    }
    return null;
  }

  const providerMessageId = m.id;
  const phoneNumberId = ev.phone_number_id ?? m.kapso.phone_number_id ?? ev.conversation?.phone_number_id;
  const contact = ev.conversation?.phone_number ?? m.kapso.phone_number ?? m.from;
  const peerId = digitsOnly(contact);
  if (!providerMessageId || !phoneNumberId || !peerId) return null;

  const peerName = peerNameOf(ev);
  const timestamp = timestampOf(m);
  return {
    phoneNumberId,
    peerId,
    ...(peerName ? { peerName } : {}),
    providerMessageId,
    text: caption ?? '',
    ...(media.length ? { media } : {}),
    ...(timestamp ? { timestamp } : {}),
  };
}

/**
 * Saliente escrito fuera de Melonhelp (WhatsApp Web / app, coexistencia).
 *
 * No filtramos por `origin`: el descarte de nuestros propios envíos lo hace el
 * echo-check contra `OutboundMessage.providerMessageId`, que es exacto. Confiar
 * en el origin sería más frágil (si Meta etiqueta un eco como `cloud_api`
 * perderíamos una respuesta humana de verdad).
 */
export function toOutboundEcho(ev: KapsoMessageEvent): ParsedKapsoEcho | null {
  const m = ev.message;
  if (!m?.kapso) return null;
  if (m.kapso.direction !== 'outbound') return null;
  if (m.type && m.type !== 'text') return null;

  const text = m.text?.body?.trim();
  const providerMessageId = m.id;
  const phoneNumberId = ev.phone_number_id ?? m.kapso.phone_number_id ?? ev.conversation?.phone_number_id;
  const contact = m.to ?? ev.conversation?.phone_number ?? m.kapso.phone_number;
  const peerId = digitsOnly(contact);
  if (!text || !providerMessageId || !phoneNumberId || !peerId) return null;

  const timestamp = timestampOf(m);
  return { phoneNumberId, peerId, providerMessageId, text, ...(timestamp ? { timestamp } : {}) };
}

// ── Router ───────────────────────────────────────────────────────────────────

async function processEvents(body: unknown, isSent: boolean): Promise<void> {
  for (const ev of eventsFrom(body)) {
    const parsed = isSent ? toOutboundEcho(ev) : toInbound(ev);
    if (!parsed) continue;

    const conn = await findByExternalId('KAPSO', parsed.phoneNumberId);
    if (!conn) {
      logger.warn({ phoneNumberId: parsed.phoneNumberId }, 'kapso: no hay conexión para ese número — ignorado');
      continue;
    }

    if (isSent) {
      const echo = parsed as ParsedKapsoEcho;
      await enqueueEcho({
        connectionId: conn.id,
        direction: 'echo',
        providerMessageId: echo.providerMessageId,
        peer: { id: echo.peerId },
        text: echo.text,
        ...(echo.timestamp ? { timestamp: echo.timestamp } : {}),
      });
      continue;
    }

    const msg = parsed as ParsedKapsoInbound;
    await ingestInbound({
      connectionId: conn.id,
      direction: 'inbound',
      providerMessageId: msg.providerMessageId,
      peer: { id: msg.peerId, ...(msg.peerName ? { name: msg.peerName } : {}) },
      text: msg.text,
      ...(msg.media ? { media: msg.media } : {}),
      ...(msg.timestamp ? { timestamp: msg.timestamp } : {}),
      raw: ev,
    });
  }
}

async function handleKapsoWebhook(req: Request, res: Response): Promise<void> {
  const env = loadEnv();

  if (!env.KAPSO_WEBHOOK_SECRET) {
    logger.error('kapso: KAPSO_WEBHOOK_SECRET sin configurar — webhook rechazado (fail-closed)');
    res.status(503).end();
    return;
  }
  const raw = rawBodyOf(req);
  const signature = req.header('x-webhook-signature');
  if (!raw || !signature || !safeEqual(signature, hmacHex(env.KAPSO_WEBHOOK_SECRET, raw))) {
    res.status(401).end();
    return;
  }

  const event = (req.header('x-webhook-event') ?? '').toLowerCase();

  // 200 rápido: Kapso reintenta ante no-2xx (10s/40s/90s) y pausa el webhook si falla mucho.
  res.status(200).end();

  const isSent = event === 'whatsapp.message.sent';
  if (event && event !== 'whatsapp.message.received' && !isSent) return;

  const body: unknown = req.body;
  try {
    await processEvents(body, isSent);
  } catch (err) {
    logger.error({ err, event }, 'kapso: error procesando el webhook');
  }
}

export function kapsoWebhookRoutes(): Router {
  const router = Router();
  // Sin `wrap`: la respuesta ya se mandó antes de procesar, los errores se loguean adentro.
  router.post('/kapso', (req, res) => {
    void handleKapsoWebhook(req, res);
  });
  return router;
}
