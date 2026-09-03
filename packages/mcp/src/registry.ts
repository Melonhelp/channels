import { ChannelsApiError, type Api } from './api.js';
import {
  connectionsTool,
  contactsTool,
  customersTool,
  docsTool,
  eventsTool,
  messagesTool,
  routesTool,
  setupLinksTool,
  statusTool,
  webhookTool,
} from './tools/core.js';
import { instagramTool, whatsappTool } from './tools/channel.js';
import type { ActionDef, Params, ToolDef, ToolResult } from './types.js';

export const HELP_ACTION = 'help';

/**
 * Few, grouped tools instead of one per endpoint — the Kapso/Stripe shape. Every tool takes
 * `{ action, params }` and answers `action: "help"` with its own schema, so a model can
 * discover the parameters without us spending context on 60 tool definitions.
 */
export const TOOLS: ToolDef[] = [
  statusTool,
  docsTool,
  customersTool,
  setupLinksTool,
  connectionsTool,
  contactsTool,
  messagesTool,
  eventsTool,
  instagramTool,
  whatsappTool,
  routesTool,
  webhookTool,
];

export function findTool(name: string): ToolDef | undefined {
  return TOOLS.find((tool) => tool.name === name);
}

export function findAction(tool: ToolDef, action: string): ActionDef | undefined {
  return tool.actions.find((candidate) => candidate.name === action);
}

/** A tool is read-only only when none of its actions changes anything. */
export function isReadOnly(tool: ToolDef): boolean {
  return tool.actions.every((action) => action.readOnly);
}

export function actionNames(tool: ToolDef): string[] {
  return [...tool.actions.map((action) => action.name), HELP_ACTION];
}

/** One-line summary used as the MCP tool description, so the action list is always visible. */
export function toolDescription(tool: ToolDef): string {
  const actions = tool.actions
    .map((action) => `${action.name}${action.readOnly ? '' : '*'}`)
    .join(', ');
  return `${tool.description}\n\nActions: ${actions}, help. (* = writes)\nCall with { "action": "help" } to get the parameters and examples of every action.`;
}

function renderParam(param: ActionDef['params'][number]): string {
  const flags = [param.required ? 'required' : 'optional'];
  if (param.enum) flags.push(`one of: ${param.enum.join(' | ')}`);
  return `  - ${param.name} (${param.type}, ${flags.join('; ')}) — ${param.description}`;
}

export function renderHelp(tool: ToolDef, only?: string): string {
  const actions = only ? tool.actions.filter((action) => action.name === only) : tool.actions;
  const lines: string[] = [`# ${tool.name} — ${tool.title}`, '', tool.description, ''];
  if (tool.defaultAction) {
    lines.push(`Default action when \`action\` is omitted: \`${tool.defaultAction}\`.`, '');
  }
  for (const action of actions) {
    lines.push(`## action: "${action.name}" ${action.readOnly ? '(read-only)' : '(writes)'}`);
    lines.push(action.summary);
    if (action.params.length === 0) {
      lines.push('', 'No parameters.');
    } else {
      lines.push('', 'Params:');
      lines.push(...action.params.map(renderParam));
    }
    if (action.note) lines.push('', `Note: ${action.note}`);
    for (const example of action.examples ?? []) {
      lines.push(
        '',
        `Example — ${example.description}:`,
        '```json',
        JSON.stringify({ action: action.name, params: example.params }, null, 2),
        '```',
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

export interface RunInput {
  action?: string;
  params?: Params;
}

export interface RunDeps {
  api?: Api;
}

function missingParams(action: ActionDef, params: Params): string[] {
  return action.params
    .filter((param) => param.required)
    .filter((param) => params[param.name] === undefined || params[param.name] === '')
    .map((param) => param.name);
}

function stringifyResult(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '{ "ok": true }';
  return JSON.stringify(value, null, 2);
}

/**
 * Executes one `{ action, params }` call. Pure with respect to the network: without
 * `deps.api` only `help` and the docs actions work, which is exactly what the tests use.
 */
export async function runTool(tool: ToolDef, input: RunInput, deps: RunDeps = {}): Promise<ToolResult> {
  const params = input.params ?? {};
  const requested = input.action?.trim() || tool.defaultAction || HELP_ACTION;

  if (requested === HELP_ACTION) {
    return { text: renderHelp(tool, typeof params.action === 'string' ? params.action : undefined) };
  }

  const action = findAction(tool, requested);
  if (!action) {
    return {
      isError: true,
      text: `Unknown action "${requested}" for tool "${tool.name}". Available: ${actionNames(tool).join(', ')}.\n\n${renderHelp(tool)}`,
    };
  }

  const missing = missingParams(action, params);
  if (missing.length > 0) {
    return {
      isError: true,
      text: `Missing required param(s) for ${tool.name}.${action.name}: ${missing.join(', ')}.\n\n${renderHelp(tool, action.name)}`,
    };
  }

  try {
    if (action.handler) {
      const result = await action.handler(params, { api: deps.api as Api });
      return { text: stringifyResult(result) };
    }
    if (!action.plan) {
      return { isError: true, text: `Action ${tool.name}.${action.name} has no implementation.` };
    }
    if (!deps.api) {
      return {
        isError: true,
        text: 'No API client is configured. Set CHANNELS_API_KEY for this MCP server (or send a bearer token in HTTP mode).',
      };
    }
    const plan = action.plan(params);
    const body = await deps.api.request(plan);
    const text = stringifyResult(body);
    return { text: action.note ? `${text}\n\nNote: ${action.note}` : text };
  } catch (cause) {
    if (cause instanceof ChannelsApiError) {
      const hint = hintForSlug(cause.slug);
      const detail =
        cause.detail === undefined || cause.detail === null
          ? ''
          : `\ndetail: ${typeof cause.detail === 'string' ? cause.detail : JSON.stringify(cause.detail)}`;
      return {
        isError: true,
        text: `Channels API error ${cause.status} ${cause.slug}${detail}${hint ? `\n\n${hint}` : ''}`,
      };
    }
    return { isError: true, text: `${(cause as Error).message}` };
  }
}

const HINTS: Record<string, string> = {
  unauthenticated: 'No API key reached the gateway. Set CHANNELS_API_KEY for this server.',
  invalid_api_key: 'That API key does not exist or was revoked.',
  missing_api_key: 'Set CHANNELS_API_KEY for this MCP server, or pass a bearer token in HTTP mode.',
  connection_not_found: 'No connection with that id is routed to this project — try connections.list first.',
  contact_not_found: 'That peer has never written to this connection, so there is no window yet.',
  connection_not_active: 'The connection is EXPIRED or DISCONNECTED — create a setup link with reconnectConnectionId.',
  window_expired:
    'The 24h window is closed. WhatsApp: send an approved template. Instagram: you cannot write first — wait for the customer, or set humanAgent when a real person is replying (extends to 7 days).',
  instagram_token_invalid: 'Meta revoked the token; send the customer a reconnect setup link.',
  invalid_input: 'The body failed validation — `detail` lists the offending fields.',
  link_expired: 'That setup link expired; create a new one.',
  already_used: 'That setup link was already completed; create a new one.',
  webhook_paused: 'Deliveries are paused after repeated failures — call webhook.resume once the endpoint is fixed.',
};

export function hintForSlug(slug: string): string | undefined {
  return HINTS[slug];
}
