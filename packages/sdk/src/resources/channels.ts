/** WhatsApp, Slack and Email — the channel-specific corners of `/v1`. */
import { encodePath } from '../core';
import type { CursorPagePromise } from '../pagination';
import type {
  Connection,
  EvolutionCreateParams,
  EvolutionQr,
  SetupLink,
  SlackChannel,
  WhatsAppBackfillResult,
  WhatsAppResolveResult,
  WhatsAppTemplate,
  WhatsAppTemplateCreateParams,
  WhatsAppTemplateExample,
  EmailAddressCreateParams,
} from '../types';

import { Resource } from './core';

export interface ChannelSetupLinkParams {
  customer: { ref: string; name?: string };
  returnUrl?: string;
  failureUrl?: string;
  theme?: SetupLink['theme'];
  language?: string;
  reconnectConnectionId?: string;
}

// ── WhatsApp ─────────────────────────────────────────────────────────────────

export class WhatsAppTemplates extends Resource {
  /** Ready-made templates you can submit as-is. No connection needed. */
  async examples(): Promise<WhatsAppTemplateExample[]> {
    const body = await this.client.request<{ data: WhatsAppTemplateExample[] }>({
      method: 'GET',
      path: '/v1/whatsapp/templates/examples',
    });
    return body.data;
  }

  /** Templates of the customer's WABA, with their approval status. */
  async list(connectionId: string): Promise<WhatsAppTemplate[]> {
    const body = await this.client.request<{ data: WhatsAppTemplate[] }>({
      method: 'GET',
      path: `/v1/whatsapp/connections/${encodePath(connectionId)}/templates`,
    });
    return body.data;
  }

  /** Submits a template for Meta approval — from an example key or a full payload. */
  async create(connectionId: string, params: WhatsAppTemplateCreateParams): Promise<WhatsAppTemplate> {
    return this.client.request<WhatsAppTemplate>({
      method: 'POST',
      path: `/v1/whatsapp/connections/${encodePath(connectionId)}/templates`,
      body: params,
    });
  }
}

export class WhatsAppEvolution extends Resource {
  /** Creates a self-hosted (QR-paired) WhatsApp connection. */
  async create(params: EvolutionCreateParams): Promise<{ connection: Connection; qrcode: string | null }> {
    return this.client.request<{ connection: Connection; qrcode: string | null }>({
      method: 'POST',
      path: '/v1/whatsapp/evolution/connections',
      body: params,
    });
  }

  /** The current pairing QR. Poll until the connection turns `ACTIVE`. */
  async qr(connectionId: string): Promise<EvolutionQr> {
    return this.client.request<EvolutionQr>({
      method: 'GET',
      path: `/v1/whatsapp/evolution/connections/${encodePath(connectionId)}/qr`,
    });
  }
}

export class WhatsApp extends Resource {
  readonly templates = new WhatsAppTemplates(this.client);
  readonly evolution = new WhatsAppEvolution(this.client);

  /** Channel alias of `setupLinks.create({ channel: 'whatsapp', … })`. */
  async setupLink(
    params: ChannelSetupLinkParams & { options?: { connectionTypes?: ('dedicated' | 'coexistence')[] } },
  ): Promise<SetupLink> {
    return this.client.request<SetupLink>({ method: 'POST', path: '/v1/whatsapp/setup-links', body: params });
  }

  /** Finishes onboarding for a number still `PENDING` at the provider. */
  async resolve(connectionId: string): Promise<WhatsAppResolveResult> {
    return this.client.request<WhatsAppResolveResult>({
      method: 'POST',
      path: `/v1/whatsapp/connections/${encodePath(connectionId)}/resolve`,
    });
  }

  /**
   * Re-ingests inbound messages the provider never delivered. Idempotent on
   * `providerMessageId`, so running it twice is safe.
   */
  async backfill(connectionId: string, params: { sinceHours?: number } = {}): Promise<WhatsAppBackfillResult> {
    return this.client.request<WhatsAppBackfillResult>({
      method: 'POST',
      path: `/v1/whatsapp/connections/${encodePath(connectionId)}/backfill`,
      body: params,
    });
  }
}

// ── Slack ────────────────────────────────────────────────────────────────────

export class Slack extends Resource {
  /** Channel alias of `setupLinks.create({ channel: 'slack', … })`. */
  async setupLink(params: ChannelSetupLinkParams): Promise<SetupLink> {
    return this.client.request<SetupLink>({ method: 'POST', path: '/v1/slack/setup-links', body: params });
  }

  /** Conversations the installed app can see in that workspace. */
  async channels(connectionId: string): Promise<SlackChannel[]> {
    const body = await this.client.request<{ channels: SlackChannel[] }>({
      method: 'GET',
      path: `/v1/slack/connections/${encodePath(connectionId)}/channels`,
    });
    return body.channels;
  }
}

// ── Email ────────────────────────────────────────────────────────────────────

export class Email extends Resource {
  /**
   * Email has no hosted onboarding: the connection (an inbound address) is
   * created directly.
   */
  async createAddress(params: EmailAddressCreateParams): Promise<Connection> {
    const body = await this.client.request<{ connection: Connection }>({
      method: 'POST',
      path: '/v1/email/addresses',
      body: params,
    });
    return body.connection;
  }

  listAddresses(params: { customer?: string; limit?: number; cursor?: string } = {}): CursorPagePromise<Connection> {
    return this.client.paginate<Connection>(
      {
        method: 'GET',
        path: '/v1/email/addresses',
        query: { customer: params.customer, limit: params.limit, cursor: params.cursor },
      },
      'addresses',
    );
  }
}
