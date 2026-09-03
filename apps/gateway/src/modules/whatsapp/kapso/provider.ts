/**
 * Provider KAPSO — WhatsApp Cloud API oficial (Kapso es el Tech Provider).
 *
 * `Connection.externalId` = `phone_number_id` de Meta (clave de ruteo del
 * webhook y destino de los envíos). `meta.wabaId` = business account (templates),
 * `meta.kapsoCustomerId` = customer de Kapso mapeado al Tenant.
 */
import type { Connection } from '@prisma/client';

import { loadEnv } from '../../../config/env';
import type {
  ChannelProvider,
  FetchedMedia,
  OutboundMedia,
  OutboundTemplate,
  SendResult,
} from '../../../core/providers/registry';
import type { MediaKind } from '../../../core/types';
import { logger } from '../../../shared/logger';

import {
  deletePhoneNumber,
  downloadMedia,
  registerNumberWebhook,
  sendMedia as kapsoSendMedia,
  sendTemplate as kapsoSendTemplate,
  sendText as kapsoSendText,
  type TemplateComponent,
  type WaMediaType,
} from './client';

/** URL pública que Kapso llama para entregar los eventos del número. */
export function kapsoWebhookUrl(): string {
  return `${loadEnv().PUBLIC_URL}/webhooks/kapso`;
}

interface KapsoMeta {
  wabaId?: string;
  kapsoCustomerId?: string;
  displayPhone?: string;
}

export function kapsoMetaOf(conn: Connection): KapsoMeta {
  return ((conn.meta ?? {}) as KapsoMeta) || {};
}

/** Meta acepta el número en dígitos (E.164 sin '+'). */
function toPhone(to: string): string {
  const d = to.replace(/\D/g, '');
  return d || to;
}

function waMediaType(kind: MediaKind): WaMediaType {
  if (kind === 'image' || kind === 'video' || kind === 'audio') return kind;
  if (kind === 'sticker') return 'image';
  return 'document';
}

function firstId(r: { messages?: { id?: string }[] }): SendResult {
  const id = r.messages?.[0]?.id;
  return id ? { providerMessageId: id } : {};
}

export const kapsoProvider: ChannelProvider = {
  key: 'KAPSO',

  enabled(): boolean {
    const env = loadEnv();
    return Boolean(env.KAPSO_API_KEY) || env.FAKE_PROVIDERS;
  },

  async sendText(conn: Connection, to: string, text: string): Promise<SendResult> {
    return firstId(await kapsoSendText(conn.externalId, toPhone(to), text));
  },

  async sendMedia(conn: Connection, to: string, media: OutboundMedia): Promise<SendResult> {
    const type = waMediaType(media.kind);
    return firstId(
      await kapsoSendMedia(conn.externalId, toPhone(to), {
        link: media.url,
        type,
        ...(media.filename ? { filename: media.filename } : {}),
        ...(media.caption ? { caption: media.caption } : {}),
      }),
    );
  },

  async sendTemplate(conn: Connection, to: string, template: OutboundTemplate): Promise<SendResult> {
    return firstId(
      await kapsoSendTemplate(
        conn.externalId,
        toPhone(to),
        template.name,
        template.language,
        template.components as TemplateComponent[] | undefined,
      ),
    );
  },

  async fetchMedia(_conn: Connection, ref: { id?: string; url?: string }): Promise<FetchedMedia | null> {
    const r = await downloadMedia(ref.id, ref.url);
    return r ? { buffer: r.buffer, contentType: r.contentType } : null;
  },

  /** Teardown del número en Kapso (corta webhooks y lo da de baja). Best-effort. */
  async remove(conn: Connection): Promise<void> {
    try {
      await deletePhoneNumber(conn.externalId);
    } catch (err) {
      logger.warn({ err, connectionId: conn.id }, 'kapso: deletePhoneNumber falló (se sigue)');
    }
  },

  async resubscribe(conn: Connection): Promise<void> {
    const secret = loadEnv().KAPSO_WEBHOOK_SECRET;
    if (!secret) {
      logger.warn({ connectionId: conn.id }, 'kapso: KAPSO_WEBHOOK_SECRET sin configurar — no se re-registra el webhook');
      return;
    }
    await registerNumberWebhook({ phoneNumberId: conn.externalId, url: kapsoWebhookUrl(), secretKey: secret });
  },

  async health(conn: Connection): Promise<Record<string, unknown>> {
    const meta = kapsoMetaOf(conn);
    return {
      wabaId: meta.wabaId ?? null,
      kapsoCustomerId: meta.kapsoCustomerId ?? null,
      webhook: kapsoWebhookUrl(),
    };
  },
};
