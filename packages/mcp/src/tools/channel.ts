import type { RequestPlan } from '../api.js';
import type { Params, ToolDef } from '../types.js';

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

const account = (id: unknown) => `/v1/instagram/accounts/${encodeURIComponent(String(id))}`;
const waConnection = (id: unknown) => `/v1/whatsapp/connections/${encodeURIComponent(String(id))}`;

const ACCOUNT_OPS = ['list', 'get', 'health', 'refresh_token', 'resubscribe'] as const;

function instagramAccountsPlan(params: Params): RequestPlan {
  const op = str(params.op) ?? 'list';
  if (op === 'list') {
    return { method: 'GET', path: '/v1/instagram/accounts', query: { customer: str(params.customer) } };
  }
  if (!str(params.accountId)) {
    throw new Error(`instagram.accounts op "${op}" needs \`accountId\`.`);
  }
  if (op === 'get') return { method: 'GET', path: account(params.accountId) };
  if (op === 'health') return { method: 'POST', path: `${account(params.accountId)}/health` };
  if (op === 'refresh_token') return { method: 'POST', path: `${account(params.accountId)}/refresh-token` };
  if (op === 'resubscribe') return { method: 'POST', path: `${account(params.accountId)}/resubscribe` };
  throw new Error(`Unknown op "${op}". Use one of: ${ACCOUNT_OPS.join(', ')}.`);
}

function configPlan(params: Params, resource: 'ice-breakers' | 'persistent-menu'): RequestPlan {
  const op = str(params.op) ?? 'get';
  if (!str(params.accountId)) throw new Error('`accountId` is required.');
  const path = `${account(params.accountId)}/${resource}`;
  if (op === 'get') return { method: 'GET', path };
  if (op === 'set') {
    if (params.value === undefined) throw new Error('`value` is required when op is "set".');
    return { method: 'PUT', path, body: params.value };
  }
  if (op === 'delete') return { method: 'DELETE', path };
  throw new Error(`Unknown op "${op}". Use get, set or delete.`);
}

export const instagramTool: ToolDef = {
  name: 'instagram',
  title: 'Instagram',
  description:
    'Instagram-specific operations: connected accounts and their health, comments and mentions, private replies from a ' +
    'comment, ice breakers and the persistent menu. Instagram has NO templates: outside the 24h window you cannot ' +
    'write first — wait for the customer, or use messages.send with humanAgent when a real person replies.',
  actions: [
    {
      name: 'accounts',
      summary: 'Connected Instagram accounts: list, get, health, refresh_token, resubscribe',
      readOnly: false,
      params: [
        { name: 'op', type: 'string', description: 'What to do (default: list)', enum: ACCOUNT_OPS },
        { name: 'accountId', type: 'string', description: 'Connection id of the account (conn_…); required except for list' },
        { name: 'customer', type: 'string', description: 'list only: filter by external_customer_id' },
      ],
      examples: [
        { description: 'All connected accounts', params: { op: 'list' } },
        { description: 'Why did DMs stop arriving?', params: { op: 'health', accountId: 'conn_x1y2' } },
      ],
      plan: instagramAccountsPlan,
    },
    {
      name: 'comments',
      summary: 'GET /v1/instagram/accounts/:id/comments — comments, mentions and live comments',
      readOnly: true,
      params: [
        { name: 'accountId', type: 'string', required: true, description: 'Connection id of the account (conn_…)' },
        { name: 'since', type: 'string', description: 'ISO timestamp' },
        { name: 'limit', type: 'number', description: 'Page size' },
      ],
      plan: (params) => ({
        method: 'GET',
        path: `${account(params.accountId)}/comments`,
        query: { since: str(params.since), limit: params.limit as number },
      }),
    },
    {
      name: 'private_reply',
      summary: 'POST …/comments/:commentId/private-reply — open a DM from a public comment',
      readOnly: false,
      params: [
        { name: 'accountId', type: 'string', required: true, description: 'Connection id of the account (conn_…)' },
        { name: 'commentId', type: 'string', required: true, description: 'Comment id' },
        { name: 'text', type: 'string', required: true, description: 'Message body' },
      ],
      examples: [
        {
          description: 'Answer a pricing question in DM',
          params: { accountId: 'conn_x1y2', commentId: '17984', text: 'Hi! Sending you the price list here.' },
        },
      ],
      plan: (params) => ({
        method: 'POST',
        path: `${account(params.accountId)}/comments/${encodeURIComponent(String(params.commentId))}/private-reply`,
        body: { text: params.text },
      }),
      note: 'Meta allows exactly one private reply per comment, within 7 days of it.',
    },
    {
      name: 'comment_action',
      summary: 'Public reply, hide or unhide a comment',
      readOnly: false,
      params: [
        { name: 'accountId', type: 'string', required: true, description: 'Connection id of the account (conn_…)' },
        { name: 'commentId', type: 'string', required: true, description: 'Comment id' },
        { name: 'op', type: 'string', required: true, description: 'What to do', enum: ['reply', 'hide', 'unhide'] },
        { name: 'text', type: 'string', description: 'Reply body (op "reply" only)' },
      ],
      plan: (params) => {
        const op = str(params.op);
        if (op !== 'reply' && op !== 'hide' && op !== 'unhide') {
          throw new Error('`op` must be reply, hide or unhide.');
        }
        return {
          method: 'POST',
          path: `${account(params.accountId)}/comments/${encodeURIComponent(String(params.commentId))}/${op}`,
          body: op === 'reply' ? { text: params.text } : undefined,
        };
      },
    },
    {
      name: 'ice_breakers',
      summary: 'Ice breakers (the questions shown before the first message): get, set, delete',
      readOnly: false,
      params: [
        { name: 'accountId', type: 'string', required: true, description: 'Connection id of the account (conn_…)' },
        { name: 'op', type: 'string', description: 'get (default), set or delete', enum: ['get', 'set', 'delete'] },
        { name: 'value', type: 'array', description: 'op "set": e.g. [{"question":"Do you ship?","payload":"SHIPPING"}]' },
      ],
      examples: [
        {
          description: 'Publish two ice breakers',
          params: {
            accountId: 'conn_x1y2',
            op: 'set',
            value: [
              { question: 'Do you ship nationwide?', payload: 'SHIPPING' },
              { question: 'What are your hours?', payload: 'HOURS' },
            ],
          },
        },
      ],
      plan: (params) => configPlan(params, 'ice-breakers'),
      note: 'A tap on an ice breaker arrives as a `message.postback` event.',
    },
    {
      name: 'persistent_menu',
      summary: 'Persistent menu: get, set, delete',
      readOnly: false,
      params: [
        { name: 'accountId', type: 'string', required: true, description: 'Connection id of the account (conn_…)' },
        { name: 'op', type: 'string', description: 'get (default), set or delete', enum: ['get', 'set', 'delete'] },
        { name: 'value', type: 'array', description: 'op "set": e.g. [{"type":"postback","title":"Talk to a human","payload":"HUMAN"}]' },
      ],
      plan: (params) => configPlan(params, 'persistent-menu'),
    },
    {
      name: 'profile',
      summary: 'GET /v1/instagram/accounts/:id/profile',
      readOnly: true,
      params: [{ name: 'accountId', type: 'string', required: true, description: 'Connection id of the account (conn_…)' }],
      plan: (params) => ({ method: 'GET', path: `${account(params.accountId)}/profile` }),
    },
  ],
};

export const whatsappTool: ToolDef = {
  name: 'whatsapp',
  title: 'WhatsApp',
  description:
    'WhatsApp-specific operations: message templates (the only way to write outside the 24h window) and number resolution.',
  actions: [
    {
      name: 'templates',
      summary: 'Templates: examples (built-in catalogue), list (per connection), create (from an example)',
      readOnly: false,
      params: [
        { name: 'op', type: 'string', description: 'examples (default), list or create', enum: ['examples', 'list', 'create'] },
        { name: 'connectionId', type: 'string', description: 'Connection id (conn_…); required for list and create' },
        { name: 'example', type: 'string', description: 'create only: name of the built-in example, e.g. ticket_creado' },
      ],
      examples: [
        { description: 'What templates can I create out of the box?', params: { op: 'examples' } },
        { description: 'Create one', params: { op: 'create', connectionId: 'conn_wa1', example: 'ticket_creado' } },
      ],
      plan: (params) => {
        const op = str(params.op) ?? 'examples';
        if (op === 'examples') return { method: 'GET', path: '/v1/whatsapp/templates/examples' };
        if (!str(params.connectionId)) throw new Error(`whatsapp.templates op "${op}" needs \`connectionId\`.`);
        if (op === 'list') return { method: 'GET', path: `${waConnection(params.connectionId)}/templates` };
        if (op === 'create') {
          if (!str(params.example)) throw new Error('`example` is required when op is "create".');
          return { method: 'POST', path: `${waConnection(params.connectionId)}/templates`, body: { example: params.example } };
        }
        throw new Error(`Unknown op "${op}". Use examples, list or create.`);
      },
      note: 'Meta has to approve a new template; check `status` with op "list" a few minutes later.',
    },
    {
      name: 'resolve',
      summary: 'POST /v1/whatsapp/connections/:id/resolve — is that number on WhatsApp, and what is its id',
      readOnly: true,
      params: [
        { name: 'connectionId', type: 'string', required: true, description: 'Connection id (conn_…)' },
        { name: 'phone', type: 'string', description: 'Phone in E.164, e.g. +5491133334444' },
      ],
      plan: (params) => ({
        method: 'POST',
        path: `${waConnection(params.connectionId)}/resolve`,
        body: str(params.phone) ? { phone: params.phone } : {},
      }),
    },
  ],
};
