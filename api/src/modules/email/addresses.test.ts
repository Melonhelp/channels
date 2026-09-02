import { describe, expect, it } from 'vitest';

import {
  displayNameOf,
  extractAddress,
  parseAddressList,
  parseInboundAddress,
  replyAddress,
  RESERVED_LOCAL_PARTS,
  sanitizeLocalPart,
  suggestLocalPart,
} from './addresses';

describe('parseInboundAddress', () => {
  it('separa base y token del sub-address', () => {
    expect(parseInboundAddress('acme+AB12@inbox.test.local')).toEqual({
      base: 'acme@inbox.test.local',
      token: 'AB12',
    });
  });

  it('sin token devuelve solo la base', () => {
    expect(parseInboundAddress('acme@inbox.test.local')).toEqual({ base: 'acme@inbox.test.local' });
  });

  it('normaliza a minúsculas y recorta espacios', () => {
    expect(parseInboundAddress('  ACME+Tok@Inbox.Test.Local ')).toEqual({
      base: 'acme@inbox.test.local',
      token: 'Tok',
    });
  });

  it('un "+" final no genera token vacío', () => {
    expect(parseInboundAddress('acme+@inbox.test.local')).toEqual({ base: 'acme@inbox.test.local' });
  });

  it('tolera algo que no es una dirección', () => {
    expect(parseInboundAddress('acme')).toEqual({ base: 'acme' });
  });
});

describe('replyAddress', () => {
  it('agrega el token al local-part', () => {
    expect(replyAddress('acme@inbox.test.local', 'AB12')).toBe('acme+AB12@inbox.test.local');
  });

  it('reemplaza un +tag existente en vez de encadenarlo', () => {
    expect(replyAddress('acme+viejo@inbox.test.local', 'NUEVO')).toBe('acme+NUEVO@inbox.test.local');
  });

  it('sin token devuelve la dirección tal cual', () => {
    expect(replyAddress('acme@inbox.test.local', '')).toBe('acme@inbox.test.local');
  });

  it('parseInboundAddress deshace replyAddress', () => {
    const addr = replyAddress('acme@inbox.test.local', 'Z9');
    expect(parseInboundAddress(addr)).toEqual({ base: 'acme@inbox.test.local', token: 'Z9' });
  });
});

describe('sanitizeLocalPart', () => {
  it('pasa a minúsculas y colapsa separadores', () => {
    expect(sanitizeLocalPart('  Acme   S.A.  ')).toBe('acme-s-a');
  });

  it('quita acentos', () => {
    expect(sanitizeLocalPart('Ñandú Café')).toBe('nandu-cafe');
  });

  it('cae a un valor por defecto si no queda nada', () => {
    expect(sanitizeLocalPart('***')).toBe('client');
    expect(sanitizeLocalPart('')).toBe('client');
  });

  it('recorta a 40 chars sin dejar guiones colgando', () => {
    const out = sanitizeLocalPart('a'.repeat(60));
    expect(out.length).toBe(40);
    expect(out.endsWith('-')).toBe(false);
  });
});

describe('suggestLocalPart', () => {
  it('desvía los local-parts reservados con sufijo -inbox', () => {
    expect(RESERVED_LOCAL_PARTS.has('support')).toBe(true);
    expect(suggestLocalPart('Support')).toBe('support-inbox');
    expect(suggestLocalPart('postmaster')).toBe('postmaster-inbox');
  });

  it('deja pasar un nombre normal', () => {
    expect(suggestLocalPart('Acme Corp')).toBe('acme-corp');
  });
});

describe('extractAddress / displayNameOf / parseAddressList', () => {
  it('extrae la dirección de un header con nombre', () => {
    expect(extractAddress('"Ana Pérez" <ana@example.com>')).toBe('ana@example.com');
    expect(extractAddress('ana@example.com')).toBe('ana@example.com');
    expect(extractAddress('sin direccion')).toBe('');
  });

  it('extrae el nombre visible', () => {
    expect(displayNameOf('"Ana Pérez" <ana@example.com>')).toBe('Ana Pérez');
    expect(displayNameOf('Ana <ana@example.com>')).toBe('Ana');
    expect(displayNameOf('ana@example.com')).toBe('');
  });

  it('parsea una lista de headers To/Cc', () => {
    expect(parseAddressList('"A" <a@x.com>, b@y.com , basura')).toEqual(['a@x.com', 'b@y.com']);
    expect(parseAddressList(undefined)).toEqual([]);
  });
});
