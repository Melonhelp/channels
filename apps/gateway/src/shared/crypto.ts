import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { loadEnv } from '../config/env';
import { AppError } from './errors';

/**
 * Cifrado simétrico para credenciales persistidas. AES-256-GCM, blob base64
 * [IV(12) | TAG(16) | CIPHERTEXT]. Key: TOKEN_ENCRYPTION_KEY (32 bytes hex).
 * El layout es estable: otro servicio que comparta la key puede descifrar
 * estos blobs (útil en una migración de datos).
 */
const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

function key(): Buffer {
  const k = loadEnv().TOKEN_ENCRYPTION_KEY;
  if (!k) throw new AppError('INTERNAL', 'token_encryption_key_not_configured');
  return Buffer.from(k, 'hex');
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv(ALGO, key(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
}

export function decrypt(blob: string): string {
  const buf = Buffer.from(blob, 'base64');
  if (buf.length < IV_LEN + TAG_LEN) throw new AppError('INTERNAL', 'encrypted_blob_too_short');
  const decipher = createDecipheriv(ALGO, key(), buf.subarray(0, IV_LEN));
  decipher.setAuthTag(buf.subarray(IV_LEN, IV_LEN + TAG_LEN));
  return Buffer.concat([decipher.update(buf.subarray(IV_LEN + TAG_LEN)), decipher.final()]).toString('utf8');
}

export function encryptJson(value: unknown): string {
  return encrypt(JSON.stringify(value));
}

export function decryptJson<T>(blob: string): T {
  return JSON.parse(decrypt(blob)) as T;
}

/** SHA-256 hex (para hashear API keys). */
export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

/** Comparación timing-safe de dos strings (distinta longitud → false). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** HMAC-SHA256 hex. */
export function hmacHex(secret: string | Buffer, data: string | Buffer): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

// ── Firma de webhooks salientes (Channels → suscriptor) ──────────────────────
// Header: X-Channels-Signature: t=<unix seconds>,v1=<hex hmac(secret, `${t}.${body}`)>
// Anti-replay: el receptor rechaza |now - t| > 5 min.

export function signDelivery(secret: string, body: string, ts = Math.floor(Date.now() / 1000)): string {
  return `t=${ts},v1=${hmacHex(secret, `${ts}.${body}`)}`;
}

export function verifyDeliverySignature(
  secret: string,
  body: string,
  header: string | undefined,
  toleranceSec = 300,
): boolean {
  if (!header) return false;
  const parts: Record<string, string> = {};
  for (const p of header.split(',')) {
    const i = p.indexOf('=');
    if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  const ts = Number(parts.t);
  const sig = parts.v1;
  if (!Number.isFinite(ts) || !sig) return false;
  if (Math.abs(Date.now() / 1000 - ts) > toleranceSec) return false;
  return safeEqual(sig, hmacHex(secret, `${ts}.${body}`));
}

// ── Standard Webhooks (standardwebhooks.com) ─────────────────────────────────
// Headers: webhook-id, webhook-timestamp (unix s), webhook-version,
//          webhook-signature: `v1,<base64 hmac_sha256(secretBytes, "id.ts.body")>`
// El secreto `whsec_<base64>` se firma con los BYTES decodificados (spec); si no
// tiene el prefijo se usan los bytes utf8 del string tal cual.

export const STANDARD_WEBHOOK_PREFIX = 'whsec_';

/** Bytes de firma de un secreto `whsec_<base64>` (o utf8 si no lleva prefijo). */
export function webhookSecretBytes(secret: string): Buffer {
  if (secret.startsWith(STANDARD_WEBHOOK_PREFIX)) {
    return Buffer.from(secret.slice(STANDARD_WEBHOOK_PREFIX.length), 'base64');
  }
  return Buffer.from(secret, 'utf8');
}

/** Contenido del header `webhook-signature` para un evento. */
export function signStandardWebhook(secret: string, id: string, timestamp: number | string, body: string): string {
  const sig = createHmac('sha256', webhookSecretBytes(secret)).update(`${id}.${timestamp}.${body}`).digest('base64');
  return `v1,${sig}`;
}

export interface StandardWebhookHeaders {
  'webhook-id'?: string | undefined;
  'webhook-timestamp'?: string | undefined;
  'webhook-signature'?: string | undefined;
  [k: string]: string | string[] | undefined;
}

/**
 * Verifica un webhook Standard Webhooks. Acepta varias firmas separadas por
 * espacio (rotación de secretos): basta con que una coincida.
 */
export function verifyStandardWebhook(
  secret: string,
  headers: StandardWebhookHeaders,
  body: string,
  toleranceSec = 300,
): boolean {
  const pick = (name: string): string | undefined => {
    const v = headers[name] ?? headers[name.toUpperCase()];
    return Array.isArray(v) ? v[0] : v;
  };
  const id = pick('webhook-id');
  const ts = Number(pick('webhook-timestamp'));
  const header = pick('webhook-signature');
  if (!id || !header || !Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() / 1000 - ts) > toleranceSec) return false;

  const expected = signStandardWebhook(secret, id, ts, body).slice(3); // sin el "v1,"
  for (const part of header.split(' ')) {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) continue;
    if (safeEqual(value, expected)) return true;
  }
  return false;
}

/** API key de suscriptor: `chk_<prefix>_<secret>`; se persiste solo el hash. */
export function newApiKey(): { plaintext: string; prefix: string; hash: string } {
  const prefix = randomBytes(4).toString('hex');
  const secret = randomBytes(24).toString('base64url');
  const plaintext = `chk_${prefix}_${secret}`;
  return { plaintext, prefix, hash: sha256(plaintext) };
}

export function newWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}
