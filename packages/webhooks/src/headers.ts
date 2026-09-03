/** Case-insensitive header lookup over the many header shapes Node/Web use. */

export type HeaderValue = string | string[] | undefined | null;

/**
 * Anything that carries headers: a plain object, `Headers`, Node's
 * `IncomingHttpHeaders`, or a `Map`.
 */
export type HeadersLike =
  | Record<string, HeaderValue>
  | Iterable<[string, string]>
  | { get(name: string): string | null };

function isGettable(value: unknown): value is { get(name: string): string | null } {
  return typeof (value as { get?: unknown } | null)?.get === 'function';
}

function isIterable(value: unknown): value is Iterable<[string, string]> {
  return typeof (value as { [Symbol.iterator]?: unknown } | null)?.[Symbol.iterator] === 'function';
}

/** First value of `name`, case-insensitively. Arrays collapse to their first entry. */
export function getHeader(headers: HeadersLike | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const wanted = name.toLowerCase();

  // `Headers` (fetch) and anything else exposing a case-insensitive `get`.
  if (isGettable(headers)) {
    const value = headers.get(name) ?? headers.get(wanted);
    return value ?? undefined;
  }

  if (isIterable(headers)) {
    for (const entry of headers) {
      if (Array.isArray(entry) && String(entry[0]).toLowerCase() === wanted) {
        return entry[1] === undefined || entry[1] === null ? undefined : String(entry[1]);
      }
    }
    return undefined;
  }

  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    const value = (headers as Record<string, HeaderValue>)[key];
    if (value === undefined || value === null) return undefined;
    return Array.isArray(value) ? value[0] : String(value);
  }
  return undefined;
}
