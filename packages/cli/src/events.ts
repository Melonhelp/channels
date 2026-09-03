/**
 * Cursor bookkeeping for `channels listen`.
 *
 * The gateway exposes `GET /v1/events?since=&limit=&cursor=`. We poll it once a second
 * and re-deliver whatever is new. Two safety nets, because `since` may be inclusive and
 * events can share a timestamp:
 *
 *  1. every id we forwarded is remembered (bounded ring) and skipped on the next pass;
 *  2. the cursor never moves backwards.
 */

export interface RawEvent {
  id?: string;
  type?: string;
  timestamp?: string;
  createdAt?: string;
  data?: unknown;
  payload?: unknown;
  version?: string;
  [key: string]: unknown;
}

export interface Envelope {
  id: string;
  type: string;
  timestamp: string;
  version: string;
  data: unknown;
}

export interface ListenState {
  /** Value passed back as `since=` on the next poll. */
  cursor?: string;
  /** Ids already forwarded, oldest first. */
  seen: string[];
}

export const SEEN_LIMIT = 1000;

export function createListenState(since?: string): ListenState {
  return { cursor: since, seen: [] };
}

export function eventTimestamp(event: RawEvent): string | undefined {
  if (typeof event.timestamp === 'string' && event.timestamp) return event.timestamp;
  if (typeof event.createdAt === 'string' && event.createdAt) return event.createdAt;
  return undefined;
}

/** Turns `message.*` / `*.received` / `*` into a matcher. Empty list matches everything. */
export function matchesFilter(type: string, patterns: string[]): boolean {
  if (patterns.length === 0) return true;
  return patterns.some((pattern) => {
    const escaped = pattern
      .trim()
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`).test(type);
  });
}

export function parseFilters(input?: string | string[]): string[] {
  if (!input) return [];
  const list = Array.isArray(input) ? input : [input];
  return list
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Picks the events we have not forwarded yet and returns the next state.
 * Pure: `state` is never mutated.
 */
export function selectNewEvents(
  state: ListenState,
  batch: RawEvent[],
  apiCursor?: string,
): { fresh: RawEvent[]; state: ListenState } {
  const seen = new Set(state.seen);
  const fresh: RawEvent[] = [];
  let maxTimestamp = state.cursor;

  for (const event of batch) {
    const timestamp = eventTimestamp(event);
    if (timestamp && (!maxTimestamp || timestamp > maxTimestamp)) {
      maxTimestamp = timestamp;
    }
    const id = typeof event.id === 'string' ? event.id : undefined;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    fresh.push(event);
  }

  const nextSeen = [...state.seen, ...fresh.map((event) => event.id).filter(isString)];
  const trimmed =
    nextSeen.length > SEEN_LIMIT ? nextSeen.slice(nextSeen.length - SEEN_LIMIT) : nextSeen;

  // An explicit cursor from the API always wins; otherwise fall back to the newest
  // timestamp we have seen, and never rewind.
  const cursor = apiCursor ?? maxTimestamp ?? state.cursor;

  return { fresh, state: { cursor, seen: trimmed } };
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/** `GET /v1/events` may answer with `{ data }`, `{ events }`, `{ items }` or a bare array. */
export function extractEvents(body: unknown): { events: RawEvent[]; cursor?: string } {
  if (Array.isArray(body)) return { events: body as RawEvent[] };
  if (!body || typeof body !== 'object') return { events: [] };
  const record = body as Record<string, unknown>;
  const candidates = [record.data, record.events, record.items, record.results];
  const events = (candidates.find(Array.isArray) as RawEvent[] | undefined) ?? [];
  const cursor = [record.nextCursor, record.next_cursor, record.cursor].find(isString);
  return { events, cursor };
}

/** Rebuilds the Standard Webhooks envelope that production would have POSTed. */
export function toEnvelope(event: RawEvent): Envelope {
  const inner =
    event.payload && typeof event.payload === 'object'
      ? (event.payload as Record<string, unknown>)
      : undefined;
  const source = inner && 'type' in inner && 'data' in inner ? inner : (event as Record<string, unknown>);
  const id = pickString(source.id, event.id) ?? `dlv_local_${Date.now()}`;
  const type = pickString(source.type, event.type) ?? 'unknown';
  const timestamp =
    pickString(source.timestamp, eventTimestamp(event)) ?? new Date().toISOString();
  const version = pickString(source.version, event.version) ?? 'v1';
  const data = source.data ?? event.data ?? {};
  return { id, type, timestamp, version, data };
}

function pickString(...values: unknown[]): string | undefined {
  return values.find(isString);
}

/** Best-effort labels for the one-line-per-event log. */
export function describeEvent(envelope: Envelope): { connection: string; contact: string } {
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  const connection = data.connection as Record<string, unknown> | undefined;
  const contact = data.contact as Record<string, unknown> | undefined;
  const message = data.message as Record<string, unknown> | undefined;
  const from = message?.from as Record<string, unknown> | undefined;
  return {
    connection:
      pickString(connection?.displayName, connection?.externalId, connection?.id) ?? '—',
    contact: pickString(contact?.name, contact?.handle, contact?.id, from?.name, from?.id) ?? '—',
  };
}
