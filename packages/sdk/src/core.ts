/**
 * Transport: one `fetch` call, plus timeouts, retries and idempotency.
 *
 * Retry policy
 * ------------
 * `429`, `5xx` and network failures are retried with exponential backoff and
 * full jitter, honouring `Retry-After`. Only requests that are safe to repeat
 * are retried:
 *
 * - `GET`, `HEAD`, `PUT`, `DELETE` — always;
 * - `POST` — only when the request carries an `Idempotency-Key`.
 *
 * `POST /v1/messages` therefore auto-generates an `Idempotency-Key` when
 * `maxRetries > 0` and you did not pass one, so a socket hang-up can never
 * duplicate a message your customer sees (and pays for). Pass your own key to
 * make the guarantee survive a process restart.
 */
import { ConnectionError, TimeoutError, errorFromResponse, type ChannelsError } from './errors';
import { CursorPage, CursorPagePromise } from './pagination';

export const DEFAULT_BASE_URL = 'http://localhost:4200';
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_RETRIES = 2;

const INITIAL_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 8_000;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** Project API key (`chk_…`). Defaults to `process.env.CHANNELS_API_KEY`. */
  apiKey?: string;
  /** Defaults to `process.env.CHANNELS_BASE_URL`, then a local gateway (`http://localhost:4200`). */
  baseUrl?: string;
  /** Webhook signing secret (`whsec_…`) used by `channels.webhooks.verify()`. */
  webhookSecret?: string;
  /** Injectable `fetch`, for tests or a proxied agent. */
  fetch?: FetchLike;
  /** Per-request timeout. Default 60 000 ms. `0` disables it. */
  timeoutMs?: number;
  /** Retries after the first attempt. Default 2. `0` disables retries. */
  maxRetries?: number;
  /** Extra headers on every request. */
  defaultHeaders?: Record<string, string>;
}

export type QueryValue = string | number | boolean | Date | undefined | null;

export interface RequestOptions {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  query?: Record<string, QueryValue | QueryValue[]>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Sets `Idempotency-Key`, and makes a `POST` retryable. */
  idempotencyKey?: string;
  /** Override the client default for this call. */
  maxRetries?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ChannelsResponse<T> {
  data: T;
  status: number;
  headers: Record<string, string>;
  requestId: string | undefined;
}

function envVar(name: string): string | undefined {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.[name];
}

interface WebCryptoLike {
  randomUUID?(): string;
  getRandomValues?<T extends Uint8Array>(array: T): T;
}

/** RFC 4122 v4, from Web Crypto when present. */
export function randomIdempotencyKey(): string {
  const cryptoObj = (globalThis as { crypto?: WebCryptoLike }).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID();
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = cryptoObj.getRandomValues(new Uint8Array(16));
    bytes[6] = ((bytes[6] as number) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b: number) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `idem_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function headersToObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function encodeQuery(query: RequestOptions['query']): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, raw] of Object.entries(query)) {
    const values = Array.isArray(raw) ? raw : [raw];
    for (const value of values) {
      if (value === undefined || value === null) continue;
      params.append(key, value instanceof Date ? value.toISOString() : String(value));
    }
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : '';
}

/** Path segments are user data (`peerId` can be an email address). Always encode. */
export function encodePath(segment: string): string {
  return encodeURIComponent(segment);
}

export class APIClient {
  readonly baseUrl: string;
  readonly maxRetries: number;
  readonly timeoutMs: number;
  /** @internal */ protected readonly apiKey: string;
  /** @internal */ protected readonly webhookSecret: string | undefined;
  /** @internal */ private readonly fetchImpl: FetchLike;
  /** @internal */ private readonly defaultHeaders: Record<string, string>;

  constructor(options: ClientOptions = {}) {
    const apiKey = options.apiKey ?? envVar('CHANNELS_API_KEY');
    if (!apiKey) {
      throw new Error(
        'Missing API key: pass `new Channels({ apiKey })` or set the CHANNELS_API_KEY environment variable.',
      );
    }
    this.apiKey = apiKey;
    this.webhookSecret = options.webhookSecret ?? envVar('CHANNELS_WEBHOOK_SECRET');
    this.baseUrl = (options.baseUrl ?? envVar('CHANNELS_BASE_URL') ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.defaultHeaders = options.defaultHeaders ?? {};

    const fetchImpl = options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch;
    if (!fetchImpl) {
      throw new Error('No global fetch available: upgrade to Node 18+, or pass `fetch` in the client options.');
    }
    this.fetchImpl = fetchImpl;
  }

  /** Performs the request and returns the parsed JSON body. */
  async request<T>(options: RequestOptions): Promise<T> {
    return (await this.requestWithResponse<T>(options)).data;
  }

  /** Same as {@link request}, but keeps status, headers and the request id. */
  async requestWithResponse<T>(options: RequestOptions): Promise<ChannelsResponse<T>> {
    const response = await this.raw(options);
    const headers = headersToObject(response.headers);
    const text = await response.text();
    const data = text ? (safeJson(text) as T) : (undefined as T);

    if (!response.ok) throw errorFromResponse(response.status, data ?? text, headers);
    return { data, status: response.status, headers, requestId: headers['x-request-id'] };
  }

  /** Performs the request and hands back the raw `Response` (used for media). */
  async raw(options: RequestOptions): Promise<Response> {
    const maxRetries = options.maxRetries ?? this.maxRetries;
    const retryable = this.isRetryable(options);
    const url = `${this.baseUrl}${options.path}${encodeQuery(options.query)}`;

    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${this.apiKey}`,
      'user-agent': '@melonhelp/channels-sdk',
      ...this.defaultHeaders,
      ...options.headers,
    };
    if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;

    let init: RequestInit = { method: options.method, headers };
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      init = { ...init, body: JSON.stringify(options.body) };
    }

    let lastError: unknown;
    for (let attempt = 0; ; attempt += 1) {
      const { signal, cancel, timedOut } = this.buildSignal(options);
      try {
        const response = await this.fetchImpl(url, signal ? { ...init, signal } : init);
        cancel();
        if (response.ok || attempt >= maxRetries || !retryable || !shouldRetryStatus(response.status)) {
          return response;
        }
        await sleep(retryDelay(attempt, response.headers.get('retry-after')));
      } catch (err) {
        cancel();
        lastError = err;
        const wrapped = timedOut()
          ? new TimeoutError({
              message: `Request timed out after ${options.timeoutMs ?? this.timeoutMs}ms: ${options.method} ${options.path}`,
              code: 'timeout',
              cause: err,
            })
          : new ConnectionError({
              message: `Could not reach the Channels API (${options.method} ${options.path}): ${errMessage(err)}`,
              cause: err,
            });
        if (isAbortedByCaller(err, options.signal) || attempt >= maxRetries || !retryable) throw wrapped;
        lastError = wrapped;
        await sleep(retryDelay(attempt, null));
      }
    }
    // Unreachable: the loop either returns or throws.
    throw lastError as ChannelsError;
  }

  /** A cursor-paginated `list()`: awaitable and async-iterable. @internal */
  paginate<TItem>(
    options: RequestOptions,
    dataKey: string,
  ): CursorPagePromise<TItem> {
    const fetchPage = async (cursor?: string): Promise<CursorPage<TItem>> => {
      const query = { ...(options.query ?? {}) };
      if (cursor) query.cursor = cursor;
      const body = await this.request<Record<string, unknown>>({ ...options, query });
      const items = (body?.[dataKey] as TItem[] | undefined) ?? [];
      const nextCursor = (body?.nextCursor as string | null | undefined) ?? null;
      return new CursorPage<TItem>(items, nextCursor, (next) => fetchPage(next));
    };
    return new CursorPagePromise<TItem>(fetchPage());
  }

  private isRetryable(options: RequestOptions): boolean {
    if (options.method === 'POST') return Boolean(options.idempotencyKey);
    return true;
  }

  private buildSignal(options: RequestOptions): {
    signal: AbortSignal | undefined;
    cancel: () => void;
    timedOut: () => boolean;
  } {
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    if (!timeoutMs && !options.signal) return { signal: undefined, cancel: () => {}, timedOut: () => false };
    if (!timeoutMs) return { signal: options.signal, cancel: () => {}, timedOut: () => false };

    const controller = new AbortController();
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      controller.abort();
    }, timeoutMs);

    const onAbort = (): void => controller.abort();
    options.signal?.addEventListener('abort', onAbort, { once: true });

    return {
      signal: controller.signal,
      cancel: () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      },
      timedOut: () => expired,
    };
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAbortedByCaller(err: unknown, signal: AbortSignal | undefined): boolean {
  return Boolean(signal?.aborted) && (err as { name?: string } | null)?.name === 'AbortError';
}

function shouldRetryStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/** Exponential backoff with full jitter; `Retry-After` (seconds) wins when sent. */
function retryDelay(attempt: number, retryAfter: string | null): number {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000);
  }
  const ceiling = Math.min(INITIAL_RETRY_DELAY_MS * 2 ** attempt, MAX_RETRY_DELAY_MS);
  return Math.round(ceiling * (0.5 + Math.random() * 0.5));
}
