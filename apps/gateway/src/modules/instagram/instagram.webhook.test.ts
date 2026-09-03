import { createHmac } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { hmacHex } from '../../shared/crypto';

import { classifyComment, commentDate } from './comments';
import {
  buildExtra,
  classifyMessage,
  extractCommentChanges,
  extractMessagingEvents,
  mapAttachments,
  parseSignedRequest,
  seenReaction,
  verifyInstagramSignature,
} from './instagram.routes';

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
    expect(events[0]?.field).toBe('messages');
  });

  it('sigue parseando el formato `messaging` (Messenger)', () => {
    const entry = {
      id: 'acc',
      messaging: [{ sender: { id: 's' }, recipient: { id: 'r' }, message: { mid: 'm', text: 'hi' } }],
    };
    expect(extractMessagingEvents(entry)).toHaveLength(1);
  });

  it('acepta los demás campos de mensajería (reacciones, seen, postbacks, referral)', () => {
    const entry = {
      id: 'acc',
      changes: [
        { field: 'message_reactions', value: { sender: { id: 'p' }, reaction: { mid: 'm1', action: 'react' } } },
        { field: 'messaging_seen', value: { sender: { id: 'p' }, read: { mid: 'm1' } } },
        { field: 'messaging_postbacks', value: { sender: { id: 'p' }, postback: { title: 'Comprar' } } },
        { field: 'messaging_referral', value: { sender: { id: 'p' }, referral: { ref: 'promo' } } },
      ],
    };
    expect(extractMessagingEvents(entry).map((e) => e.field)).toEqual([
      'message_reactions',
      'messaging_seen',
      'messaging_postbacks',
      'messaging_referral',
    ]);
  });

  it('ignora changes de comentarios y entries vacíos', () => {
    expect(extractMessagingEvents({ id: 'acc', changes: [{ field: 'comments', value: { id: 'c1' } }] })).toHaveLength(0);
    expect(extractMessagingEvents({ id: 'acc' })).toHaveLength(0);
  });

  it('ordena por timestamp: Meta no garantiza el orden dentro del batch', () => {
    const entry = {
      id: 'acc',
      messaging: [
        { timestamp: 300, message: { mid: 'c' } },
        { timestamp: 100, message: { mid: 'a' } },
        { timestamp: 200, message: { mid: 'b' } },
      ],
    };
    expect(extractMessagingEvents(entry).map((e) => e.message?.mid)).toEqual(['a', 'b', 'c']);
  });

  it('marca los eventos de `standby` con su field (otra app controla el hilo)', () => {
    const entry = { id: 'acc', standby: [{ sender: { id: 'p' }, message: { mid: 'm' } }] };
    expect(extractMessagingEvents(entry)[0]?.field).toBe('standby');
  });
});

describe('extractCommentChanges', () => {
  it('devuelve comments y live_comments con su field', () => {
    const entry = {
      id: 'acc',
      changes: [
        { field: 'comments', value: { id: 'c1', text: 'hola' } },
        { field: 'live_comments', value: { id: 'c2', text: 'en vivo' } },
        { field: 'messages', value: { message: { mid: 'm' } } },
      ],
    };
    expect(extractCommentChanges(entry)).toEqual([
      { field: 'comments', value: { id: 'c1', text: 'hola' } },
      { field: 'live_comments', value: { id: 'c2', text: 'en vivo' } },
    ]);
  });

  it('tolera entries sin changes', () => {
    expect(extractCommentChanges({ id: 'acc' })).toHaveLength(0);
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

  it('marca todo con cache: las URLs de Meta viven 7 días', () => {
    const media = mapAttachments([{ type: 'image', payload: { url: 'https://cdn.example/i.jpg' } }]);
    expect(media[0]?.cache).toBe(true);
  });

  it('manda `file` para adjuntos genéricos y tipos desconocidos', () => {
    const media = mapAttachments([
      { type: 'file', payload: { url: 'https://cdn.example/doc.pdf' } },
      { type: 'ig_reel', payload: { url: 'https://cdn.example/reel' } },
    ]);
    expect(media.map((m) => m.kind)).toEqual(['file', 'file']);
    expect(media.every((m) => m.filename === undefined)).toBe(true);
  });

  it('etiqueta share / ig_post / story_mention', () => {
    const media = mapAttachments([
      { type: 'share', payload: { url: 'https://cdn.example/s' } },
      { type: 'ig_post', payload: { url: 'https://cdn.example/p' } },
      { type: 'story_mention', payload: { url: 'https://cdn.example/st' } },
    ]);
    expect(media.map((m) => m.filename)).toEqual(['share', 'share', 'story_mention']);
  });

  it('descarta adjuntos sin URL y tolera undefined', () => {
    expect(mapAttachments([{ type: 'image' }, { type: 'image', payload: {} }])).toHaveLength(0);
    expect(mapAttachments(undefined)).toHaveLength(0);
  });
});

describe('classifyMessage', () => {
  it('texto plano', () => {
    expect(classifyMessage({ message: { mid: 'm', text: 'hola' } })).toBe('text');
  });

  it('media cuando hay un adjunto con URL', () => {
    expect(
      classifyMessage({ message: { mid: 'm', attachments: [{ type: 'image', payload: { url: 'https://x/i.jpg' } }] } }),
    ).toBe('media');
  });

  it('story_reply cuando responde a una historia', () => {
    expect(
      classifyMessage({ message: { mid: 'm', text: '🔥', reply_to: { story: { id: 's1', url: 'https://x/s' } } } }),
    ).toBe('story_reply');
  });

  it('story_mention gana sobre media', () => {
    expect(
      classifyMessage({
        message: { mid: 'm', attachments: [{ type: 'story_mention', payload: { url: 'https://x/st' } }] },
      }),
    ).toBe('story_mention');
  });

  it('deleted y unsupported ganan sobre todo', () => {
    expect(classifyMessage({ message: { mid: 'm', is_deleted: true, text: 'x' } })).toBe('deleted');
    expect(classifyMessage({ message: { mid: 'm', is_unsupported: true } })).toBe('unsupported');
  });

  it('referral cuando el mensaje trae origen de anuncio', () => {
    expect(classifyMessage({ message: { mid: 'm', text: 'hola', referral: { ref: 'promo' } } })).toBe('referral');
  });

  it('postback y referral sin mensaje', () => {
    expect(classifyMessage({ postback: { title: 'Comprar', payload: 'BUY' } })).toBe('postback');
    expect(classifyMessage({ referral: { ref: 'promo' } })).toBe('referral');
    expect(classifyMessage({})).toBe('unsupported');
  });
});

describe('buildExtra', () => {
  it('arma story con id, url y link sticker', () => {
    const extra = buildExtra({
      message: { mid: 'm', reply_to: { story: { id: 's1', url: 'https://x/s', link_sticker_url: 'https://x/l' } } },
    });
    expect(extra?.story).toEqual({ id: 's1', url: 'https://x/s', linkStickerUrl: 'https://x/l' });
  });

  it('arma replyTo, quickReply, referral y postback', () => {
    expect(buildExtra({ message: { mid: 'm', reply_to: { mid: 'previo' } } })?.replyTo).toBe('previo');
    expect(buildExtra({ message: { mid: 'm', quick_reply: { payload: 'QR' } } })?.quickReply).toEqual({ payload: 'QR' });
    expect(buildExtra({ referral: { ref: 'promo', source: 'ADS' } })?.referral).toEqual({ ref: 'promo', source: 'ADS' });
    expect(buildExtra({ postback: { mid: 'm1', title: 'Comprar', payload: 'BUY' } })?.postback).toEqual({
      title: 'Comprar',
      payload: 'BUY',
      providerMessageId: 'm1',
    });
  });

  it('devuelve undefined cuando no hay nada que agregar', () => {
    expect(buildExtra({ message: { mid: 'm', text: 'hola' } })).toBeUndefined();
  });
});

describe('seenReaction', () => {
  it('deduplica el mismo mid+action (Meta reentrega 2–3 veces)', () => {
    const key = `test-${Date.now()}:m1:react:❤️`;
    expect(seenReaction(key)).toBe(false);
    expect(seenReaction(key)).toBe(true);
  });
});

describe('classifyComment', () => {
  it('live_comments es su propio kind', () => {
    expect(classifyComment('live_comments', { id: 'c', text: 'hola' }, 'melonhelp')).toBe('live_comment');
  });

  it('detecta la mención por el @usuario del negocio', () => {
    expect(classifyComment('comments', { id: 'c', text: 'miren esto @melonhelp' }, 'melonhelp')).toBe('mention');
    expect(classifyComment('comments', { id: 'c', text: 'miren esto @otracosa' }, 'melonhelp')).toBe('comment');
    expect(classifyComment('comments', { id: 'c', text: 'sin arrobas' }, null)).toBe('comment');
  });
});

describe('commentDate', () => {
  it('acepta epoch en segundos, en milisegundos e ISO', () => {
    expect(commentDate({ created_time: 1527459824 }).toISOString()).toBe('2018-05-27T22:23:44.000Z');
    expect(commentDate({ created_time: 1527459824000 }).toISOString()).toBe('2018-05-27T22:23:44.000Z');
    expect(commentDate({ timestamp: '2026-09-03T10:00:00.000Z' }).toISOString()).toBe('2026-09-03T10:00:00.000Z');
  });

  it('usa el fallback si no hay fecha usable', () => {
    const fallback = new Date('2026-01-01T00:00:00.000Z');
    expect(commentDate({}, fallback)).toBe(fallback);
    expect(commentDate({ timestamp: 'no-es-fecha' }, fallback)).toBe(fallback);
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

describe('parseSignedRequest', () => {
  const secret = 'app-secret';

  function sign(payload: unknown, withSecret = secret): string {
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = createHmac('sha256', withSecret).update(encoded).digest('base64url');
    return `${sig}.${encoded}`;
  }

  it('devuelve el payload cuando la firma valida', () => {
    const signed = sign({ user_id: '17841400000', algorithm: 'HMAC-SHA256', issued_at: 1700000000 });
    expect(parseSignedRequest(signed, secret)?.user_id).toBe('17841400000');
  });

  it('rechaza firma de otro secret, payload alterado y formatos rotos', () => {
    expect(parseSignedRequest(sign({ user_id: 'x' }, 'otro'), secret)).toBeNull();

    const signed = sign({ user_id: 'x' });
    const tampered = `${signed.split('.')[0]}.${Buffer.from('{"user_id":"y"}').toString('base64url')}`;
    expect(parseSignedRequest(tampered, secret)).toBeNull();

    expect(parseSignedRequest(undefined, secret)).toBeNull();
    expect(parseSignedRequest('sin-punto', secret)).toBeNull();
    expect(parseSignedRequest('.solo-payload', secret)).toBeNull();
    expect(parseSignedRequest(sign({ user_id: 'x' }), '')).toBeNull();
  });

  it('rechaza un payload que no es JSON', () => {
    const encoded = Buffer.from('no-json').toString('base64url');
    const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
    expect(parseSignedRequest(`${sig}.${encoded}`, secret)).toBeNull();
  });
});
