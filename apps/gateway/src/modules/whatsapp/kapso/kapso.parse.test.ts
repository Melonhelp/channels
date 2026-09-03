import { describe, expect, it } from 'vitest';

import { eventsFrom, toInbound, toOutboundEcho, type KapsoMessageEvent } from './kapso.routes';

const PNID = '123456789';

function inboundEvent(message: Record<string, unknown>): KapsoMessageEvent {
  return {
    phone_number_id: PNID,
    conversation: { phone_number: '+56 9 1234 5678', phone_number_id: PNID },
    contact: { profile: { name: 'María' } },
    message: { kapso: { direction: 'inbound', phone_number_id: PNID }, ...message },
  } as KapsoMessageEvent;
}

describe('toInbound', () => {
  it('mapea un mensaje de texto', () => {
    const r = toInbound(inboundEvent({ id: 'wamid.ABC', type: 'text', timestamp: '1700000000', text: { body: ' hola ' } }));
    expect(r).not.toBeNull();
    expect(r?.providerMessageId).toBe('wamid.ABC');
    expect(r?.phoneNumberId).toBe(PNID);
    expect(r?.peerId).toBe('56912345678'); // solo dígitos
    expect(r?.peerName).toBe('María');
    expect(r?.text).toBe('hola');
    expect(r?.timestamp?.toISOString()).toBe(new Date(1_700_000_000_000).toISOString());
    expect(r?.media).toBeUndefined();
  });

  it('mapea una imagen con caption a InboundMediaInput', () => {
    const r = toInbound(
      inboundEvent({
        id: 'wamid.IMG',
        type: 'image',
        image: { id: 'media-123', mime_type: 'image/jpeg', caption: 'mirá esto', link: 'https://cdn/x.jpg' },
      }),
    );
    expect(r?.text).toBe('mirá esto');
    expect(r?.media).toHaveLength(1);
    expect(r?.media?.[0]).toMatchObject({
      kind: 'image',
      mime: 'image/jpeg',
      ref: { provider: 'KAPSO', id: 'media-123', url: 'https://cdn/x.jpg' },
    });
  });

  it('ignora salientes y tipos sin texto ni media', () => {
    expect(toInbound({ message: { id: 'x', kapso: { direction: 'outbound' } } })).toBeNull();
    expect(toInbound(inboundEvent({ id: 'wamid.LOC', type: 'location' }))).toBeNull();
    expect(toInbound({ message: { id: 'x', text: { body: 'hola' } } })).toBeNull(); // sin bloque kapso
  });

  it('ignora mensajes sin id o sin número de contacto', () => {
    expect(toInbound({ phone_number_id: PNID, message: { kapso: { direction: 'inbound' }, text: { body: 'hola' } } })).toBeNull();
    expect(
      toInbound({ phone_number_id: PNID, message: { id: 'wamid.1', kapso: { direction: 'inbound' }, text: { body: 'hola' } } }),
    ).toBeNull();
  });
});

describe('toOutboundEcho', () => {
  it('mapea un saliente de coexistencia', () => {
    const r = toOutboundEcho({
      phone_number_id: PNID,
      message: {
        id: 'wamid.OUT',
        type: 'text',
        timestamp: '1700000123',
        to: '56911112222',
        text: { body: 'ya te respondo' },
        kapso: { direction: 'outbound', origin: 'smb_message_echo', phone_number_id: PNID },
      },
    });
    expect(r).toMatchObject({
      phoneNumberId: PNID,
      peerId: '56911112222',
      providerMessageId: 'wamid.OUT',
      text: 'ya te respondo',
    });
    expect(r?.timestamp?.getTime()).toBe(1_700_000_123_000);
  });

  it('ignora entrantes y salientes no-texto', () => {
    expect(toOutboundEcho(inboundEvent({ id: 'wamid.1', text: { body: 'hola' } }))).toBeNull();
    expect(
      toOutboundEcho({
        phone_number_id: PNID,
        message: { id: 'wamid.2', type: 'image', to: '569', kapso: { direction: 'outbound' } },
      }),
    ).toBeNull();
  });
});

describe('eventsFrom', () => {
  it('devuelve el evento único cuando no hay batch', () => {
    const ev = inboundEvent({ id: 'wamid.1', text: { body: 'hola' } });
    expect(eventsFrom(ev)).toEqual([ev]);
  });

  it('desarma el sobre batcheado', () => {
    const a = inboundEvent({ id: 'wamid.1', text: { body: 'uno' } });
    const b = inboundEvent({ id: 'wamid.2', text: { body: 'dos' } });
    const events = eventsFrom({ batch: true, data: [a, b] });
    expect(events).toHaveLength(2);
    expect(events.map((e) => toInbound(e)?.text)).toEqual(['uno', 'dos']);
  });

  it('tolera un body vacío', () => {
    expect(eventsFrom(undefined)).toHaveLength(1);
    expect(toInbound(eventsFrom(undefined)[0]!)).toBeNull();
  });
});
