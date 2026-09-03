import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createApi, DEFAULT_BASE_URL } from './api.js';
import { startHttpServer } from './http.js';
import { TOOLS } from './registry.js';
import { createServer, SERVER_VERSION } from './server.js';

export interface CliOptions {
  http: boolean;
  port: number;
  host: string;
  apiKey?: string;
  baseUrl?: string;
  help: boolean;
  version: boolean;
}

export function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    http: false,
    port: Number(process.env.PORT ?? 8765),
    host: process.env.HOST ?? '127.0.0.1',
    apiKey: process.env.CHANNELS_API_KEY,
    baseUrl: process.env.CHANNELS_API_URL,
    help: false,
    version: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => argv[++index];
    switch (arg) {
      case '--http':
        options.http = true;
        break;
      case '--stdio':
        options.http = false;
        break;
      case '--port':
        options.port = Number(next());
        break;
      case '--host':
        options.host = String(next());
        break;
      case '--api-key':
        options.apiKey = String(next());
        break;
      case '--base-url':
        options.baseUrl = String(next());
        break;
      case '-h':
      case '--help':
        options.help = true;
        break;
      case '-v':
      case '--version':
        options.version = true;
        break;
      default:
        if (arg && arg.startsWith('-')) {
          throw new Error(`Unknown flag "${arg}". Run with --help.`);
        }
    }
  }

  return options;
}

export function usage(): string {
  return `channels-mcp ${SERVER_VERSION} — MCP server for Melonhelp Channels

Usage:
  channels-mcp [--http] [--port 8765] [--host 127.0.0.1] [--api-key chk_…] [--base-url <url>]

Transports:
  (default)          stdio — what Claude Desktop, Claude Code and Cursor use
  --http             Streamable HTTP on http://<host>:<port>/mcp (stateless).
                     The API key comes from the client's Authorization: Bearer header,
                     falling back to CHANNELS_API_KEY.

Options:
  --port <n>         HTTP port (default 8765, or $PORT)
  --host <host>      HTTP bind address (default 127.0.0.1, or $HOST)
  --api-key <key>    Project API key (default $CHANNELS_API_KEY)
  --base-url <url>   Gateway base URL (default $CHANNELS_API_URL, else ${DEFAULT_BASE_URL})
  -h, --help         Show this help
  -v, --version      Print the version

Environment:
  CHANNELS_API_KEY   Project API key (chk_…)
  CHANNELS_API_URL   Gateway base URL

Tools (${TOOLS.length}): ${TOOLS.map((tool) => tool.name).join(', ')}
Every tool takes { action, params }; action "help" returns its schema and examples.

Add to Claude Code:
  claude mcp add channels --env CHANNELS_API_KEY=chk_… -- npx -y @melonhelp/channels-mcp
`;
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const options = parseArgs(argv);

  if (options.help) {
    process.stdout.write(usage());
    return;
  }
  if (options.version) {
    process.stdout.write(`${SERVER_VERSION}\n`);
    return;
  }

  if (options.http) {
    startHttpServer({
      port: options.port,
      host: options.host,
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
    });
    return;
  }

  const server = createServer({
    api: createApi({ apiKey: options.apiKey, baseUrl: options.baseUrl }),
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout belongs to the protocol; anything we want to say goes to stderr.
  process.stderr.write(`melonhelp-channels MCP ready on stdio (${TOOLS.length} tools)\n`);
}
