import { describe, expect, it } from 'vitest';
import { createRecordingApi, buildUrl, type RequestPlan } from '../src/api.js';
import { buildProgram } from '../src/program.js';
import { createOutput } from '../src/output.js';
import type { Context } from '../src/context.js';
import { planMessageSend } from '../src/commands/messages.js';
import { planSetupLinkCreate } from '../src/commands/setup-links.js';
import { planConnectionsList } from '../src/commands/connections.js';
import { planRouteSet } from '../src/commands/webhook.js';
import { planTrigger, planEventsReplay } from '../src/commands/events.js';
import { CliError } from '../src/errors.js';

/** Runs the real commander program with a fake API and captured stdout. */
async function run(argv: string[], responses: unknown[] = []) {
  const api = createRecordingApi(responses);
  const chunks: string[] = [];
  let json = false;
  const program = buildProgram({
    createContext: (options): Context => {
      json = Boolean(options.json);
      return {
        api,
        out: createOutput({ json, write: (text) => chunks.push(text), writeErr: (text) => chunks.push(text) }),
        json,
        profileName: options.profile ?? 'default',
        profile: {},
        baseUrl: 'https://example.test',
        apiKey: 'chk_test_key',
      };
    },
  });
  program.exitOverride();
  await program.parseAsync(['node', 'channels', ...argv]);
  return { plans: api.plans, output: chunks.join(''), json };
}

describe('plan builders', () => {
  it('messages send maps flags onto the /v1/messages body', () => {
    const plan = planMessageSend({
      connection: 'conn_1',
      to: '678901234567',
      text: 'Hola',
      mediaUrl: 'https://cdn.test/invoice.png',
      humanAgent: true,
      idempotencyKey: 'key-123',
    });
    expect(plan).toEqual<RequestPlan>({
      method: 'POST',
      path: '/v1/messages',
      body: {
        connectionId: 'conn_1',
        to: '678901234567',
        text: 'Hola',
        media: { type: 'image', url: 'https://cdn.test/invoice.png' },
        options: { humanAgent: true },
      },
      headers: { 'Idempotency-Key': 'key-123' },
    });
  });

  it('messages send refuses an empty message', () => {
    expect(() => planMessageSend({ connection: 'conn_1', to: 'x' })).toThrow(CliError);
  });

  it('setup-links create nests the customer and the theme', () => {
    const plan = planSetupLinkCreate({
      channel: 'instagram',
      customer: 'acme',
      name: 'Acme',
      returnUrl: 'https://acme.test/done',
      language: 'es',
      themePrimary: '#16a34a',
      reconnect: 'conn_old',
    });
    expect(plan.body).toEqual({
      channel: 'instagram',
      customer: { ref: 'acme', name: 'Acme' },
      returnUrl: 'https://acme.test/done',
      language: 'es',
      theme: { primary: '#16a34a' },
      reconnectConnectionId: 'conn_old',
    });
  });

  it('setup-links create rejects an unknown channel', () => {
    expect(() => planSetupLinkCreate({ channel: 'telegram', customer: 'acme' })).toThrow(/Unknown channel/);
  });

  it('routes set splits the event filter and coerces the debounce', () => {
    expect(planRouteSet({ connection: 'conn_1', debounce: '5', events: 'message.*,comment.received' }).body).toEqual({
      connectionId: 'conn_1',
      debounceSeconds: 5,
      events: ['message.*', 'comment.received'],
    });
  });

  it('trigger and replay hit the documented endpoints', () => {
    expect(planTrigger('message.received', { connection: 'conn_1' })).toEqual({
      method: 'POST',
      path: '/v1/test/events',
      body: { type: 'message.received', connectionId: 'conn_1' },
    });
    expect(planEventsReplay({ since: '2026-09-01T00:00:00Z', connection: 'conn_1' }).body).toEqual({
      since: '2026-09-01T00:00:00Z',
      connectionId: 'conn_1',
    });
  });

  it('drops empty query parameters when building the URL', () => {
    expect(buildUrl('https://example.test/', planConnectionsList({ channel: 'instagram' }))).toBe(
      'https://example.test/v1/connections?channel=instagram',
    );
  });
});

describe('argument parsing', () => {
  it('parses `messages send` end to end', async () => {
    const { plans } = await run(
      [
        'messages',
        'send',
        '--connection',
        'conn_x1',
        '--to',
        '678901234567',
        '--text',
        'Hello there',
        '--human-agent',
      ],
      [{ id: 'out_1', status: 'QUEUED' }],
    );
    expect(plans).toHaveLength(1);
    expect(plans[0]?.path).toBe('/v1/messages');
    expect(plans[0]?.body).toMatchObject({
      connectionId: 'conn_x1',
      to: '678901234567',
      text: 'Hello there',
      options: { humanAgent: true },
    });
  });

  it('parses `connections list` filters and honours --json', async () => {
    const { plans, output } = await run(
      ['--json', 'connections', 'list', '--channel', 'instagram', '--customer', 'acme'],
      [{ data: [{ id: 'conn_1', channel: 'instagram', status: 'ACTIVE' }] }],
    );
    expect(plans[0]).toMatchObject({
      method: 'GET',
      path: '/v1/connections',
      query: { channel: 'instagram', customer: 'acme' },
    });
    expect(JSON.parse(output)).toEqual({ data: [{ id: 'conn_1', channel: 'instagram', status: 'ACTIVE' }] });
  });

  it('parses `contacts get` positionals and url-encodes them', async () => {
    const { plans } = await run(['contacts', 'get', 'conn_1', '+54 9 11 3333'], [{ contact: {}, window: {} }]);
    expect(plans[0]?.path).toBe('/v1/connections/conn_1/contacts/%2B54%209%2011%203333');
  });

  it('parses `instagram comments private-reply`', async () => {
    const { plans } = await run(
      ['instagram', 'comments', 'private-reply', 'conn_ig', 'cmt_9', '--text', 'Sent you a DM'],
      [{ ok: true }],
    );
    expect(plans[0]).toMatchObject({
      method: 'POST',
      path: '/v1/instagram/accounts/conn_ig/comments/cmt_9/private-reply',
      body: { text: 'Sent you a DM' },
    });
  });

  it('exposes every documented top level command', () => {
    const program = buildProgram();
    const names = program.commands.map((command) => command.name()).sort();
    expect(names).toEqual(
      [
        'connections',
        'contacts',
        'customers',
        'docs',
        'events',
        'init',
        'instagram',
        'listen',
        'login',
        'media',
        'messages',
        'routes',
        'setup-links',
        'trigger',
        'webhook',
        'whatsapp',
        'whoami',
      ].sort(),
    );
  });
});
