export type Row = Record<string, any>;

/**
 * List endpoints are documented as `?limit&cursor` but the envelope key is not pinned
 * down in the contract, so we accept the usual shapes: `{ data }`, `{ items }`, a
 * resource-named key (`{ customers }`), or a bare array.
 */
export function unwrapList(body: unknown, key?: string): Row[] {
  if (Array.isArray(body)) return body as Row[];
  if (!body || typeof body !== 'object') return [];
  const record = body as Record<string, unknown>;
  const candidates = [
    key ? record[key] : undefined,
    record.data,
    record.items,
    record.results,
    record.records,
  ];
  const found = candidates.find(Array.isArray);
  return (found as Row[] | undefined) ?? [];
}

/** Unwraps `{ customer: {...} }` / `{ connection: {...} }` style single-object responses. */
export function unwrapOne(body: unknown, key: string): Row {
  if (!body || typeof body !== 'object') return {};
  const record = body as Record<string, unknown>;
  const nested = record[key];
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) return nested as Row;
  return record as Row;
}

export function nextCursor(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const record = body as Record<string, unknown>;
  const value = [record.nextCursor, record.next_cursor, record.cursor].find(
    (candidate) => typeof candidate === 'string' && candidate,
  );
  return value as string | undefined;
}
