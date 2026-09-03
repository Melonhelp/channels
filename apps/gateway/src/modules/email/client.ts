/**
 * Cliente de Resend (correo entrante y saliente) + verificación de la firma
 * Svix de sus webhooks.
 *
 * Resend NO manda el cuerpo en el webhook: `email.received` trae solo metadata y
 * el contenido se trae con `GET /emails/receiving/{id}` (y los adjuntos con
 * `…/attachments`, que devuelve `download_url` temporales).
 *
 * FAKE_PROVIDERS=1: no sale nada a la red. `sendEmail` devuelve un id fake y
 * `fetchReceivedEmail` devuelve null — para probar el intake local, el webhook
 * (`POST /webhooks/email/resend`) acepta el correo INLINE en el propio evento:
 *
 *   { "type": "email.received",
 *     "data": { "email_id": "fake1", "email": { "from": "\"Ana\" <ana@x.com>",
 *               "to": ["acme@inbox.test.local"], "subject": "Hola", "text": "..." } } }
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import { loadEnv } from '../../config/env';
import { AppError } from '../../shared/errors';
import { httpJson } from '../../shared/fetch';
import { randomToken } from '../../shared/ids';
import { logger } from '../../shared/logger';

const RESEND_API = 'https://api.resend.com';

export interface ResendReceivedEmail {
  from?: string;
  to?: string[];
  cc?: string[];
  subject?: string;
  text?: string | null;
  html?: string | null;
  headers?: Record<string, string>;
  message_id?: string;
  received_for?: string[];
}

export interface ResendAttachmentMeta {
  id: string;
  filename?: string;
  content_type?: string;
  size?: number;
  content_disposition?: string;
  download_url?: string;
}

export interface SendEmailInput {
  from: string;
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  html?: string;
  headers?: Record<string, string>;
}

function env() {
  return loadEnv();
}

function apiKey(): string {
  const key = env().RESEND_API_KEY;
  if (!key) throw new AppError('INTERNAL', 'resend_not_configured');
  return key;
}

/** Contenido completo de un correo entrante (el webhook solo trae metadata). */
export async function fetchReceivedEmail(emailId: string): Promise<ResendReceivedEmail | null> {
  if (env().FAKE_PROVIDERS) return null; // en fake el correo viene inline en el evento
  const res = await httpJson<ResendReceivedEmail>(`${RESEND_API}/emails/receiving/${emailId}`, {
    headers: { Authorization: `Bearer ${apiKey()}` },
  });
  if (!res.ok || !res.json) {
    logger.error({ emailId, status: res.status }, 'resend: fetch del contenido falló');
    return null;
  }
  return res.json;
}

/**
 * Metadata de los adjuntos (con `download_url` temporal). Los `inline`
 * (firmas, imágenes del cuerpo) se descartan: no son adjuntos de verdad.
 */
export async function fetchReceivedAttachments(emailId: string): Promise<ResendAttachmentMeta[]> {
  if (env().FAKE_PROVIDERS) return [];
  const res = await httpJson<{ data?: ResendAttachmentMeta[] }>(
    `${RESEND_API}/emails/receiving/${emailId}/attachments`,
    { headers: { Authorization: `Bearer ${apiKey()}` } },
  );
  if (!res.ok || !res.json) {
    logger.warn({ emailId, status: res.status }, 'resend: listado de adjuntos falló');
    return [];
  }
  return (res.json.data ?? []).filter((a) => a.download_url && a.content_disposition !== 'inline');
}

export async function sendEmail(input: SendEmailInput): Promise<{ id: string }> {
  if (env().FAKE_PROVIDERS) return { id: `fake_email_${randomToken(10)}` };
  const res = await httpJson<{ id?: string; message?: string }>(`${RESEND_API}/emails`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey()}` },
    body: JSON.stringify({
      from: input.from,
      to: input.to,
      ...(input.cc?.length ? { cc: input.cc } : {}),
      subject: input.subject,
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
      ...(input.headers && Object.keys(input.headers).length ? { headers: input.headers } : {}),
    }),
  });
  if (!res.ok || !res.json?.id) {
    throw new AppError('BAD_REQUEST', 'resend_send_failed', res.json?.message ?? res.status);
  }
  return { id: res.json.id };
}

/**
 * Firma Svix de los webhooks de Resend sobre el body CRUDO:
 * signed = `${svix-id}.${svix-timestamp}.${raw}`, HMAC-SHA256 con el secreto
 * `whsec_<base64>` (se decodifica la parte base64) y se compara en base64.
 * `svix-signature` es una lista separada por espacios de `v1,<sig>`.
 * Anti-replay: ±5 min.
 */
export function verifySvixSignature(
  rawBody: Buffer,
  headers: { id?: string; ts?: string; sig?: string },
  secret: string,
): boolean {
  const { id, ts, sig } = headers;
  if (!rawBody || !id || !ts || !sig || !secret) return false;

  const seconds = Number(ts);
  if (!Number.isFinite(seconds) || Math.abs(Date.now() / 1000 - seconds) > 300) return false;

  const keyBytes = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  const expected = createHmac('sha256', keyBytes).update(`${id}.${ts}.${rawBody.toString('utf8')}`).digest('base64');
  const expectedBuf = Buffer.from(expected);

  return sig.split(' ').some((part) => {
    const candidate = Buffer.from(part.split(',')[1] ?? '');
    return candidate.length === expectedBuf.length && timingSafeEqual(candidate, expectedBuf);
  });
}

/** Descarga simple de un adjunto por su `download_url` (ya viene firmada). */
export async function downloadAttachment(url: string): Promise<{ buffer: Buffer; contentType: string } | null> {
  if (env().FAKE_PROVIDERS) return { buffer: Buffer.from('fake-attachment'), contentType: 'application/octet-stream' };
  const res = await fetch(url);
  if (!res.ok) {
    logger.warn({ status: res.status }, 'resend: descarga de adjunto falló');
    return null;
  }
  return {
    buffer: Buffer.from(await res.arrayBuffer()),
    contentType: res.headers.get('content-type') ?? 'application/octet-stream',
  };
}
