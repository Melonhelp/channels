import { describe, expect, it } from 'vitest';

import { extractText, phoneFromJid, timestampOf } from './evolution.routes';

describe('phoneFromJid', () => {
  it('extrae el número de un JID individual', () => {
    expect(phoneFromJid('5511999999999@s.whatsapp.net')).toBe('5511999999999');
  });

  it('ignora mensajes de grupo (@g.us)', () => {
    expect(phoneFromJid('12345-67890@g.us')).toBeNull();
  });

  it('limpia caracteres no numéricos', () => {
    expect(phoneFromJid('+54 9 11-1234@s.whatsapp.net')).toBe('549111234');
  });

  it('devuelve null si no hay dígitos', () => {
    expect(phoneFromJid('@s.whatsapp.net')).toBeNull();
  });
});

describe('extractText', () => {
  it('lee message.conversation', () => {
    expect(extractText({ conversation: 'hola' })).toBe('hola');
  });

  it('lee extendedTextMessage.text', () => {
    expect(extractText({ extendedTextMessage: { text: 'buenas' } })).toBe('buenas');
  });

  it('devuelve null para mensajes sin texto (ej. media)', () => {
    expect(extractText({})).toBeNull();
    expect(extractText(null)).toBeNull();
    expect(extractText(undefined)).toBeNull();
  });
});

describe('timestampOf', () => {
  it('convierte segundos a Date', () => {
    expect(timestampOf({ messageTimestamp: 1_700_000_000 })?.getTime()).toBe(1_700_000_000_000);
    expect(timestampOf({ messageTimestamp: '1700000000' })?.getTime()).toBe(1_700_000_000_000);
  });

  it('devuelve undefined sin timestamp', () => {
    expect(timestampOf({})).toBeUndefined();
  });
});
