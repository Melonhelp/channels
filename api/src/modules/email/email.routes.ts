/**
 * Webhook de correo entrante de Resend: `POST /webhooks/email/resend`.
 *
 * Resend firma con Svix y manda SOLO metadata (`email.received`); el cuerpo y
 * los adjuntos se traen por API. Ruteo por la dirección destino: `local@dom` =
 * `Connection(provider RESEND).externalId`; el `+token` de la dirección es el
 * ancla del hilo (`thread.id`).
 *
 * En FAKE_PROVIDERS el evento puede traer el correo inline en `data.email` para
 * poder probar el intake sin cuenta de Resend (ver client.ts).
 */
import { Router, type Request, type Response } from 'express';

import { loadEnv } from '../../config/env';
import { findByExternalId } from '../../core/connections.service';
import { ingestInbound } from '../../core/inbound.service';
import type { InboundMediaInput, MediaKind } from '../../core/types';
import { rawBodyOf, wrap } from '../../shared/http';
import { logger } from '../../shared/logger';

import { displayNameOf, extractAddress, parseInboundAddress } from './addresses';
import { fetchReceivedAttachments, fetchReceivedEmail, verifySvixSignature, type ResendReceivedEmail } from './client';

interface ResendEvent {
  type?: string;
  data?: { email_id?: string; email?: ResendReceivedEmail };
}

function mediaKind(mime: string | undefined): MediaKind {
  if (!mime) return 'document';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'document';
}

/** Texto plano razonable a partir del HTML cuando no vino `text`. */
function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

async function resendWebhook(req: Request, res: Response): Promise<void> {
  const env = loadEnv();

  if (env.RESEND_WEBHOOK_SECRET) {
    const ok = verifySvixSignature(
      rawBodyOf(req) ?? Buffer.alloc(0),
      { id: req.header('svix-id'), ts: req.header('svix-timestamp'), sig: req.header('svix-signature') },
      env.RESEND_WEBHOOK_SECRET,
    );
    if (!ok) {
      logger.warn({ ip: req.ip }, 'resend: firma Svix inválida');
      res.status(403).json({ error: 'forbidden' });
      return;
    }
  }

  const event = (req.body ?? {}) as ResendEvent;
  if (event.type !== 'email.received') {
    res.status(200).json({ ok: true }); // delivered, bounced… → ignorar
    return;
  }

  const emailId = event.data?.email_id;
  if (!emailId) {
    logger.warn('resend: evento sin email_id');
    res.status(200).json({ ok: true });
    return;
  }

  // En fake el correo llega inline; en real se trae por API.
  const email = event.data?.email ?? (await fetchReceivedEmail(emailId));
  if (!email) {
    logger.warn({ emailId }, 'resend: sin contenido del correo');
    res.status(200).json({ ok: true });
    return;
  }

  const domain = env.EMAIL_INBOUND_DOMAIN.toLowerCase();
  const candidates = [...(email.received_for ?? []), ...(email.to ?? []), ...(email.cc ?? [])]
    .map((a) => extractAddress(a) || a.trim().toLowerCase())
    .filter(Boolean);
  const destination = candidates.find((a) => a.endsWith(`@${domain}`));
  if (!destination) {
    logger.warn({ candidates }, 'resend: ninguna dirección coincide con el dominio de intake');
    res.status(200).json({ ok: true });
    return;
  }

  const { base, token } = parseInboundAddress(destination);
  const conn = await findByExternalId('RESEND', base);
  if (!conn) {
    logger.warn({ destination, base }, 'resend: sin conexión para la dirección');
    res.status(200).json({ ok: true });
    return;
  }

  const fromHeader = email.headers?.from ?? email.from ?? '';
  const fromAddress = extractAddress(fromHeader);
  if (!fromAddress) {
    logger.warn({ emailId }, 'resend: correo sin remitente parseable');
    res.status(200).json({ ok: true });
    return;
  }
  const fromName = displayNameOf(fromHeader);

  const attachments = event.data?.email ? [] : await fetchReceivedAttachments(emailId);
  const media: InboundMediaInput[] = attachments
    .filter((a): a is typeof a & { download_url: string } => Boolean(a.download_url))
    .map((a) => ({
      kind: mediaKind(a.content_type),
      ...(a.content_type ? { mime: a.content_type } : {}),
      ...(a.filename ? { filename: a.filename } : {}),
      ...(typeof a.size === 'number' ? { size: a.size } : {}),
      ref: { provider: 'RESEND' as const, id: a.id, url: a.download_url },
    }));

  const subject = email.subject || '(sin asunto)';
  const inReplyTo = email.headers?.['in-reply-to'] ?? undefined;
  const references = (email.headers?.references ?? '').match(/<[^>]+>/g) ?? [];
  const cc = (email.cc ?? [])
    .map((a) => extractAddress(a))
    .filter((e) => e.length > 0 && !e.endsWith(`@${domain}`));

  await ingestInbound({
    connectionId: conn.id,
    direction: 'inbound',
    providerMessageId: email.message_id ?? `resend-${emailId}`,
    peer: { id: fromAddress, ...(fromName ? { name: fromName } : {}) },
    text: email.text || stripHtml(email.html ?? ''),
    ...(media.length ? { media } : {}),
    timestamp: new Date(),
    thread: {
      ...(token ? { id: token } : {}),
      subject,
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(references.length ? { references } : {}),
      ...(cc.length ? { cc } : {}),
    },
    raw: { emailId, subject, from: fromHeader, to: destination },
  });

  logger.info({ emailId, base, token, from: fromAddress }, 'resend: correo entrante procesado');
  res.status(200).json({ ok: true });
}

export function emailWebhookRoutes(): Router {
  const router = Router();
  router.post('/email/resend', wrap(resendWebhook));
  return router;
}
