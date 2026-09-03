import { describe, expect, it } from 'vitest';
import {
  actionNames,
  findTool,
  isReadOnly,
  renderHelp,
  runTool,
  toolDescription,
  TOOLS,
} from '../src/registry.js';
import { buildUrl } from '../src/api.js';
import { parseArgs, usage } from '../src/cli.js';
import { searchDocs, DOC_SOURCES } from '../src/docs.js';

const EXPECTED_TOOLS = [
  'channels_status',
  'channels_docs',
  'customers',
  'setup_links',
  'connections',
  'contacts',
  'messages',
  'events',
  'instagram',
  'whatsapp',
  'routes',
  'webhook',
];

describe('tool registry', () => {
  it('exposes exactly the documented, grouped tool set', () => {
    expect(TOOLS.map((tool) => tool.name)).toEqual(EXPECTED_TOOLS);
  });

  it('gives every tool a title, a description and at least one action', () => {
    for (const tool of TOOLS) {
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.description.length, tool.name).toBeGreaterThan(20);
      expect(tool.actions.length, tool.name).toBeGreaterThan(0);
    }
  });

  it('always offers a `help` action alongside the real ones', () => {
    for (const tool of TOOLS) {
      expect(actionNames(tool)).toContain('help');
    }
  });

  it('documents every parameter of every action', () => {
    for (const tool of TOOLS) {
      for (const action of tool.actions) {
        expect(action.summary, `${tool.name}.${action.name}`).toBeTruthy();
        for (const param of action.params) {
          expect(param.description, `${tool.name}.${action.name}.${param.name}`).toBeTruthy();
        }
        // Every action is either an API call or a local handler, never neither.
        expect(Boolean(action.plan) !== Boolean(action.handler), `${tool.name}.${action.name}`).toBe(true);
      }
    }
  });

  it('marks read-only tools correctly', () => {
    expect(isReadOnly(findTool('channels_status')!)).toBe(true);
    expect(isReadOnly(findTool('channels_docs')!)).toBe(true);
    expect(isReadOnly(findTool('customers')!)).toBe(true);
    expect(isReadOnly(findTool('contacts')!)).toBe(true);
    expect(isReadOnly(findTool('messages')!)).toBe(false);
    expect(isReadOnly(findTool('setup_links')!)).toBe(false);
    expect(isReadOnly(findTool('webhook')!)).toBe(false);
  });

  it('lists the actions in the tool description so a model sees them without calling help', () => {
    const description = toolDescription(findTool('messages')!);
    expect(description).toContain('send*');
    expect(description).toContain('list');
    expect(description).toContain('help');
  });
});

describe('help', () => {
  it('works for every tool without any network access', async () => {
    for (const tool of TOOLS) {
      const result = await runTool(tool, { action: 'help' });
      expect(result.isError, tool.name).toBeFalsy();
      expect(result.text, tool.name).toContain(`# ${tool.name}`);
      for (const action of tool.actions) {
        expect(result.text, `${tool.name}.${action.name}`).toContain(`action: "${action.name}"`);
      }
    }
  });

  it('renders params, required flags, enums and examples', () => {
    const help = renderHelp(findTool('setup_links')!, 'create');
    expect(help).toContain('channel (string, required');
    expect(help).toContain('one of: instagram | whatsapp | slack | email');
    expect(help).toContain('"customerRef": "acme"');
    expect(help).not.toContain('action: "revoke"');
  });

  it('is what you get when the action is omitted and there is no default', async () => {
    const result = await runTool(findTool('messages')!, {});
    expect(result.text).toContain('# messages');
  });

  it('reports unknown actions with the list of valid ones', async () => {
    const result = await runTool(findTool('connections')!, { action: 'explode' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Unknown action "explode"');
    expect(result.text).toContain('disconnect');
  });

  it('reports missing required params before touching the network', async () => {
    const result = await runTool(findTool('messages')!, { action: 'send', params: { connectionId: 'conn_1' } });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('Missing required param(s) for messages.send: to');
  });

  it('refuses to call the API when no key is configured', async () => {
    const result = await runTool(findTool('customers')!, { action: 'list' });
    expect(result.isError).toBe(true);
    expect(result.text).toContain('CHANNELS_API_KEY');
  });
});

describe('actions against a fake API', () => {
  const fakeApi = (capture: unknown[]) => ({
    baseUrl: 'https://example.test',
    async request<T>(plan: unknown): Promise<T> {
      capture.push(plan);
      return { ok: true } as T;
    },
  });

  it('maps messages.send onto POST /v1/messages', async () => {
    const plans: any[] = [];
    const result = await runTool(
      findTool('messages')!,
      {
        action: 'send',
        params: {
          connectionId: 'conn_1',
          to: '678901234567',
          text: 'Hola',
          humanAgent: true,
          idempotencyKey: 'k1',
        },
      },
      { api: fakeApi(plans) },
    );
    expect(result.isError).toBeFalsy();
    expect(plans[0]).toEqual({
      method: 'POST',
      path: '/v1/messages',
      body: { connectionId: 'conn_1', to: '678901234567', text: 'Hola', options: { humanAgent: true } },
      headers: { 'Idempotency-Key': 'k1' },
    });
    expect(result.text).toContain('Note:');
  });

  it('routes instagram.accounts through its `op` parameter', async () => {
    const plans: any[] = [];
    await runTool(findTool('instagram')!, { action: 'accounts', params: { op: 'list' } }, { api: fakeApi(plans) });
    await runTool(
      findTool('instagram')!,
      { action: 'accounts', params: { op: 'refresh_token', accountId: 'conn_ig' } },
      { api: fakeApi(plans) },
    );
    expect(plans[0]).toMatchObject({ method: 'GET', path: '/v1/instagram/accounts' });
    expect(plans[1]).toMatchObject({ method: 'POST', path: '/v1/instagram/accounts/conn_ig/refresh-token' });
  });

  it('turns an op that needs an id but has none into a readable error', async () => {
    const result = await runTool(
      findTool('whatsapp')!,
      { action: 'templates', params: { op: 'list' } },
      { api: fakeApi([]) },
    );
    expect(result.isError).toBe(true);
    expect(result.text).toContain('needs `connectionId`');
  });

  it('drops empty query params when building URLs', () => {
    expect(
      buildUrl('https://example.test', {
        method: 'GET',
        path: '/v1/connections',
        query: { channel: 'instagram', customer: undefined, limit: '' },
      }),
    ).toBe('https://example.test/v1/connections?channel=instagram');
  });
});

describe('bundled docs', () => {
  it('bundles both documents', () => {
    expect(DOC_SOURCES.map((source) => source.uri)).toEqual([
      'channels://docs/contract',
      'channels://docs/instagram',
    ]);
    for (const source of DOC_SOURCES) {
      expect(source.markdown.length, source.key).toBeGreaterThan(500);
    }
  });

  it('finds the window rules by keyword, offline', async () => {
    const hits = searchDocs('window expired');
    expect(hits.length).toBeGreaterThan(0);
    const result = await runTool(findTool('channels_docs')!, {
      action: 'search',
      params: { query: 'webhook signature' },
    });
    expect(result.isError).toBeFalsy();
    expect(result.text.toLowerCase()).toContain('webhook');
  });

  it('defaults to `search` when the action is omitted', async () => {
    const result = await runTool(findTool('channels_docs')!, { params: { query: 'setup link' } });
    expect(result.text).not.toContain('# channels_docs —');
  });
});

describe('cli', () => {
  it('defaults to stdio and parses the HTTP flags', () => {
    expect(parseArgs([]).http).toBe(false);
    const options = parseArgs(['--http', '--port', '9000', '--host', '0.0.0.0', '--api-key', 'chk_x']);
    expect(options).toMatchObject({ http: true, port: 9000, host: '0.0.0.0', apiKey: 'chk_x' });
  });

  it('rejects unknown flags', () => {
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown flag/);
  });

  it('prints a usage banner that names every tool', () => {
    const text = usage();
    for (const tool of TOOLS) expect(text).toContain(tool.name);
  });
});
