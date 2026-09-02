import { logger } from './logger';

export interface HttpResult<T> {
  ok: boolean;
  status: number;
  json: T | undefined;
  text: string;
}

/** fetch con timeout + parseo JSON tolerante. Nunca lanza por body inválido. */
export async function httpJson<T = unknown>(
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<HttpResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 20_000);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let json: T | undefined;
    try {
      json = text ? (JSON.parse(text) as T) : undefined;
    } catch {
      json = undefined;
    }
    if (!res.ok) logger.warn({ url, status: res.status, body: text.slice(0, 500) }, 'http: request failed');
    return { ok: res.ok, status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}
