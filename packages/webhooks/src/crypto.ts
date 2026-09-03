/**
 * Dependency-free crypto helpers used by the webhook verifier.
 *
 * Resolution order for HMAC-SHA256:
 *   1. `node:crypto` (native, synchronous) when it can be reached — Node, Bun.
 *   2. `globalThis.crypto.subtle` (async only) — Workers, Deno, browsers.
 *   3. A small built-in SHA-256 implementation, so the *synchronous* API keeps
 *      working on runtimes that only expose the async Web Crypto API.
 *
 * All three produce identical bytes; the fallback exists purely so
 * `verifyWebhook()` can stay synchronous everywhere.
 */

export type Bytes = Uint8Array;

const textEncoder = new TextEncoder();

export function utf8(value: string): Bytes {
  return textEncoder.encode(value);
}

export function concatBytes(a: Bytes, b: Bytes): Bytes {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// ── hex / base64 (no Buffer, no atob dependency) ─────────────────────────────

const HEX = '0123456789abcdef';

export function toHex(bytes: Bytes): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] as number;
    out += HEX[b >> 4] + HEX[b & 15];
  }
  return out;
}

export function fromHex(value: string): Bytes | null {
  if (value.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(value)) return null;
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Bytes): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] as number;
    const b1 = i + 1 < bytes.length ? (bytes[i + 1] as number) : undefined;
    const b2 = i + 2 < bytes.length ? (bytes[i + 2] as number) : undefined;
    out += B64_ALPHABET[b0 >> 2];
    out += B64_ALPHABET[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
    out += b1 === undefined ? '=' : B64_ALPHABET[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)];
    out += b2 === undefined ? '=' : B64_ALPHABET[b2 & 63];
  }
  return out;
}

/** Decodes base64 **and** base64url, with or without padding. `null` if invalid. */
export function fromBase64(value: string): Bytes | null {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '').replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(normalized)) return null;
  if (normalized.length % 4 === 1) return null;

  const out = new Uint8Array(Math.floor((normalized.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const idx = B64_ALPHABET.indexOf(normalized[i] as string);
    if (idx < 0) return null;
    acc = (acc << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o] = (acc >> bits) & 0xff;
      o += 1;
    }
  }
  return out.subarray(0, o);
}

// ── SHA-256 (RFC 6234) — fallback for sync use on Web Crypto-only runtimes ───

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

export function sha256(message: Bytes): Bytes {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLength = message.length * 8;
  const padded = new Uint8Array((((message.length + 9) >> 6) + 1) << 6);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000), false);
  view.setUint32(padded.length - 4, bitLength >>> 0, false);

  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(offset + t * 4, false);
    for (let t = 16; t < 64; t += 1) {
      const x = w[t - 15] as number;
      const y = w[t - 2] as number;
      const s0 = (rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3)) >>> 0;
      const s1 = (rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10)) >>> 0;
      w[t] = ((w[t - 16] as number) + s0 + (w[t - 7] as number) + s1) >>> 0;
    }

    let a = h[0] as number;
    let b = h[1] as number;
    let c = h[2] as number;
    let d = h[3] as number;
    let e = h[4] as number;
    let f = h[5] as number;
    let g = h[6] as number;
    let hh = h[7] as number;

    for (let t = 0; t < 64; t += 1) {
      const s1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (hh + s1 + ch + (K[t] as number) + (w[t] as number)) >>> 0;
      const s0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (s0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    h[0] = ((h[0] as number) + a) >>> 0;
    h[1] = ((h[1] as number) + b) >>> 0;
    h[2] = ((h[2] as number) + c) >>> 0;
    h[3] = ((h[3] as number) + d) >>> 0;
    h[4] = ((h[4] as number) + e) >>> 0;
    h[5] = ((h[5] as number) + f) >>> 0;
    h[6] = ((h[6] as number) + g) >>> 0;
    h[7] = ((h[7] as number) + hh) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) outView.setUint32(i * 4, h[i] as number, false);
  return out;
}

function hmacSha256Js(key: Bytes, data: Bytes): Bytes {
  const blockSize = 64;
  let k = key;
  if (k.length > blockSize) k = sha256(k);
  const padded = new Uint8Array(blockSize);
  padded.set(k);

  const inner = new Uint8Array(blockSize);
  const outer = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i += 1) {
    const byte = padded[i] as number;
    inner[i] = byte ^ 0x36;
    outer[i] = byte ^ 0x5c;
  }
  return sha256(concatBytes(outer, sha256(concatBytes(inner, data))));
}

// ── node:crypto, when reachable ──────────────────────────────────────────────

interface NodeHmac {
  update(data: Uint8Array): NodeHmac;
  digest(): Uint8Array;
}
interface NodeCryptoLike {
  createHmac(algorithm: string, key: Uint8Array): NodeHmac;
  timingSafeEqual?(a: Uint8Array, b: Uint8Array): boolean;
}

/** The slice of Web Crypto used here — declared locally so no DOM lib is needed. */
interface SubtleCryptoLike {
  importKey(
    format: 'raw',
    keyData: Uint8Array,
    algorithm: { name: string; hash: string },
    extractable: boolean,
    keyUsages: string[],
  ): Promise<unknown>;
  sign(algorithm: string, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
}

let nodeCrypto: NodeCryptoLike | null | undefined;

/**
 * Best-effort synchronous handle on `node:crypto`. `typeof require` never throws,
 * so this is safe in ESM bundles and on edge runtimes: it simply resolves to
 * `null` there and the JS fallback takes over.
 */
function getNodeCrypto(): NodeCryptoLike | null {
  if (nodeCrypto !== undefined) return nodeCrypto;
  nodeCrypto = null;
  try {
    const req: ((id: string) => unknown) | undefined =
      typeof require === 'function' ? (require as unknown as (id: string) => unknown) : undefined;
    if (req) {
      const mod = req('node:crypto') as NodeCryptoLike | undefined;
      if (mod && typeof mod.createHmac === 'function') nodeCrypto = mod;
    }
  } catch {
    nodeCrypto = null;
  }
  return nodeCrypto;
}

/** Synchronous HMAC-SHA256. Native when `node:crypto` is reachable. */
export function hmacSha256(key: Bytes, data: Bytes): Bytes {
  const nc = getNodeCrypto();
  if (nc) return new Uint8Array(nc.createHmac('sha256', key).update(data).digest());
  return hmacSha256Js(key, data);
}

/** Async HMAC-SHA256: `node:crypto` → Web Crypto `subtle` → JS fallback. */
export async function hmacSha256Async(key: Bytes, data: Bytes): Promise<Bytes> {
  const nc = getNodeCrypto();
  if (nc) return new Uint8Array(nc.createHmac('sha256', key).update(data).digest());

  const subtle = (globalThis as { crypto?: { subtle?: SubtleCryptoLike } }).crypto?.subtle;
  if (subtle) {
    const cryptoKey = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await subtle.sign('HMAC', cryptoKey, data));
  }
  return hmacSha256Js(key, data);
}

/** Constant-time byte comparison (length mismatch short-circuits, as everywhere). */
export function timingSafeEqualBytes(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) return false;
  const nc = getNodeCrypto();
  if (nc?.timingSafeEqual) {
    try {
      return nc.timingSafeEqual(a, b);
    } catch {
      /* fall through */
    }
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] as number) ^ (b[i] as number);
  return diff === 0;
}

/** Constant-time comparison of two ASCII strings. */
export function timingSafeEqualString(a: string, b: string): boolean {
  return timingSafeEqualBytes(utf8(a), utf8(b));
}

/**
 * Standard Webhooks secret → key bytes. `whsec_<base64>` is base64-decoded
 * (base64url accepted too); anything else is used as raw UTF-8, which is what the
 * gateway does for the legacy header.
 */
export function webhookSecretBytes(secret: string): Bytes {
  if (secret.startsWith('whsec_')) {
    const decoded = fromBase64(secret.slice('whsec_'.length));
    if (decoded) return decoded;
  }
  return utf8(secret);
}
