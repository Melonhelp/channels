/** Channel-agnostic resources: everything under `/v1` that is not channel-specific. */
import { APIClient, encodePath, randomIdempotencyKey, type RequestOptions } from '../core';
import { errorFromResponse } from '../errors';
import type { CursorPagePromise } from '../pagination';
import type {
  Connection,
  ConnectionHealth,
  ConnectionListParams,
  ConnectionUpdateParams,
  ConnectionWithHealth,
  Contact,
  ContactListParams,
  Customer,
  CustomerUpdateParams,
  EventDeliveryRecord,
  EventListParams,
  EventReplayParams,
  EventReplayResult,
  MediaDownload,
  Me,
  Message,
  MessageListParams,
  OutboundMessage,
  Route,
  RouteCreateParams,
  SendMessageParams,
  SetupLink,
  SetupLinkCreateParams,
  SetupLinkUpdateParams,
  TestTriggerParams,
  TestTriggerResult,
  WebhookResumeResult,
  WebhookTestResult,
} from '../types';

/** @internal */
export abstract class Resource {
  protected readonly client: APIClient;

  constructor(client: APIClient) {
    this.client = client;
  }
}

function isoOf(value: string | Date | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value instanceof Date ? value.toISOString() : value;
}

// ── Customers ────────────────────────────────────────────────────────────────

export class Customers extends Resource {
  /** Your tenants, newest first. */
  list(params: { limit?: number; cursor?: string } = {}): CursorPagePromise<Customer> {
    return this.client.paginate<Customer>(
      { method: 'GET', path: '/v1/customers', query: { limit: params.limit, cursor: params.cursor } },
      'customers',
    );
  }

  /** Looks a customer up by **your** `external_customer_id`. */
  async get(ref: string): Promise<Customer> {
    const body = await this.client.request<{ customer: Customer }>({
      method: 'GET',
      path: `/v1/customers/${encodePath(ref)}`,
    });
    return body.customer;
  }

  async update(ref: string, params: CustomerUpdateParams): Promise<Customer> {
    const body = await this.client.request<{ customer: Customer }>({
      method: 'PATCH',
      path: `/v1/customers/${encodePath(ref)}`,
      body: params,
    });
    return body.customer;
  }
}

// ── Setup links ──────────────────────────────────────────────────────────────

export class SetupLinks extends Resource {
  /**
   * Creates a hosted onboarding link. Redirect the customer to `url`; they come
   * back at `returnUrl` with `?channels=connected&connectionId=conn_…`.
   */
  async create(params: SetupLinkCreateParams): Promise<SetupLink> {
    return this.client.request<SetupLink>({ method: 'POST', path: '/v1/setup-links', body: params });
  }

  async get(id: string): Promise<SetupLink> {
    return this.client.request<SetupLink>({ method: 'GET', path: `/v1/setup-links/${encodePath(id)}` });
  }

  async update(id: string, params: SetupLinkUpdateParams): Promise<SetupLink> {
    const body: Record<string, unknown> = { ...params };
    if (params.expiresAt !== undefined) body.expiresAt = isoOf(params.expiresAt);
    return this.client.request<SetupLink>({
      method: 'PATCH',
      path: `/v1/setup-links/${encodePath(id)}`,
      body,
    });
  }

  /** Invalidates the link. Already-completed connections are untouched. */
  async revoke(id: string): Promise<SetupLink> {
    return this.client.request<SetupLink>({ method: 'POST', path: `/v1/setup-links/${encodePath(id)}/revoke` });
  }
}

// ── Connections ──────────────────────────────────────────────────────────────

export class Connections extends Resource {
  /** Connections routed to your project. Filter by `customer` (your ref) or `channel`. */
  list(params: ConnectionListParams = {}): CursorPagePromise<Connection> {
    return this.client.paginate<Connection>(
      {
        method: 'GET',
        path: '/v1/connections',
        query: {
          customer: params.customer,
          channel: params.channel,
          status: params.status,
          limit: params.limit,
          cursor: params.cursor,
        },
      },
      'connections',
    );
  }

  async get(id: string): Promise<Connection> {
    const body = await this.client.request<ConnectionWithHealth>({
      method: 'GET',
      path: `/v1/connections/${encodePath(id)}`,
    });
    return body.connection;
  }

  /** Same as {@link get} but keeps the live provider diagnosis. */
  async retrieveWithHealth(id: string): Promise<ConnectionWithHealth> {
    return this.client.request<ConnectionWithHealth>({ method: 'GET', path: `/v1/connections/${encodePath(id)}` });
  }

  async update(id: string, params: ConnectionUpdateParams): Promise<Connection> {
    const body = await this.client.request<{ connection: Connection }>({
      method: 'PATCH',
      path: `/v1/connections/${encodePath(id)}`,
      body: params,
    });
    return body.connection;
  }

  /** Marks the connection disconnected but keeps its history. */
  async disconnect(id: string): Promise<Connection> {
    const body = await this.client.request<{ connection: Connection }>({
      method: 'POST',
      path: `/v1/connections/${encodePath(id)}/disconnect`,
    });
    return body.connection;
  }

  /** Unsubscribes at the provider and deletes the connection. Irreversible. */
  async remove(id: string): Promise<{ ok: boolean }> {
    return this.client.request<{ ok: boolean }>({
      method: 'POST',
      path: `/v1/connections/${encodePath(id)}/remove`,
    });
  }

  /** Re-subscribes the provider webhook — the fix for "connected but no events". */
  async resubscribe(id: string): Promise<Connection> {
    const body = await this.client.request<{ connection: Connection }>({
      method: 'POST',
      path: `/v1/connections/${encodePath(id)}/resubscribe`,
    });
    return body.connection;
  }

  async health(id: string): Promise<ConnectionHealth> {
    const body = await this.client.request<{ health: ConnectionHealth }>({
      method: 'POST',
      path: `/v1/connections/${encodePath(id)}/health`,
    });
    return body.health;
  }
}

// ── Contacts ─────────────────────────────────────────────────────────────────

export class Contacts extends Resource {
  list(connectionId: string, params: ContactListParams = {}): CursorPagePromise<Contact> {
    return this.client.paginate<Contact>(
      {
        method: 'GET',
        path: `/v1/connections/${encodePath(connectionId)}/contacts`,
        query: { limit: params.limit, cursor: params.cursor },
      },
      'contacts',
    );
  }

  /** Contact + its service window — check this before sending. */
  async get(connectionId: string, peerId: string): Promise<Contact> {
    const body = await this.client.request<{ contact: Contact }>({
      method: 'GET',
      path: `/v1/connections/${encodePath(connectionId)}/contacts/${encodePath(peerId)}`,
    });
    return body.contact;
  }
}

// ── Messages ─────────────────────────────────────────────────────────────────

export interface SendOptionsArg {
  /**
   * Deduplicates retries of this send for 24 h. Auto-generated when
   * `maxRetries > 0` and you omit it; pass your own to survive a process restart.
   */
  idempotencyKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export class Messages extends Resource {
  /**
   * Queues an outbound message. Returns `202` with the message in `QUEUED`
   * state; the actual send is reported later by the `message.status` event.
   *
   * @throws {WindowExpiredError} 422 when the 24 h window is closed.
   */
  async send(params: SendMessageParams, options: SendOptionsArg = {}): Promise<OutboundMessage> {
    const idempotencyKey =
      options.idempotencyKey ?? (this.client.maxRetries > 0 ? randomIdempotencyKey() : undefined);

    const request: RequestOptions = { method: 'POST', path: '/v1/messages', body: params };
    if (idempotencyKey) request.idempotencyKey = idempotencyKey;
    if (options.timeoutMs !== undefined) request.timeoutMs = options.timeoutMs;
    if (options.signal) request.signal = options.signal;

    return this.client.request<OutboundMessage>(request);
  }

  async get(id: string): Promise<OutboundMessage> {
    return this.client.request<OutboundMessage>({ method: 'GET', path: `/v1/messages/${encodePath(id)}` });
  }

  /** Unified history of a connection: inbound, echo and outbound, newest first. */
  list(connectionId: string, params: MessageListParams = {}): CursorPagePromise<Message> {
    return this.client.paginate<Message>(
      {
        method: 'GET',
        path: `/v1/connections/${encodePath(connectionId)}/messages`,
        query: {
          peerId: params.peerId,
          direction: params.direction,
          limit: params.limit,
          cursor: params.cursor,
        },
      },
      'messages',
    );
  }
}

// ── Media ────────────────────────────────────────────────────────────────────

const FILENAME_RE = /filename\*?=(?:UTF-8''|")?([^";]+)"?/i;

export class Media extends Resource {
  /**
   * Downloads an attachment. The URL in an event is **not** public: it needs
   * your API key, and the gateway may only cache the bytes for a while — store
   * anything you need to keep.
   */
  async download(id: string): Promise<MediaDownload> {
    const response = await this.client.raw({ method: 'GET', path: `/v1/media/${encodePath(id)}` });
    if (!response.ok) {
      const text = await response.text();
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      throw errorFromResponse(response.status, safeParse(text), headers);
    }

    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const disposition = response.headers.get('content-disposition') ?? '';
    const match = FILENAME_RE.exec(disposition);
    return {
      bytes,
      contentType: response.headers.get('content-type') ?? 'application/octet-stream',
      filename: match?.[1] ? decodeURIComponent(match[1]) : id,
      size: bytes.byteLength,
    };
  }
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ── Events ───────────────────────────────────────────────────────────────────

export class Events extends Resource {
  /** Your delivery log — what Channels sent you, and how it went. */
  list(params: EventListParams = {}): CursorPagePromise<EventDeliveryRecord> {
    return this.client.paginate<EventDeliveryRecord>(
      {
        method: 'GET',
        path: '/v1/events',
        query: {
          since: isoOf(params.since),
          until: isoOf(params.until),
          type: params.type,
          connectionId: params.connectionId,
          status: params.status,
          limit: params.limit,
          cursor: params.cursor,
        },
      },
      'events',
    );
  }

  /** Re-delivers a range of already-emitted events. Same `dlv_…` ids: dedupe on them. */
  async replay(params: EventReplayParams): Promise<EventReplayResult> {
    const body: Record<string, unknown> = { since: isoOf(params.since) };
    if (params.until !== undefined) body.until = isoOf(params.until);
    if (params.connectionId !== undefined) body.connectionId = params.connectionId;
    if (params.type !== undefined) body.type = params.type;
    return this.client.request<EventReplayResult>({ method: 'POST', path: '/v1/events/replay', body });
  }
}

// ── Routes ───────────────────────────────────────────────────────────────────

export class Routes extends Resource {
  /** Routes a connection to your project (debounce, per-route URL, event filter). */
  async create(params: RouteCreateParams): Promise<Route> {
    const body = await this.client.request<{ route: Route }>({
      method: 'POST',
      path: '/v1/routes',
      body: params,
    });
    return body.route;
  }

  /** Stops delivery for that connection (soft delete: history is kept). */
  async delete(connectionId: string): Promise<{ ok: boolean }> {
    return this.client.request<{ ok: boolean }>({
      method: 'DELETE',
      path: `/v1/routes/${encodePath(connectionId)}`,
    });
  }
}

// ── Webhook management ───────────────────────────────────────────────────────

export class Webhook extends Resource {
  /** Sends a signed `ping` to your webhook URL and reports what it answered. */
  async test(): Promise<WebhookTestResult> {
    return this.client.request<WebhookTestResult>({ method: 'POST', path: '/v1/webhook/test' });
  }

  /** Lifts an auto-pause and releases the deliveries queued behind it. */
  async resume(): Promise<WebhookResumeResult> {
    return this.client.request<WebhookResumeResult>({ method: 'POST', path: '/v1/webhook/resume' });
  }
}

// ── Test helpers ─────────────────────────────────────────────────────────────

export class TestResource extends Resource {
  /** Emits a synthetic event through the real delivery pipeline. */
  async trigger(params: TestTriggerParams): Promise<TestTriggerResult> {
    return this.client.request<TestTriggerResult>({ method: 'POST', path: '/v1/test/trigger', body: params });
  }
}

// ── Project ──────────────────────────────────────────────────────────────────

export async function fetchMe(client: APIClient): Promise<Me> {
  return client.request<Me>({ method: 'GET', path: '/v1/me' });
}
