/**
 * Webhook de Evolution — POST /webhooks/evolution.
 *
 * Seguridad: header `x-webhook-token` (o `?token=`) = EVOLUTION_WEBHOOK_TOKEN.
 * Fail-closed: sin token configurado no se procesa nada (la URL es pública).
 *
 * Eventos:
 *   - `messages.upsert` (data single o array): `key.fromMe` → echo diferido;
 *     grupos (`@g.us`) se ignoran; el texto sale de `conversation` o
 *     `extendedTextMessage.text`.
 *   - `connection.update`: state `open` → ACTIVE, `close` → DISCONNECTED.
 *
 * Ruteo: `body.instance` = `Connection.externalId` (provider EVOLUTION).
 */
import { Router, type Request, type Response } from 'express';

import { loadEnv } from '../../../config/env';
import { findByExternalId, setConnectionStatus } from '../../../core/connections.service';
import { enqueueEcho, ingestInbound } from '../../../core/inbound.service';
import { logger } from '../../../shared/logger';

// ── Shapes del payload (solo lo que usamos) ─────────────────────────────────

export interface EvolutionMessageContent {
  conversation?: string;
  extendedTextMessage?: { text?: string };
}

export interface EvolutionMessageUpsert {
  key?: { remoteJid?: string; fromMe?: boolean; id?: string };
  pushName?: string;
  message?: EvolutionMessageContent | null;
  messageTimestamp?: number | string;
}

export interface EvolutionWebhookBody {
  event?: string;
  instance?: string;
  data?: unknown;
}

// ── Parsers puros ────────────────────────────────────────────────────────────

/** Texto del mensaje (conversation o extendedTextMessage). */
export function extractText(message: EvolutionMessageContent | null | undefined): string | null {
  if (!message) return null;
  if (typeof message.conversation === 'string' && message.conversation.length > 0) return message.conversation;
  if (message.extendedTextMessage?.text) return message.extendedTextMessage.text;
  return null;
}

/** "5511999999999@s.whatsapp.net" → "5511999999999". Grupos (@g.us) → null. */
export function phoneFromJid(jid: string): string | null {
  if (jid.endsWith('@g.us')) return null;
  const at = jid.indexOf('@');
  const num = (at >= 0 ? jid.slice(0, at) : jid).replace(/[^0-9]/g, '');
  return num.length > 0 ? num : null;
}

/** `messageTimestamp` (segundos) → Date. */
export function timestampOf(d: EvolutionMessageUpsert): Date | undefined {
  const sec = Number(d.messageTimestamp);
  return Number.isFinite(sec) && sec > 0 ? new Date(sec * 1000) : undefined;
}

// ── Procesamiento ────────────────────────────────────────────────────────────

async function handleMessagesUpsert(connectionId: string, data: unknown): Promise<void> {
  const items = (Array.isArray(data) ? data : data ? [data] : []) as EvolutionMessageUpsert[];
  for (const d of items) {
    const jid = d.key?.remoteJid;
    const id = d.key?.id;
    const text = extractText(d.message);
    if (!jid || !id || !text) continue;

    const phone = phoneFromJid(jid);
    if (!phone) continue; // grupos y jids sin número
    const timestamp = timestampOf(d);

    if (d.key?.fromMe) {
      // Puede ser una respuesta humana tecleada en el teléfono vinculado: se
      // difiere para que el echo-check descarte los ecos de nuestros envíos.
      await enqueueEcho({
        connectionId,
        direction: 'echo',
        providerMessageId: id,
        peer: { id: phone },
        text,
        ...(timestamp ? { timestamp } : {}),
      });
      continue;
    }

    await ingestInbound({
      connectionId,
      direction: 'inbound',
      providerMessageId: id,
      peer: { id: phone, ...(d.pushName ? { name: d.pushName } : {}) },
      text,
      ...(timestamp ? { timestamp } : {}),
      raw: d,
    });
  }
}

async function processEvent(body: EvolutionWebhookBody): Promise<void> {
  const instance = body.instance;
  if (!instance) return;
  const event = (body.event ?? '').toLowerCase();
  if (event !== 'messages.upsert' && event !== 'connection.update') return;

  const conn = await findByExternalId('EVOLUTION', instance);
  if (!conn) {
    logger.warn({ instance }, 'evolution: no hay conexión para esa instancia — ignorado');
    return;
  }

  if (event === 'messages.upsert') {
    await handleMessagesUpsert(conn.id, body.data);
    return;
  }

  const state = (body.data as { state?: string } | undefined)?.state;
  if (state === 'open') await setConnectionStatus(conn.id, 'ACTIVE', 'evolution_open');
  else if (state === 'close') await setConnectionStatus(conn.id, 'DISCONNECTED', 'evolution_close');
}

async function handleEvolutionWebhook(req: Request, res: Response): Promise<void> {
  const env = loadEnv();

  if (!env.EVOLUTION_WEBHOOK_TOKEN) {
    logger.error('evolution: EVOLUTION_WEBHOOK_TOKEN sin configurar — webhook rechazado (fail-closed)');
    res.status(503).end();
    return;
  }
  const token = req.header('x-webhook-token') ?? (typeof req.query.token === 'string' ? req.query.token : undefined);
  if (token !== env.EVOLUTION_WEBHOOK_TOKEN) {
    res.status(401).end();
    return;
  }

  const body = (req.body ?? {}) as EvolutionWebhookBody;

  // 200 rápido: Evolution reintenta ante cualquier no-2xx.
  res.status(200).end();

  try {
    await processEvent(body);
  } catch (err) {
    logger.error({ err, event: body.event, instance: body.instance }, 'evolution: error procesando el webhook');
  }
}

export function evolutionWebhookRoutes(): Router {
  const router = Router();
  // Sin `wrap`: la respuesta ya se mandó antes de procesar, los errores se loguean adentro.
  router.post('/evolution', (req, res) => {
    void handleEvolutionWebhook(req, res);
  });
  return router;
}
