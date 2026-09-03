export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** A single API call, described as data so tool definitions stay pure and testable. */
export interface RequestPlan {
  method: HttpMethod;
  path: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface Api {
  readonly baseUrl: string;
  request<T = unknown>(plan: RequestPlan): Promise<T>;
}

export const DEFAULT_BASE_URL = 'http://localhost:4200';

export class ChannelsApiError extends Error {
  readonly status: number;
  readonly slug: string;
  readonly detail: unknown;

  constructor(status: number, slug: string, detail: unknown) {
    super(`${status} ${slug}`);
    this.name = 'ChannelsApiError';
    this.status = status;
    this.slug = slug;
    this.detail = detail;
  }
}

export function buildUrl(baseUrl: string, plan: RequestPlan): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}${plan.path}`);
  for (const [key, value] of Object.entries(plan.query ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

export interface ApiOptions {
  baseUrl?: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

export function createApi(options: ApiOptions): Api {
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  return {
    baseUrl,
    async request<T>(plan: RequestPlan): Promise<T> {
      if (!options.apiKey) {
        throw new ChannelsApiError(
          401,
          'missing_api_key',
          'Set CHANNELS_API_KEY for this MCP server, or send it as a bearer token in HTTP mode.',
        );
      }
      const headers: Record<string, string> = {
        Authorization: `Bearer ${options.apiKey}`,
        Accept: 'application/json',
        'User-Agent': 'melonhelp-channels-mcp',
        ...(plan.headers ?? {}),
      };
      let body: string | undefined;
      if (plan.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(plan.body);
      }
      const response = await fetchImpl(buildUrl(baseUrl, plan), {
        method: plan.method,
        headers,
        body,
      });
      const text = await response.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      if (!response.ok) {
        let slug = `http_${response.status}`;
        let detail: unknown = parsed;
        if (parsed && typeof parsed === 'object') {
          const record = parsed as Record<string, unknown>;
          if (typeof record.error === 'string') slug = record.error;
          if ('detail' in record) detail = record.detail;
        }
        throw new ChannelsApiError(response.status, slug, detail);
      }
      return parsed as T;
    },
  };
}
