import type { ToolDef } from '../types.js';
import { DOC_SOURCES, getDoc, listSections, renderHits, searchDocs } from '../docs.js';

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

export const CHANNEL_NAMES = ['instagram', 'whatsapp', 'slack', 'email'] as const;

export const statusTool: ToolDef = {
  name: 'channels_status',
  title: 'Channels status',
  description:
    'Who am I talking to: project, monthly usage and webhook status (URL, paused or not). ' +
    'Start here when you do not know whether the API key works.',
  defaultAction: 'get',
  actions: [
    {
      name: 'get',
      summary: 'GET /v1/me — project, usage and webhook status',
      readOnly: true,
      params: [],
      examples: [{ description: 'Check the credentials and the webhook', params: {} }],
      plan: () => ({ method: 'GET', path: '/v1/me' }),
    },
  ],
};

export const docsTool: ToolDef = {
  name: 'channels_docs',
  title: 'Channels documentation',
  description:
    'Search the bundled Melonhelp Channels documentation (the public contract and the Instagram guide). ' +
    'Answers offline — no network, no API key. Use it before guessing an endpoint, an event name or a payload shape.',
  defaultAction: 'search',
  actions: [
    {
      name: 'search',
      summary: 'Keyword search across the bundled docs',
      readOnly: true,
      params: [
        { name: 'query', type: 'string', required: true, description: 'Keywords, e.g. "window_expired" or "setup link theme"' },
        { name: 'doc', type: 'string', description: 'Restrict to one document', enum: ['contract', 'instagram'] },
        { name: 'limit', type: 'number', description: 'How many sections to return (default 4)' },
      ],
      examples: [
        { description: 'What happens when the 24h window closes', params: { query: 'window expired human agent' } },
        { description: 'Webhook signature details', params: { query: 'webhook signature standard webhooks', doc: 'contract' } },
      ],
      handler: (params) => {
        const query = str(params.query);
        if (!query) return 'Pass `query` with the keywords to look for.';
        const hits = searchDocs(query, {
          limit: typeof params.limit === 'number' ? params.limit : 4,
          doc: params.doc === 'contract' || params.doc === 'instagram' ? params.doc : undefined,
        });
        return renderHits(hits);
      },
    },
    {
      name: 'get',
      summary: 'Read a whole document, or one section of it',
      readOnly: true,
      params: [
        { name: 'doc', type: 'string', required: true, description: 'Document key', enum: ['contract', 'instagram'] },
        { name: 'section', type: 'string', description: 'Heading to return instead of the whole document' },
      ],
      examples: [{ description: 'Read the contract', params: { doc: 'contract' } }],
      handler: (params) => {
        const doc = getDoc(String(params.doc ?? ''));
        if (!doc) {
          return `Unknown document. Available: ${DOC_SOURCES.map((source) => source.key).join(', ')}.`;
        }
        const section = str(params.section);
        if (!section) return doc.markdown;
        const hits = searchDocs(section, { doc: doc.key, limit: 2 });
        return renderHits(hits, 8000);
      },
    },
    {
      name: 'list',
      summary: 'List every section heading, so you can ask for one by name',
      readOnly: true,
      params: [{ name: 'doc', type: 'string', description: 'Restrict to one document', enum: ['contract', 'instagram'] }],
      handler: (params) => {
        const doc = params.doc === 'contract' || params.doc === 'instagram' ? params.doc : undefined;
        return listSections(doc)
          .map((section) => `${'  '.repeat(Math.max(0, section.level - 1))}- [${section.doc}] ${section.heading}`)
          .join('\n');
      },
    },
  ],
};

export const customersTool: ToolDef = {
  name: 'customers',
  title: 'Customers',
  description:
    'The end tenants of this project. `ref` is your own external_customer_id — the value you passed when creating the setup link.',
  actions: [
    {
      name: 'list',
      summary: 'GET /v1/customers',
      readOnly: true,
      params: [
        { name: 'limit', type: 'number', description: 'Page size' },
        { name: 'cursor', type: 'string', description: 'Pagination cursor from a previous page' },
      ],
      examples: [{ description: 'First page of customers', params: { limit: 20 } }],
      plan: (params) => ({
        method: 'GET',
        path: '/v1/customers',
        query: { limit: params.limit as number, cursor: str(params.cursor) },
      }),
    },
    {
      name: 'get',
      summary: 'GET /v1/customers/:ref',
      readOnly: true,
      params: [{ name: 'ref', type: 'string', required: true, description: 'Your external_customer_id' }],
      examples: [{ description: 'Look up one customer', params: { ref: 'acme' } }],
      plan: (params) => ({ method: 'GET', path: `/v1/customers/${encodeURIComponent(String(params.ref))}` }),
    },
  ],
};

export const setupLinksTool: ToolDef = {
  name: 'setup_links',
  title: 'Setup links',
  description:
    'Hosted connect links. You create one per customer and channel, send the URL to your customer, and they authorise ' +
    'the account themselves — no credentials ever pass through you. Use `reconnectConnectionId` when a token expired.',
  actions: [
    {
      name: 'create',
      summary: 'POST /v1/setup-links — returns the URL to send to the customer',
      readOnly: false,
      params: [
        { name: 'channel', type: 'string', required: true, description: 'Channel to connect', enum: CHANNEL_NAMES },
        { name: 'customerRef', type: 'string', required: true, description: 'Your external_customer_id for this customer' },
        { name: 'customerName', type: 'string', description: 'Human name shown in the hosted flow' },
        { name: 'returnUrl', type: 'string', description: 'Where the customer lands on success' },
        { name: 'failureUrl', type: 'string', description: 'Where the customer lands on failure' },
        { name: 'language', type: 'string', description: 'UI language of the flow, e.g. "es"' },
        { name: 'themePrimary', type: 'string', description: 'Brand colour, e.g. "#16a34a"' },
        { name: 'reconnectConnectionId', type: 'string', description: 'Reconnect this existing connection instead of creating one' },
        { name: 'connectionTypes', type: 'array', description: 'WhatsApp only: ["coexistence"] or ["dedicated"]' },
      ],
      examples: [
        {
          description: 'Instagram link for the customer "acme", in Spanish',
          params: { channel: 'instagram', customerRef: 'acme', customerName: 'Acme', language: 'es' },
        },
        {
          description: 'Reconnect an expired Instagram token',
          params: { channel: 'instagram', customerRef: 'acme', reconnectConnectionId: 'conn_x1y2' },
        },
      ],
      plan: (params) => {
        const body: Record<string, unknown> = {
          channel: params.channel,
          customer: {
            ref: params.customerRef,
            ...(str(params.customerName) ? { name: params.customerName } : {}),
          },
        };
        if (str(params.returnUrl)) body.returnUrl = params.returnUrl;
        if (str(params.failureUrl)) body.failureUrl = params.failureUrl;
        if (str(params.language)) body.language = params.language;
        if (str(params.themePrimary)) body.theme = { primary: params.themePrimary };
        if (str(params.reconnectConnectionId)) body.reconnectConnectionId = params.reconnectConnectionId;
        if (Array.isArray(params.connectionTypes)) body.options = { connectionTypes: params.connectionTypes };
        return { method: 'POST', path: '/v1/setup-links', body };
      },
      note: 'Send the returned `url` to the customer. Links expire — check `expiresAt`.',
    },
    {
      name: 'get',
      summary: 'GET /v1/setup-links/:id — did the customer finish?',
      readOnly: true,
      params: [{ name: 'id', type: 'string', required: true, description: 'Setup link id (setup_…)' }],
      plan: (params) => ({ method: 'GET', path: `/v1/setup-links/${encodeURIComponent(String(params.id))}` }),
    },
    {
      name: 'revoke',
      summary: 'POST /v1/setup-links/:id/revoke',
      readOnly: false,
      params: [{ name: 'id', type: 'string', required: true, description: 'Setup link id (setup_…)' }],
      plan: (params) => ({ method: 'POST', path: `/v1/setup-links/${encodeURIComponent(String(params.id))}/revoke` }),
    },
  ],
};

export const connectionsTool: ToolDef = {
  name: 'connections',
  title: 'Connections',
  description:
    'A connection is one connected account: an Instagram account, a WhatsApp number, a Slack workspace or an email address. ' +
    'Every message and event belongs to one.',
  actions: [
    {
      name: 'list',
      summary: 'GET /v1/connections',
      readOnly: true,
      params: [
        { name: 'channel', type: 'string', description: 'Filter by channel', enum: CHANNEL_NAMES },
        { name: 'customer', type: 'string', description: 'Filter by external_customer_id' },
        { name: 'limit', type: 'number', description: 'Page size' },
        { name: 'cursor', type: 'string', description: 'Pagination cursor' },
      ],
      examples: [{ description: 'Instagram connections of one customer', params: { channel: 'instagram', customer: 'acme' } }],
      plan: (params) => ({
        method: 'GET',
        path: '/v1/connections',
        query: {
          channel: str(params.channel),
          customer: str(params.customer),
          limit: params.limit as number,
          cursor: str(params.cursor),
        },
      }),
    },
    {
      name: 'get',
      summary: 'GET /v1/connections/:id',
      readOnly: true,
      params: [{ name: 'id', type: 'string', required: true, description: 'Connection id (conn_…)' }],
      plan: (params) => ({ method: 'GET', path: `/v1/connections/${encodeURIComponent(String(params.id))}` }),
    },
    {
      name: 'health',
      summary: 'POST /v1/connections/:id/health — live diagnosis (token expiry, provider subscription)',
      readOnly: true,
      params: [{ name: 'id', type: 'string', required: true, description: 'Connection id (conn_…)' }],
      examples: [{ description: 'The customer says messages stopped arriving', params: { id: 'conn_x1y2' } }],
      plan: (params) => ({ method: 'POST', path: `/v1/connections/${encodeURIComponent(String(params.id))}/health` }),
    },
    {
      name: 'resubscribe',
      summary: 'POST /v1/connections/:id/resubscribe — re-subscribe the account to our webhook at the provider',
      readOnly: false,
      params: [{ name: 'id', type: 'string', required: true, description: 'Connection id (conn_…)' }],
      plan: (params) => ({ method: 'POST', path: `/v1/connections/${encodeURIComponent(String(params.id))}/resubscribe` }),
    },
    {
      name: 'disconnect',
      summary: 'POST /v1/connections/:id/disconnect — stop the connection but keep its history',
      readOnly: false,
      params: [{ name: 'id', type: 'string', required: true, description: 'Connection id (conn_…)' }],
      plan: (params) => ({ method: 'POST', path: `/v1/connections/${encodeURIComponent(String(params.id))}/disconnect` }),
    },
    {
      name: 'remove',
      summary: 'POST /v1/connections/:id/remove — unsubscribe at the provider and delete the connection',
      readOnly: false,
      params: [{ name: 'id', type: 'string', required: true, description: 'Connection id (conn_…)' }],
      plan: (params) => ({ method: 'POST', path: `/v1/connections/${encodeURIComponent(String(params.id))}/remove` }),
      note: 'Destructive: the customer has to go through a setup link again.',
    },
  ],
};

export const contactsTool: ToolDef = {
  name: 'contacts',
  title: 'Contacts',
  description:
    'People who have written to a connection, each with its messaging window. ' +
    'Check the window before sending: `state` is "open", "human_agent" or "closed".',
  actions: [
    {
      name: 'list',
      summary: 'GET /v1/connections/:id/contacts',
      readOnly: true,
      params: [
        { name: 'connectionId', type: 'string', required: true, description: 'Connection id (conn_…)' },
        { name: 'limit', type: 'number', description: 'Page size' },
        { name: 'cursor', type: 'string', description: 'Pagination cursor' },
      ],
      plan: (params) => ({
        method: 'GET',
        path: `/v1/connections/${encodeURIComponent(String(params.connectionId))}/contacts`,
        query: { limit: params.limit as number, cursor: str(params.cursor) },
      }),
    },
    {
      name: 'get',
      summary: 'GET /v1/connections/:id/contacts/:peerId — contact plus window state',
      readOnly: true,
      params: [
        { name: 'connectionId', type: 'string', required: true, description: 'Connection id (conn_…)' },
        { name: 'peerId', type: 'string', required: true, description: 'Provider id of the person (IGSID, E.164 number, Slack user…)' },
      ],
      examples: [{ description: 'Can I reply to this person right now?', params: { connectionId: 'conn_x1y2', peerId: '6789012345678901' } }],
      plan: (params) => ({
        method: 'GET',
        path: `/v1/connections/${encodeURIComponent(String(params.connectionId))}/contacts/${encodeURIComponent(String(params.peerId))}`,
      }),
    },
  ],
};

export const messagesTool: ToolDef = {
  name: 'messages',
  title: 'Messages',
  description:
    'Send and inspect messages. Sending returns 202 with a queued id; the real outcome arrives later as a ' +
    '`message.status` event. Outside the 24h window you get 422 window_expired.',
  actions: [
    {
      name: 'send',
      summary: 'POST /v1/messages',
      readOnly: false,
      params: [
        { name: 'connectionId', type: 'string', required: true, description: 'Connection id (conn_…)' },
        { name: 'to', type: 'string', required: true, description: 'Peer id on the provider' },
        { name: 'text', type: 'string', description: 'Message body' },
        { name: 'mediaUrl', type: 'string', description: 'Public URL of an attachment the provider will fetch' },
        { name: 'mediaType', type: 'string', description: 'Attachment type', enum: ['image', 'video', 'audio', 'file'] },
        {
          name: 'humanAgent',
          type: 'boolean',
          description: 'Use the HUMAN_AGENT tag (7-day window). ONLY when a real person is writing — bots using it get the app banned.',
        },
        { name: 'replyTo', type: 'string', description: 'Provider message id being replied to' },
        { name: 'idempotencyKey', type: 'string', description: 'Idempotency-Key header, so a retry cannot double-send' },
      ],
      examples: [
        { description: 'Plain reply', params: { connectionId: 'conn_x1y2', to: '6789012345678901', text: 'On its way!' } },
        {
          description: 'Attachment by URL',
          params: { connectionId: 'conn_x1y2', to: '6789012345678901', mediaUrl: 'https://cdn.example.com/invoice.png' },
        },
      ],
      plan: (params) => {
        const body: Record<string, unknown> = {
          connectionId: params.connectionId,
          to: params.to,
        };
        if (str(params.text)) body.text = params.text;
        if (str(params.mediaUrl)) {
          body.media = { type: str(params.mediaType) ?? guessMediaType(String(params.mediaUrl)), url: params.mediaUrl };
        }
        const options: Record<string, unknown> = {};
        if (params.humanAgent === true) options.humanAgent = true;
        if (str(params.replyTo)) options.replyTo = params.replyTo;
        if (Object.keys(options).length > 0) body.options = options;
        return {
          method: 'POST',
          path: '/v1/messages',
          body,
          headers: str(params.idempotencyKey) ? { 'Idempotency-Key': String(params.idempotencyKey) } : undefined,
        };
      },
      note: 'Accepted (202) only means queued. Watch for the `message.status` event to know whether it was sent.',
    },
    {
      name: 'list',
      summary: 'GET /v1/connections/:id/messages',
      readOnly: true,
      params: [
        { name: 'connectionId', type: 'string', required: true, description: 'Connection id (conn_…)' },
        { name: 'peerId', type: 'string', description: 'Only the thread with this person' },
        { name: 'limit', type: 'number', description: 'Page size' },
        { name: 'cursor', type: 'string', description: 'Pagination cursor' },
      ],
      plan: (params) => ({
        method: 'GET',
        path: `/v1/connections/${encodeURIComponent(String(params.connectionId))}/messages`,
        query: { peerId: str(params.peerId), limit: params.limit as number, cursor: str(params.cursor) },
      }),
    },
    {
      name: 'get',
      summary: 'GET /v1/messages/:id',
      readOnly: true,
      params: [{ name: 'id', type: 'string', required: true, description: 'msg_… (inbound) or out_… (outbound)' }],
      plan: (params) => ({ method: 'GET', path: `/v1/messages/${encodeURIComponent(String(params.id))}` }),
    },
  ],
};

export const eventsTool: ToolDef = {
  name: 'events',
  title: 'Events',
  description:
    'Event deliveries: audit what we sent to your webhook, replay a range, or fire a test event. ' +
    'Every delivery carries a `dlv_…` id you should treat as the idempotency key.',
  actions: [
    {
      name: 'list',
      summary: 'GET /v1/events',
      readOnly: true,
      params: [
        { name: 'type', type: 'string', description: 'Event type, e.g. message.received' },
        { name: 'since', type: 'string', description: 'ISO timestamp' },
        { name: 'connectionId', type: 'string', description: 'Only events of this connection' },
        { name: 'limit', type: 'number', description: 'Page size' },
        { name: 'cursor', type: 'string', description: 'Pagination cursor' },
      ],
      examples: [{ description: 'Did anything arrive in the last hour?', params: { since: '2026-09-03T11:00:00Z', limit: 20 } }],
      plan: (params) => ({
        method: 'GET',
        path: '/v1/events',
        query: {
          type: str(params.type),
          since: str(params.since),
          connectionId: str(params.connectionId),
          limit: params.limit as number,
          cursor: str(params.cursor),
        },
      }),
    },
    {
      name: 'replay',
      summary: 'POST /v1/events/replay — re-deliver stored events to the project webhook URL',
      readOnly: false,
      params: [
        { name: 'since', type: 'string', required: true, description: 'ISO timestamp, start of the range' },
        { name: 'until', type: 'string', description: 'ISO timestamp, end of the range' },
        { name: 'connectionId', type: 'string', description: 'Only this connection' },
        { name: 'type', type: 'string', description: 'Only this event type' },
      ],
      plan: (params) => {
        const body: Record<string, unknown> = { since: params.since };
        if (str(params.until)) body.until = params.until;
        if (str(params.connectionId)) body.connectionId = params.connectionId;
        if (str(params.type)) body.type = params.type;
        return { method: 'POST', path: '/v1/events/replay', body };
      },
      note: 'Your endpoint will receive these again — make sure it is idempotent on `webhook-id`.',
    },
    {
      name: 'trigger',
      summary: 'POST /v1/test/events — emit a test event through the normal delivery path',
      readOnly: false,
      params: [
        { name: 'type', type: 'string', required: true, description: 'ping, message.received, message.status, comment.received…' },
        { name: 'connectionId', type: 'string', description: 'Attribute the event to this connection' },
        { name: 'data', type: 'object', description: 'Override the event data' },
      ],
      examples: [{ description: 'Smoke test the customer integration', params: { type: 'ping' } }],
      plan: (params) => {
        const body: Record<string, unknown> = { type: params.type };
        if (str(params.connectionId)) body.connectionId = params.connectionId;
        if (params.data !== undefined) body.data = params.data;
        return { method: 'POST', path: '/v1/test/events', body };
      },
    },
  ],
};

export const routesTool: ToolDef = {
  name: 'routes',
  title: 'Routes',
  description:
    'Per-connection delivery settings: debounce (group a burst of messages into one delivery), an event filter, ' +
    'and an optional webhook URL override.',
  actions: [
    {
      name: 'set',
      summary: 'POST /v1/routes',
      readOnly: false,
      params: [
        { name: 'connectionId', type: 'string', required: true, description: 'Connection id (conn_…)' },
        { name: 'debounceSeconds', type: 'number', description: 'Group inbound bursts for N seconds (0 disables)' },
        { name: 'events', type: 'array', description: 'Filter, e.g. ["message.*","comment.received"]. Empty array = everything.' },
        { name: 'webhookUrl', type: 'string', description: 'Deliver this connection somewhere else' },
      ],
      examples: [
        { description: 'Only message events, debounced 5s', params: { connectionId: 'conn_x1y2', debounceSeconds: 5, events: ['message.*'] } },
      ],
      plan: (params) => {
        const body: Record<string, unknown> = { connectionId: params.connectionId };
        if (typeof params.debounceSeconds === 'number') body.debounceSeconds = params.debounceSeconds;
        if (Array.isArray(params.events)) body.events = params.events;
        if (str(params.webhookUrl)) body.webhookUrl = params.webhookUrl;
        return { method: 'POST', path: '/v1/routes', body };
      },
    },
    {
      name: 'delete',
      summary: 'DELETE /v1/routes/:connectionId — back to the project defaults',
      readOnly: false,
      params: [{ name: 'connectionId', type: 'string', required: true, description: 'Connection id (conn_…)' }],
      plan: (params) => ({
        method: 'DELETE',
        path: `/v1/routes/${encodeURIComponent(String(params.connectionId))}`,
      }),
    },
  ],
};

export const webhookTool: ToolDef = {
  name: 'webhook',
  title: 'Webhook endpoint',
  description:
    'The project webhook endpoint. Deliveries auto-pause after repeated failures; `resume` restarts them and ' +
    'flushes what was queued while paused.',
  actions: [
    {
      name: 'test',
      summary: 'POST /v1/webhook/test — send a signed `ping` and report the status code',
      readOnly: false,
      params: [],
      examples: [{ description: 'Is the customer endpoint verifying signatures correctly?', params: {} }],
      plan: () => ({ method: 'POST', path: '/v1/webhook/test' }),
    },
    {
      name: 'resume',
      summary: 'POST /v1/webhook/resume — resume after an auto-pause',
      readOnly: false,
      params: [],
      plan: () => ({ method: 'POST', path: '/v1/webhook/resume' }),
    },
  ],
};

function guessMediaType(url: string): 'image' | 'video' | 'audio' | 'file' {
  const ext = ((url.split('?')[0] ?? url).split('.').pop() ?? '').toLowerCase();
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic'].includes(ext)) return 'image';
  if (['mp4', 'mov', 'webm', 'mkv', 'avi', '3gp'].includes(ext)) return 'video';
  if (['mp3', 'ogg', 'oga', 'wav', 'm4a', 'aac', 'amr'].includes(ext)) return 'audio';
  return 'file';
}
