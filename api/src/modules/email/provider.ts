/**
 * Provider de email (Resend). El `to` es la dirección del cliente; el `from` es
 * la dirección de intake de la conexión, con `+token` cuando hay que anclar el
 * hilo (`SendOptions.replyToken`).
 *
 * Todo lo que termina en un header (From, Subject, In-Reply-To, References) pasa
 * por `stripCrlf`: un CR/LF inyectado permitiría forjar headers extra.
 */
import type { Connection } from '@prisma/client';

import { loadEnv } from '../../config/env';
import type {
  ChannelProvider,
  FetchedMedia,
  OutboundMedia,
  SendOptions,
  SendResult,
} from '../../core/providers/registry';

import { replyAddress } from './addresses';
import { downloadAttachment, sendEmail } from './client';

/** Un CR/LF en un header permitiría inyectar headers adicionales. */
function stripCrlf(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').trim();
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Tarjeta HTML branded (Melonhelp) conservando los saltos de línea. */
function buildReplyHtml(body: string, fromName: string): string {
  const safeBody = escapeHtml(body).replace(/\r?\n/g, '<br>');
  return `<!doctype html><html><body style="margin:0;background:#f1f1f1;padding:24px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#081c15">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="520" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid #e6e8ee;border-radius:14px;overflow:hidden">
      <tr><td style="background:#a0c64f;height:6px"></td></tr>
      <tr><td style="padding:26px 32px;font-size:14px;line-height:1.65">${safeBody}</td></tr>
      <tr><td style="padding:14px 32px;border-top:1px solid #f0f1f3;font-size:12px;color:#767c91">${escapeHtml(fromName)}</td></tr>
    </table>
  </td></tr></table></body></html>`;
}

function buildOutbound(conn: Connection, to: string, text: string, opts?: SendOptions) {
  const env = loadEnv();
  const domain = env.EMAIL_INBOUND_DOMAIN.toLowerCase();

  const fromAddress = opts?.replyToken ? replyAddress(conn.externalId, opts.replyToken) : conn.externalId;
  const fromName = stripCrlf((opts?.fromName ?? env.EMAIL_FROM_NAME).replace(/"/g, ''));

  let subject = stripCrlf(opts?.thread?.subject ?? '(sin asunto)') || '(sin asunto)';
  if (opts?.thread?.inReplyTo && !/^re:/i.test(subject)) subject = `Re: ${subject}`;

  // Reply-all: seguimos a los que estaban en copia, menos el destinatario y
  // cualquier dirección de nuestro propio dominio de intake (evita loops).
  const cc = (opts?.thread?.cc ?? [])
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 0 && e !== to.trim().toLowerCase() && !e.endsWith(`@${domain}`));

  const headers: Record<string, string> = {};
  if (opts?.thread?.inReplyTo) headers['In-Reply-To'] = stripCrlf(opts.thread.inReplyTo);
  const references = (opts?.thread?.references ?? []).map(stripCrlf).filter(Boolean);
  if (references.length) headers.References = references.join(' ');

  return {
    from: `"${fromName}" <${fromAddress}>`,
    to: [to],
    cc,
    subject,
    text,
    html: buildReplyHtml(text, fromName),
    headers,
  };
}

export const resendProvider: ChannelProvider = {
  key: 'RESEND',

  enabled(): boolean {
    const env = loadEnv();
    return Boolean(env.RESEND_API_KEY) || env.FAKE_PROVIDERS;
  },

  async sendText(conn: Connection, to: string, text: string, opts?: SendOptions): Promise<SendResult> {
    const payload = buildOutbound(conn, to, text, opts);
    const sent = await sendEmail(payload);
    return { providerMessageId: sent.id };
  },

  /** Adjuntos salientes fuera de alcance: mandamos el link en el cuerpo. */
  async sendMedia(conn: Connection, to: string, media: OutboundMedia, opts?: SendOptions): Promise<SendResult> {
    const text = [media.caption, media.url].filter(Boolean).join('\n\n');
    return resendProvider.sendText(conn, to, text, opts);
  },

  async fetchMedia(
    _conn: Connection,
    ref: { id?: string; url?: string; headers?: Record<string, string> },
  ): Promise<FetchedMedia | null> {
    if (!ref.url) return null;
    const file = await downloadAttachment(ref.url);
    return file ? { buffer: file.buffer, contentType: file.contentType } : null;
  },

  async health(conn: Connection): Promise<Record<string, unknown>> {
    return { address: conn.externalId, domain: loadEnv().EMAIL_INBOUND_DOMAIN.toLowerCase() };
  },
};
