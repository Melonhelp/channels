import { describe, expect, it } from 'vitest';

import { canonicalJson, idempotencyKeyOf, requestHash } from './idempotency';

describe('canonicalJson', () => {
  it('ordena claves en todos los niveles', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
  });

  it('respeta el orden de los arrays', () => {
    expect(canonicalJson([2, 1])).toBe('[2,1]');
    expect(canonicalJson([{ b: 1, a: 2 }])).toBe('[{"a":2,"b":1}]');
  });

  it('ignora undefined y conserva null', () => {
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
  });
});

describe('requestHash', () => {
  it('el mismo body en otro orden da el mismo hash', () => {
    const a = { connectionId: 'conn_1', to: '569', text: 'hola', options: { humanAgent: true } };
    const b = { options: { humanAgent: true }, text: 'hola', to: '569', connectionId: 'conn_1' };
    expect(requestHash(a)).toBe(requestHash(b));
  });

  it('cualquier cambio de contenido cambia el hash', () => {
    const base = { connectionId: 'conn_1', to: '569', text: 'hola' };
    expect(requestHash(base)).not.toBe(requestHash({ ...base, text: 'chau' }));
    expect(requestHash(base)).not.toBe(requestHash({ ...base, to: '568' }));
    expect(requestHash(base)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('idempotencyKeyOf', () => {
  it('null sin header, trim con header', () => {
    expect(idempotencyKeyOf(undefined)).toBeNull();
    expect(idempotencyKeyOf('  ')).toBeNull();
    expect(idempotencyKeyOf(' abc ')).toBe('abc');
    expect(idempotencyKeyOf(['k1', 'k2'])).toBe('k1');
  });

  it('rechaza keys absurdamente largas', () => {
    expect(() => idempotencyKeyOf('x'.repeat(300))).toThrow(/idempotency_key_too_long/);
  });
});
