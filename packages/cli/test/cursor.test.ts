import { describe, expect, it } from 'vitest';
import {
  createListenState,
  extractEvents,
  matchesFilter,
  parseFilters,
  SEEN_LIMIT,
  selectNewEvents,
  toEnvelope,
} from '../src/events.js';
import { initialCursor } from '../src/commands/listen.js';

const event = (id: string, timestamp: string, type = 'message.received') => ({
  id,
  type,
  timestamp,
  data: {},
});

describe('selectNewEvents', () => {
  it('returns everything on the first poll and advances the cursor to the newest timestamp', () => {
    const state = createListenState('2026-09-03T12:00:00.000Z');
    const batch = [
      event('dlv_1', '2026-09-03T12:00:01.000Z'),
      event('dlv_2', '2026-09-03T12:00:03.000Z'),
      event('dlv_3', '2026-09-03T12:00:02.000Z'),
    ];

    const result = selectNewEvents(state, batch);

    expect(result.fresh.map((e) => e.id)).toEqual(['dlv_1', 'dlv_2', 'dlv_3']);
    expect(result.state.cursor).toBe('2026-09-03T12:00:03.000Z');
    expect(result.state.seen).toEqual(['dlv_1', 'dlv_2', 'dlv_3']);
  });

  it('never forwards the same delivery twice when `since` is inclusive', () => {
    const first = selectNewEvents(createListenState(), [
      event('dlv_1', '2026-09-03T12:00:01.000Z'),
      event('dlv_2', '2026-09-03T12:00:02.000Z'),
    ]);

    // The gateway echoes back the boundary event on the next poll.
    const second = selectNewEvents(first.state, [
      event('dlv_2', '2026-09-03T12:00:02.000Z'),
      event('dlv_3', '2026-09-03T12:00:04.000Z'),
    ]);

    expect(second.fresh.map((e) => e.id)).toEqual(['dlv_3']);
    expect(second.state.cursor).toBe('2026-09-03T12:00:04.000Z');
  });

  it('keeps the cursor when the batch is empty', () => {
    const state = { cursor: '2026-09-03T12:00:05.000Z', seen: ['dlv_1'] };
    const result = selectNewEvents(state, []);
    expect(result.state.cursor).toBe('2026-09-03T12:00:05.000Z');
    expect(result.fresh).toEqual([]);
  });

  it('never rewinds the cursor when an older event shows up late', () => {
    const state = { cursor: '2026-09-03T12:00:10.000Z', seen: [] as string[] };
    const result = selectNewEvents(state, [event('dlv_old', '2026-09-03T11:00:00.000Z')]);
    expect(result.fresh.map((e) => e.id)).toEqual(['dlv_old']);
    expect(result.state.cursor).toBe('2026-09-03T12:00:10.000Z');
  });

  it('prefers an explicit cursor returned by the API', () => {
    const result = selectNewEvents(createListenState(), [event('dlv_1', '2026-09-03T12:00:01.000Z')], 'opaque_cursor');
    expect(result.state.cursor).toBe('opaque_cursor');
  });

  it('falls back to createdAt when there is no timestamp', () => {
    const result = selectNewEvents(createListenState(), [
      { id: 'dlv_1', type: 'ping', createdAt: '2026-09-03T12:00:09.000Z' },
    ]);
    expect(result.state.cursor).toBe('2026-09-03T12:00:09.000Z');
  });

  it('bounds the seen ring so a long run does not leak memory', () => {
    let state = createListenState();
    for (let batch = 0; batch < 30; batch += 1) {
      const events = Array.from({ length: 50 }, (_, index) =>
        event(`dlv_${batch}_${index}`, `2026-09-03T12:${String(batch).padStart(2, '0')}:00.000Z`),
      );
      state = selectNewEvents(state, events).state;
    }
    expect(state.seen.length).toBe(SEEN_LIMIT);
    // The most recent ids survive.
    expect(state.seen.at(-1)).toBe('dlv_29_49');
  });

  it('does not mutate the state it was given', () => {
    const state = createListenState('2026-09-03T12:00:00.000Z');
    selectNewEvents(state, [event('dlv_1', '2026-09-03T12:00:01.000Z')]);
    expect(state.seen).toEqual([]);
    expect(state.cursor).toBe('2026-09-03T12:00:00.000Z');
  });
});

describe('extractEvents', () => {
  it('accepts the shapes a list endpoint may use', () => {
    expect(extractEvents({ data: [{ id: 'a' }], nextCursor: 'c1' })).toEqual({
      events: [{ id: 'a' }],
      cursor: 'c1',
    });
    expect(extractEvents({ events: [{ id: 'b' }] }).events).toEqual([{ id: 'b' }]);
    expect(extractEvents([{ id: 'c' }]).events).toEqual([{ id: 'c' }]);
    expect(extractEvents(null).events).toEqual([]);
  });
});

describe('matchesFilter', () => {
  it('matches globs and treats an empty filter as "everything"', () => {
    expect(matchesFilter('message.received', [])).toBe(true);
    expect(matchesFilter('message.received', ['message.*'])).toBe(true);
    expect(matchesFilter('comment.received', ['message.*'])).toBe(false);
    expect(matchesFilter('comment.received', ['message.*', 'comment.received'])).toBe(true);
    expect(matchesFilter('connection.updated', ['*'])).toBe(true);
    // The dot is literal, not a regex wildcard.
    expect(matchesFilter('messagexreceived', ['message.received'])).toBe(false);
  });

  it('parses comma separated filters', () => {
    expect(parseFilters('message.*, comment.received')).toEqual(['message.*', 'comment.received']);
    expect(parseFilters(undefined)).toEqual([]);
  });
});

describe('toEnvelope', () => {
  it('rebuilds the Standard Webhooks envelope from a stored delivery', () => {
    const envelope = toEnvelope({
      id: 'dlv_1',
      type: 'message.received',
      timestamp: '2026-09-03T12:00:00.000Z',
      data: { connection: { id: 'conn_1' } },
    });
    expect(envelope).toEqual({
      id: 'dlv_1',
      type: 'message.received',
      timestamp: '2026-09-03T12:00:00.000Z',
      version: 'v1',
      data: { connection: { id: 'conn_1' } },
    });
  });

  it('unwraps a nested payload when the delivery stores one', () => {
    const envelope = toEnvelope({
      id: 'dlv_outer',
      createdAt: '2026-09-03T12:00:00.000Z',
      payload: {
        id: 'dlv_inner',
        type: 'ping',
        timestamp: '2026-09-03T11:59:00.000Z',
        version: 'v1',
        data: {},
      },
    });
    expect(envelope.id).toBe('dlv_inner');
    expect(envelope.type).toBe('ping');
  });
});

describe('initialCursor', () => {
  const now = new Date('2026-09-03T12:00:00.000Z');

  it('starts at "now" by default', () => {
    expect(initialCursor({}, now)).toBe('2026-09-03T12:00:00.000Z');
  });

  it('goes back 24h with --replay', () => {
    expect(initialCursor({ replay: true }, now)).toBe('2026-09-02T12:00:00.000Z');
  });

  it('always honours --since', () => {
    expect(initialCursor({ replay: true, since: '2026-01-01T00:00:00.000Z' }, now)).toBe(
      '2026-01-01T00:00:00.000Z',
    );
  });
});
