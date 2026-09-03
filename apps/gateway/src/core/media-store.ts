/**
 * Media store: copia local de los adjuntos cuya URL en el provider es EFÍMERA
 * (Instagram: 7 días; stories: 24h). Los providers marcan esos adjuntos con
 * `cache: true` en el InboundMediaInput y el pipeline guarda los bytes al
 * recibirlos; GET /v1/media/:id sirve la copia si existe.
 *
 *   MEDIA_STORE=disk|none   (default disk)
 *   MEDIA_DIR=./data/media  (relativo al cwd del proceso)
 *
 * A propósito NO es S3: el OSS corre en una sola máquina. La interfaz
 * (storedKey opaco) deja lugar a un driver S3 sin migrar datos.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

import type { Connection, MediaRef } from '@prisma/client';

import { loadEnv } from '../config/env';
import { logger } from '../shared/logger';
import { prisma } from '../shared/prisma';

import { findProvider } from './providers/registry';

export const MEDIA_STORE_MAX_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

export function mediaStoreEnabled(): boolean {
  return loadEnv().MEDIA_STORE === 'disk';
}

export function mediaRoot(): string {
  return resolve(process.cwd(), loadEnv().MEDIA_DIR);
}

/** Ruta absoluta de una key. Rechaza keys que se escapen del root. */
export function mediaPath(key: string): string | null {
  const full = resolve(mediaRoot(), key);
  if (full !== mediaRoot() && !full.startsWith(mediaRoot() + sep)) return null;
  return full;
}

function extensionFor(mime: string | null, filename: string | null): string {
  const fromName = filename?.match(/\.([a-z0-9]{1,8})$/i)?.[1];
  if (fromName) return `.${fromName.toLowerCase()}`;
  const sub = mime?.split(';')[0]?.split('/')[1]?.replace(/[^a-z0-9]/gi, '');
  return sub ? `.${sub.toLowerCase()}` : '.bin';
}

/** Key estable y particionada por mes: `2026/09/med_xxx.jpg`. */
export function keyFor(media: Pick<MediaRef, 'id' | 'mime' | 'filename'>, now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${y}/${m}/${media.id}${extensionFor(media.mime, media.filename)}`;
}

interface RefValue {
  id?: string;
  url?: string;
  headers?: Record<string, string>;
}

async function fetchBytes(conn: Connection, ref: RefValue): Promise<{ buffer: Buffer; contentType: string } | null> {
  const provider = findProvider(conn.provider);
  if (provider?.fetchMedia) {
    const fetched = await provider.fetchMedia(conn, {
      ...(ref.id ? { id: ref.id } : {}),
      ...(ref.url ? { url: ref.url } : {}),
      ...(ref.headers ? { headers: ref.headers } : {}),
    });
    return fetched ? { buffer: fetched.buffer, contentType: fetched.contentType } : null;
  }
  if (!ref.url) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(ref.url, { ...(ref.headers ? { headers: ref.headers } : {}), signal: controller.signal });
    if (!res.ok) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Baja el adjunto y lo guarda en el store. Best-effort: devuelve la key o null
 * (nunca lanza; el adjunto se sigue pudiendo bajar del provider mientras viva).
 */
export async function storeMedia(mediaRefId: string): Promise<string | null> {
  if (!mediaStoreEnabled()) return null;
  const media = await prisma.mediaRef.findUnique({ where: { id: mediaRefId }, include: { connection: true } });
  if (!media) return null;
  if (media.storedKey) return media.storedKey;

  try {
    const fetched = await fetchBytes(media.connection, ((media.ref ?? {}) as RefValue) ?? {});
    if (!fetched) return null;
    if (fetched.buffer.length > MEDIA_STORE_MAX_BYTES) {
      logger.warn({ mediaId: media.id, size: fetched.buffer.length }, 'media-store: adjunto demasiado grande — no se copia');
      return null;
    }
    const key = keyFor(media);
    const path = mediaPath(key);
    if (!path) return null;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, fetched.buffer);
    await prisma.mediaRef.update({
      where: { id: media.id },
      data: {
        storedKey: key,
        storedAt: new Date(),
        ...(media.size ? {} : { size: fetched.buffer.length }),
        ...(media.mime ? {} : { mime: fetched.contentType.split(';')[0] ?? null }),
      },
    });
    logger.debug({ mediaId: media.id, key, size: fetched.buffer.length }, 'media-store: adjunto copiado');
    return key;
  } catch (err) {
    logger.warn({ err, mediaId: mediaRefId }, 'media-store: no se pudo copiar el adjunto');
    return null;
  }
}

/** Bytes guardados de un adjunto, o null si no hay copia (o se perdió). */
export async function readStoredMedia(media: Pick<MediaRef, 'id' | 'storedKey'>): Promise<Buffer | null> {
  if (!media.storedKey) return null;
  const path = mediaPath(media.storedKey);
  if (!path) return null;
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

/** Borra la copia local (retención). No toca la fila. */
export async function deleteStoredMedia(key: string): Promise<void> {
  const path = mediaPath(key);
  if (!path) return;
  await rm(path, { force: true }).catch(() => undefined);
}

/** Hash del contenido (diagnóstico / dedupe futuro). */
export function contentHash(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}
