import {
  constructEvent,
  signWebhook,
  verifyWebhook,
  verifyWebhookAsync,
  type ChannelsWebhookEvent,
  type HeadersLike,
  type SignWebhookOptions,
  type SignedWebhook,
  type VerifyWebhookOptions,
  type WebhookBody,
} from '@melonhelp/channels-webhooks';

import { APIClient, type ClientOptions } from './core';
import { Email, Slack, WhatsApp } from './resources/channels';
import {
  Connections,
  Contacts,
  Customers,
  Events,
  Media,
  Messages,
  Routes,
  SetupLinks,
  TestResource,
  Webhook,
  fetchMe,
} from './resources/core';
import { Instagram } from './resources/instagram';
import type { Me } from './types';

/** Options accepted by `channels.webhooks.verify()`. `secret` is optional here. */
export type ClientVerifyOptions = Omit<VerifyWebhookOptions, 'secret'> & { secret?: string };
export type ClientSignOptions = Omit<SignWebhookOptions, 'secret'> & { secret?: string };

/**
 * The Melonhelp Channels client.
 *
 * ```ts
 * import { Channels } from '@melonhelp/channels-sdk';
 *
 * const channels = new Channels({ apiKey: process.env.CHANNELS_API_KEY });
 * await channels.messages.send({ connectionId, to: peerId, text: 'hola' });
 * ```
 */
export class Channels extends APIClient {
  readonly customers = new Customers(this);
  readonly setupLinks = new SetupLinks(this);
  readonly connections = new Connections(this);
  readonly contacts = new Contacts(this);
  readonly messages = new Messages(this);
  readonly media = new Media(this);
  readonly events = new Events(this);
  readonly routes = new Routes(this);
  readonly webhook = new Webhook(this);
  readonly test = new TestResource(this);

  readonly instagram = new Instagram(this);
  readonly whatsapp = new WhatsApp(this);
  readonly slack = new Slack(this);
  readonly email = new Email(this);

  constructor(options: ClientOptions = {}) {
    super(options);
  }

  /** Your project, its webhook URL and current usage. */
  async me(): Promise<Me> {
    return fetchMe(this);
  }

  /**
   * Webhook verification, re-exported from `@melonhelp/channels-webhooks` so you
   * do not need a second install. `secret` falls back to the client's
   * `webhookSecret` option (or `CHANNELS_WEBHOOK_SECRET`).
   */
  readonly webhooks = {
    verify: (options: ClientVerifyOptions): ChannelsWebhookEvent =>
      verifyWebhook({ ...options, secret: this.requireWebhookSecret(options.secret) }),

    verifyAsync: (options: ClientVerifyOptions): Promise<ChannelsWebhookEvent> =>
      verifyWebhookAsync({ ...options, secret: this.requireWebhookSecret(options.secret) }),

    /** Alias of `verify`, for people coming from Stripe. */
    constructEvent: (options: ClientVerifyOptions): ChannelsWebhookEvent =>
      constructEvent({ ...options, secret: this.requireWebhookSecret(options.secret) }),

    /** Signs a body the way the gateway does — tests and fixtures only. */
    sign: (options: ClientSignOptions): SignedWebhook =>
      signWebhook({ ...options, secret: this.requireWebhookSecret(options.secret) }),
  };

  private requireWebhookSecret(explicit: string | undefined): string {
    const secret = explicit ?? this.webhookSecret;
    if (!secret) {
      throw new Error(
        'Missing webhook secret: pass `secret`, set `webhookSecret` on the client, or export CHANNELS_WEBHOOK_SECRET.',
      );
    }
    return secret;
  }
}

export type { HeadersLike, WebhookBody };
