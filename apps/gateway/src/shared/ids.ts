import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Token aleatorio base62 de `len` chars (~5.95 bits por char). */
export function randomToken(len = 12): string {
  const bytes = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) out += ALPHABET[bytes[i]! % ALPHABET.length];
  return out;
}

export type IdPrefix =
  | 'sub'
  | 'ten'
  | 'tref'
  | 'conn'
  | 'rt'
  | 'ct'
  | 'msg'
  | 'dlv'
  | 'out'
  | 'med'
  | 'setup'
  | 'usg'
  | 'idem'
  | 'mem'
  | 'cmt';

/** Ids cortos y legibles con prefijo (`conn_ab12cd34ef56`). Nunca CUIDs en URLs. */
export function newId(prefix: IdPrefix, len = 12): string {
  return `${prefix}_${randomToken(len)}`;
}

/** Slug URL-safe a partir de un nombre. */
export function slugify(input: string, max = 40): string {
  const s = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max);
  return s || 'tenant';
}
