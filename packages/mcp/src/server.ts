import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Api } from './api.js';
import { DOCS_BUNDLED_AT, DOC_SOURCES } from './docs.js';
import { isReadOnly, runTool, toolDescription, TOOLS } from './registry.js';

export const SERVER_NAME = 'melonhelp-channels';
export const SERVER_VERSION = '0.1.0';

export interface ServerDeps {
  api?: Api;
}

const INSTRUCTIONS = `Melonhelp Channels — one API for WhatsApp, Instagram, Slack and Email.

Twelve grouped tools instead of one per endpoint. Every tool takes { action, params }; call it with
{ "action": "help" } to get the parameters and worked examples of each action, so you never have to guess.

Suggested order of work:
  1. channels_status  — check the key and the webhook.
  2. channels_docs    — search the bundled contract before assuming an endpoint or an event name.
  3. connections.list — find the connection you need; everything else hangs off a conn_… id.
  4. contacts.get     — check the messaging window BEFORE sending; outside it, sending fails with 422 window_expired.

Two rules the platforms enforce and we cannot work around:
  - Instagram has no templates. Outside the 24h window you cannot write first.
  - The HUMAN_AGENT tag (messages.send humanAgent) is only legitimate when a real person is replying.`;

export function createServer(deps: ServerDeps = {}): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS },
  );

  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: toolDescription(tool),
        inputSchema: {
          action: z
            .string()
            .optional()
            .describe(
              `One of: ${tool.actions.map((action) => action.name).join(', ')}, help. ` +
                `Omit for "${tool.defaultAction ?? 'help'}".`,
            ),
          params: z
            .record(z.any())
            .optional()
            .describe('Parameters for the action. Use action "help" to see which ones apply.'),
        },
        annotations: {
          title: tool.title,
          readOnlyHint: isReadOnly(tool),
          destructiveHint: tool.name === 'connections',
          openWorldHint: tool.name !== 'channels_docs',
        },
      },
      async ({ action, params }) => {
        const result = await runTool(tool, { action, params }, { api: deps.api });
        return {
          content: [{ type: 'text' as const, text: result.text }],
          ...(result.isError ? { isError: true } : {}),
        };
      },
    );
  }

  for (const source of DOC_SOURCES) {
    server.registerResource(
      source.key,
      source.uri,
      {
        title: source.title,
        description: `Bundled markdown (${DOCS_BUNDLED_AT}). Search it with the channels_docs tool instead of reading it whole when you only need one section.`,
        mimeType: 'text/markdown',
      },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: 'text/markdown', text: source.markdown }],
      }),
    );
  }

  return server;
}
