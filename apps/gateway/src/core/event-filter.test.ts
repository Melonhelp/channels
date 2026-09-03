import { describe, expect, it } from 'vitest';

import { eventsOf, matchesEventPattern, routeAccepts } from './event-filter';

describe('routeAccepts', () => {
  it('sin config o sin events acepta todo', () => {
    expect(routeAccepts(null, 'message.received')).toBe(true);
    expect(routeAccepts({}, 'message.received')).toBe(true);
    expect(routeAccepts({ events: [] }, 'message.received')).toBe(true);
    expect(routeAccepts({ debounceSeconds: 3 }, 'connection.updated')).toBe(true);
  });

  it('lista explícita: solo lo listado', () => {
    const cfg = { events: ['message.received', 'connection.updated'] };
    expect(routeAccepts(cfg, 'message.received')).toBe(true);
    expect(routeAccepts(cfg, 'connection.updated')).toBe(true);
    expect(routeAccepts(cfg, 'message.echo')).toBe(false);
    expect(routeAccepts(cfg, 'ping')).toBe(false);
  });

  it('comodines message.* y *', () => {
    expect(routeAccepts({ events: ['message.*'] }, 'message.echo')).toBe(true);
    expect(routeAccepts({ events: ['message.*'] }, 'message.received')).toBe(true);
    expect(routeAccepts({ events: ['message.*'] }, 'connection.updated')).toBe(false);
    expect(routeAccepts({ events: ['*'] }, 'lo.que.sea')).toBe(true);
  });

  it('matchesEventPattern es exacto salvo comodín', () => {
    expect(matchesEventPattern('message.received', 'message.received')).toBe(true);
    expect(matchesEventPattern('message', 'message.received')).toBe(false);
    expect(matchesEventPattern('conversation.*', 'conversation.window_closed')).toBe(true);
  });

  it('eventsOf ignora basura', () => {
    expect(eventsOf({ events: 'x' })).toBeNull();
    expect(eventsOf({ events: [1, 2] })).toBeNull();
    expect(eventsOf([])).toBeNull();
    expect(eventsOf({ events: ['a', 3] })).toEqual(['a']);
  });
});
