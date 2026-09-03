import http from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createApi } from './api.js';
import { createServer, SERVER_NAME, SERVER_VERSION } from './server.js';

export interface HttpOptions {
  port: number;
  host: string;
  baseUrl?: string;
  /** Fallback API key when the client does not send a bearer token. */
  apiKey?: string;
  path?: string;
}

function bearerFrom(headers: http.IncomingHttpHeaders): string | undefined {
  const header = headers.authorization ?? headers.Authorization;
  const value = Array.isArray(header) ? header[0] : header;
  if (!value) {
    const apiKeyHeader = headers['x-api-key'];
    return Array.isArray(apiKeyHeader) ? apiKeyHeader[0] : apiKeyHeader;
  }
  return value.startsWith('Bearer ') ? value.slice('Bearer '.length) : value;
}

/**
 * Streamable HTTP transport, stateless: one server instance per request, so several
 * clients (with different API keys) can share the process safely.
 */
export function startHttpServer(options: HttpOptions): http.Server {
  const mcpPath = options.path ?? '/mcp';

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (url.pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, server: SERVER_NAME, version: SERVER_VERSION }));
        return;
      }

      if (url.pathname !== mcpPath) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found', detail: `Use ${mcpPath}` }));
        return;
      }

      const apiKey = bearerFrom(req.headers) ?? options.apiKey;
      const mcp = createServer({ api: createApi({ apiKey, baseUrl: options.baseUrl }) });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      res.on('close', () => {
        void transport.close();
        void mcp.close();
      });

      try {
        await mcp.connect(transport);
        await transport.handleRequest(req, res);
      } catch (cause) {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'internal_error', detail: (cause as Error).message }));
        }
      }
    })();
  });

  server.listen(options.port, options.host, () => {
    process.stderr.write(
      `${SERVER_NAME} ${SERVER_VERSION} listening on http://${options.host}:${options.port}${mcpPath}\n`,
    );
  });

  return server;
}
