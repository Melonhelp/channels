import { describe, expect, it } from 'vitest';

import { hmacHex } from '../../shared/crypto';

import { extractMessagingEvents, mapAttachments, verifyInstagramSignature } from './instagram.routes';

describe('extractMessagingEvents', () => {
  it('parsea el formato `changes` (Instagram con login de Instagram)', () => {
    // La forma real que manda Meta (confirmada en producción).
    const entry = {
      id: '27942516802045274',
      time: 1527459824,
      changes: [
        {
          field: 'messages',
          value: {
            sender: { id: '12334' },
            recipient: { id: '23245' },
            timestamp: 1527459824000,
            message: { mid: 'm1', text: 'hola' },
          },
        },
      ],
    };
    const events = extractMessagingEvents(entry);
    expect(events).toHaveLength(1);
    expect(events[0]?.sender?.id).toBe('12334');
    expect(events[0]?.message?.text).toBe('hola');
  });

  it('sigue parseando el formato `messaging` (Messenger)', () => {
    const entry = {
      id: 'acc',
      messaging: [{ sender: { id: 's' }, recipient: { id: 'r' }, message: { mid: 'm', text: 'hi' } }],
    };
    expect(extractMessagingEvents(entry)).toHaveLength(1);
  });

  it('ignora changes de otros campos (ej. comments) y entries vacíos', () => {
    expect(
      extractMessagingEvents({ id: 'acc', changes: [{ field: 'comments', value: { sender: { id: 'x' } } }] }),
    ).toHaveLength(0);
    expect(extractMessagingEvents({ id: 'acc' })).toHaveLength(0);
  });

  it('combina ambos formatos si vinieran juntos', () => {
    const entry = {
      id: 'acc',
      messaging: [{ message: { mid: 'a', text: '1' } }],
      changes: [{ field: 'messages', value: { message: { mid: 'b', text: '2' } } }],
    };
    expect(extractMessagingEvents(entry)).toHaveLength(2);
  });
});

describe('mapAttachments', () => {
  it('mapea image/video/audio a su kind y conserva la URL como ref', () => {
    const media = mapAttachments([
      { type: 'image', payload: { url: 'https://cdn.example/i.jpg' } },
      { type: 'video', payload: { url: 'https://cdn.example/v.mp4' } },
      { type: 'audio', payload: { url: 'https://cdn.example/a.m4a' } },
    ]);
    expect(media.map((m) => m.kind)).toEqual(['image', 'video', 'audio']);
    expect(media[0]?.ref).toEqual({ provider: 'INSTAGRAM', url: 'https://cdn.example/i.jpg' });
  });

  it('manda `file` para adjuntos genéricos y tipos desconocidos', () => {
    const media = mapAttachments([
      { type: 'file', payload: { url: 'https://cdn.example/doc.pdf' } },
      { type: 'ig_reel', payload: { url: 'https://cdn.example/reel' } },
    ]);
    expect(media.map((m) => m.kind)).toEqual(['file', 'file']);
    expect(media.every((m) => m.filename === undefined)).toBe(true);
  });

  it('marca share y story_mention como archivo con filename `share`', () => {
    const media = mapAttachments([
      { type: 'share', payload: { url: 'https://cdn.example/s' } },
      { type: 'story_mention', payload: { url: 'https://cdn.example/st' } },
    ]);
    expect(media).toHaveLength(2);
    expect(media.every((m) => m.kind === 'file' && m.filename === 'share')).toBe(true);
  });

  it('descarta adjuntos sin URL y tolera undefined', () => {
    expect(mapAttachments([{ type: 'image' }, { type: 'image', payload: {} }])).toHaveLength(0);
    expect(mapAttachments(undefined)).toHaveLength(0);
  });
});

describe('verifyInstagramSignature', () => {
  const secret = 'app-secret';
  const raw = Buffer.from(JSON.stringify({ object: 'instagram', entry: [] }));
  const valid = `sha256=${hmacHex(secret, raw)}`;

  it('acepta la firma correcta', () => {
    expect(verifyInstagramSignature(raw, valid, secret)).toBe(true);
  });

  it('rechaza firma incorrecta, secret distinto y body alterado', () => {
    expect(verifyInstagramSignature(raw, `sha256=${'0'.repeat(64)}`, secret)).toBe(false);
    expect(verifyInstagramSignature(raw, valid, 'otro-secret')).toBe(false);
    expect(verifyInstagramSignature(Buffer.from('{}'), valid, secret)).toBe(false);
  });

  it('rechaza header ausente o mal formado (sin algo, algo distinto, sin hex)', () => {
    expect(verifyInstagramSignature(raw, undefined, secret)).toBe(false);
    expect(verifyInstagramSignature(raw, hmacHex(secret, raw), secret)).toBe(false);
    expect(verifyInstagramSignature(raw, `sha1=${hmacHex(secret, raw)}`, secret)).toBe(false);
    expect(verifyInstagramSignature(raw, 'sha256=', secret)).toBe(false);
  });
});
