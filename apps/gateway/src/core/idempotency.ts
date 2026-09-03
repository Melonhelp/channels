/**
 * `Idempotency-Key` (semántica Stripe) para POST /v1/messages.
 *
 *   misma key + mismo body  → se responde la respuesta guardada (replay)
 *   misma key + otro body   → 409 idempotency_key_reused
 *   sin key                 → nada, todo pasa derecho
 *
 * La respuesta se guarda 24h; el cron de mantenimiento limpia las vencidas.
 */
import type { Prisma } from '@prisma/client';

import { sha256 } from '../shared/crypto';
import { AppError } from '../shared/errors';
import { newId } from '../shared/ids';
import { logger } from '../shared/logger';
import { prisma } from '../shared/prisma';

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
export const IDEMPOTENCY_KEY_MAX = 255;

/**
 * JSON canónico: claves ordenadas en todos los niveles, `undefined` fuera. Dos
 * bodies equivalentes con distinto orden de claves dan el MISMO hash.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const parts = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${parts.join(',')}}`;
}

/** Hash del request para detectar reusos de key con otro contenido. */
export function requestHash(body: unknown): string {
  return sha256(canonicalJson(body));
}

export interface StoredResponse {
  status: number;
  body: unknown;
}

/**
 * Busca una respuesta guardada para (subscriber, key).
 *   null           → no hay: seguir con la operación
 *   StoredResponse → replay
 *   409            → la key ya se usó con otro body
 */
export async function replayIdempotent(
  subscriberId: string,
  key: string,
  hash: string,
): Promise<StoredResponse | null> {
  const existing = await prisma.idempotencyKey.findUnique({ where: { subscriberId_key: { subscriberId, key } } });
  if (!existing) return null;

  if (existing.expiresAt < new Date()) {
    await prisma.idempotencyKey.delete({ where: { id: existing.id } }).catch(() => undefined);
    return null;
  }
  if (existing.requestHash !== hash) {
    throw new AppError('CONFLICT', 'idempotency_key_reused', { key });
  }
  return { status: existing.status, body: existing.response };
}

/** Guarda la respuesta de una operación idempotente (best-effort). */
export async function rememberIdempotent(
  subscriberId: string,
  key: string,
  hash: string,
  response: StoredResponse,
): Promise<void> {
  const data = {
    requestHash: hash,
    status: response.status,
    response: (response.body ?? {}) as Prisma.InputJsonValue,
    expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
  };
  try {
    await prisma.idempotencyKey.upsert({
      where: { subscriberId_key: { subscriberId, key } },
      create: { id: newId('idem'), subscriberId, key, ...data },
      update: data,
    });
  } catch (err) {
    logger.warn({ err, subscriberId, key }, 'idempotency: no se pudo guardar la respuesta');
  }
}

/** Lee y valida el header. Devuelve null si no vino. */
export function idempotencyKeyOf(header: string | string[] | undefined): string | null {
  const raw = Array.isArray(header) ? header[0] : header;
  const key = raw?.trim();
  if (!key) return null;
  if (key.length > IDEMPOTENCY_KEY_MAX) throw new AppError('BAD_REQUEST', 'idempotency_key_too_long');
  return key;
}

/** Borra las keys vencidas (cron). */
export async function purgeExpiredIdempotencyKeys(now = new Date()): Promise<number> {
  const result = await prisma.idempotencyKey.deleteMany({ where: { expiresAt: { lt: now } } });
  return result.count;
}
