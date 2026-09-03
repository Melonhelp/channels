import { ApiError, CliError } from './errors.js';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/**
 * A single API call, described as data so command builders stay pure and testable.
 */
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
  raw(plan: RequestPlan): Promise<Response>;
}

export interface ApiOptions {
  baseUrl: string;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

export function buildUrl(baseUrl: string, plan: RequestPlan): string {
  const base = baseUrl.replace(/\/+$/, '');
  const url = new URL(`${base}${plan.path}`);
  for (const [key, value] of Object.entries(plan.query ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

export class ApiClient implements Api {
  readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(options: ApiOptions) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.userAgent = options.userAgent ?? 'melonhelp-channels-cli';
    if (typeof this.fetchImpl !== 'function') {
      throw new CliError('This Node build has no global fetch.', {
        hint: 'Melonhelp Channels CLI needs Node 18 or newer.',
      });
    }
  }

  async raw(plan: RequestPlan): Promise<Response> {
    if (!this.apiKey) {
      throw new ApiError(401, 'missing_api_key', null, 'No API key configured.');
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      'User-Agent': this.userAgent,
      ...(plan.headers ?? {}),
    };
    let body: string | undefined;
    if (plan.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(plan.body);
    }
    let response: Response;
    try {
      response = await this.fetchImpl(buildUrl(this.baseUrl, plan), {
        method: plan.method,
        headers,
        body,
      });
    } catch (cause) {
      throw new CliError(`Could not reach ${this.baseUrl}: ${(cause as Error).message}`, {
        hint: 'Check --base-url / CHANNELS_API_URL and your network connection.',
      });
    }
    return response;
  }

  async request<T = unknown>(plan: RequestPlan): Promise<T> {
    const response = await this.raw(plan);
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
      throw toApiError(response.status, parsed);
    }
    return parsed as T;
  }
}

export function toApiError(status: number, payload: unknown): ApiError {
  let slug = `http_${status}`;
  let detail: unknown = payload;
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    if (typeof record.error === 'string') slug = record.error;
    if ('detail' in record) detail = record.detail;
  }
  return new ApiError(status, slug, detail);
}

/** Records every plan instead of hitting the network. Used by the tests. */
export function createRecordingApi(responses: unknown[] = []): Api & { plans: RequestPlan[] } {
  const plans: RequestPlan[] = [];
  let index = 0;
  return {
    plans,
    baseUrl: 'https://example.test',
    async request<T>(plan: RequestPlan): Promise<T> {
      plans.push(plan);
      const value = responses[index];
      index += 1;
      return (value ?? {}) as T;
    },
    async raw(plan: RequestPlan): Promise<Response> {
      plans.push(plan);
      return new Response('{}', { status: 200 });
    },
  };
}
