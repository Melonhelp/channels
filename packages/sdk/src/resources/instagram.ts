/**
 * Instagram — everything the generic surface cannot express: comments, private
 * replies, ice breakers, the persistent menu and token lifecycle.
 */
import { encodePath } from '../core';
import type { CursorPagePromise } from '../pagination';
import type {
  Connection,
  ConnectionHealth,
  Contact,
  IceBreakersConfig,
  InstagramComment,
  InstagramCommentListParams,
  InstagramProfile,
  InstagramReconcileResult,
  OutboundMessage,
  PersistentMenuConfig,
  SendMessageParams,
  SetupLink,
} from '../types';

import { Resource, type SendOptionsArg } from './core';

function isoOf(value: string | Date | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value instanceof Date ? value.toISOString() : value;
}

export type InstagramSendParams = Omit<SendMessageParams, 'connectionId'>;

export class InstagramComments extends Resource {
  /** Comments and mentions received on the account's media. */
  list(accountId: string, params: InstagramCommentListParams = {}): CursorPagePromise<InstagramComment> {
    return this.client.paginate<InstagramComment>(
      {
        method: 'GET',
        path: `/v1/instagram/accounts/${encodePath(accountId)}/comments`,
        query: {
          since: isoOf(params.since),
          mediaId: params.mediaId,
          limit: params.limit,
          cursor: params.cursor,
        },
      },
      'comments',
    );
  }

  /** Public reply, in the comment thread. */
  async reply(accountId: string, commentId: string, message: string): Promise<{ id: string }> {
    return this.client.request<{ id: string }>({
      method: 'POST',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/comments/${encodePath(commentId)}/reply`,
      body: { message },
    });
  }

  async hide(accountId: string, commentId: string): Promise<{ ok: boolean }> {
    return this.client.request<{ ok: boolean }>({
      method: 'POST',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/comments/${encodePath(commentId)}/hide`,
    });
  }

  async unhide(accountId: string, commentId: string): Promise<{ ok: boolean }> {
    return this.client.request<{ ok: boolean }>({
      method: 'POST',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/comments/${encodePath(commentId)}/unhide`,
    });
  }

  /**
   * Opens a DM from a comment. Meta allows exactly **one** private reply per
   * comment, within 7 days.
   */
  async privateReply(
    accountId: string,
    commentId: string,
    params: { text: string },
  ): Promise<OutboundMessage> {
    return this.client.request<OutboundMessage>({
      method: 'POST',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/comments/${encodePath(commentId)}/private-reply`,
      body: params,
    });
  }
}

export class InstagramIceBreakers extends Resource {
  /** The FAQ shown before the first message of a conversation (max 4). */
  async get(accountId: string): Promise<IceBreakersConfig> {
    return this.client.request<IceBreakersConfig>({
      method: 'GET',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/ice-breakers`,
    });
  }

  async set(accountId: string, config: IceBreakersConfig): Promise<IceBreakersConfig> {
    return this.client.request<IceBreakersConfig>({
      method: 'PUT',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/ice-breakers`,
      body: config,
    });
  }

  async delete(accountId: string): Promise<{ ok: boolean }> {
    return this.client.request<{ ok: boolean }>({
      method: 'DELETE',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/ice-breakers`,
    });
  }
}

export class InstagramPersistentMenu extends Resource {
  async get(accountId: string): Promise<PersistentMenuConfig> {
    return this.client.request<PersistentMenuConfig>({
      method: 'GET',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/persistent-menu`,
    });
  }

  async set(accountId: string, config: PersistentMenuConfig): Promise<PersistentMenuConfig> {
    return this.client.request<PersistentMenuConfig>({
      method: 'PUT',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/persistent-menu`,
      body: config,
    });
  }

  async delete(accountId: string): Promise<{ ok: boolean }> {
    return this.client.request<{ ok: boolean }>({
      method: 'DELETE',
      path: `/v1/instagram/accounts/${encodePath(accountId)}/persistent-menu`,
    });
  }
}

export class InstagramAccounts extends Resource {
  readonly comments = new InstagramComments(this.client);
  readonly iceBreakers = new InstagramIceBreakers(this.client);
  readonly persistentMenu = new InstagramPersistentMenu(this.client);

  list(params: { customer?: string; limit?: number; cursor?: string } = {}): CursorPagePromise<Connection> {
    return this.client.paginate<Connection>(
      {
        method: 'GET',
        path: '/v1/instagram/accounts',
        query: { customer: params.customer, limit: params.limit, cursor: params.cursor },
      },
      'accounts',
    );
  }

  async get(id: string): Promise<Connection> {
    const body = await this.client.request<{ account: Connection }>({
      method: 'GET',
      path: `/v1/instagram/accounts/${encodePath(id)}`,
    });
    return body.account;
  }

  /** Renews the 60-day long-lived token. Channels also does this on a schedule. */
  async refreshToken(id: string): Promise<Connection> {
    const body = await this.client.request<{ account: Connection }>({
      method: 'POST',
      path: `/v1/instagram/accounts/${encodePath(id)}/refresh-token`,
    });
    return body.account;
  }

  /** Re-subscribes the `messages` field — the fix for "connected but no DMs". */
  async resubscribe(id: string): Promise<{ ok: boolean }> {
    return this.client.request<{ ok: boolean }>({
      method: 'POST',
      path: `/v1/instagram/accounts/${encodePath(id)}/resubscribe`,
    });
  }

  async health(id: string): Promise<ConnectionHealth> {
    const body = await this.client.request<{ health: ConnectionHealth }>({
      method: 'POST',
      path: `/v1/instagram/accounts/${encodePath(id)}/health`,
    });
    return body.health;
  }

  /** Unsubscribes at Meta and deletes the connection. */
  async remove(id: string): Promise<void> {
    await this.client.request<void>({ method: 'DELETE', path: `/v1/instagram/accounts/${encodePath(id)}` });
  }

  /** The connected account's own profile (username, followers, picture). */
  async profile(id: string): Promise<InstagramProfile> {
    const body = await this.client.request<{ profile: InstagramProfile }>({
      method: 'GET',
      path: `/v1/instagram/accounts/${encodePath(id)}/profile`,
    });
    return body.profile;
  }

  /** A conversation partner by IGSID, with its 24 h / human-agent window. */
  async contact(id: string, igsid: string): Promise<Contact> {
    const body = await this.client.request<{ contact: Contact; window: Contact['window'] }>({
      method: 'GET',
      path: `/v1/instagram/accounts/${encodePath(id)}/contacts/${encodePath(igsid)}`,
    });
    return { ...body.contact, window: body.contact.window ?? body.window };
  }

  /** Shortcut for `messages.send({ connectionId: id, … })`. */
  async send(id: string, params: InstagramSendParams, options: SendOptionsArg = {}): Promise<OutboundMessage> {
    const request = {
      method: 'POST' as const,
      path: `/v1/instagram/accounts/${encodePath(id)}/messages`,
      body: params,
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    };
    return this.client.request<OutboundMessage>(request);
  }

  /** Pulls conversations from Meta and re-ingests anything the webhook missed. */
  async reconcile(id: string, params: { sinceHours?: number } = {}): Promise<InstagramReconcileResult> {
    return this.client.request<InstagramReconcileResult>({
      method: 'POST',
      path: `/v1/instagram/accounts/${encodePath(id)}/reconcile`,
      body: params,
    });
  }
}

export class Instagram extends Resource {
  readonly accounts = new InstagramAccounts(this.client);

  /** Channel alias of `setupLinks.create({ channel: 'instagram', … })`. */
  async setupLink(params: {
    customer: { ref: string; name?: string };
    returnUrl?: string;
    failureUrl?: string;
    reconnectConnectionId?: string;
    theme?: SetupLink['theme'];
    language?: string;
  }): Promise<SetupLink> {
    return this.client.request<SetupLink>({
      method: 'POST',
      path: '/v1/instagram/setup-links',
      body: params,
    });
  }
}
