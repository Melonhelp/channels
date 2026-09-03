/**
 * Adjuntos entrantes. No se copian: se guarda una referencia (MediaRef.ref) y se
 * bajan del provider al momento de servirlos (GET /v1/media/:id).
 *
 * Camino: provider.fetchMedia(conn, ref) si el provider sabe bajarlo (Kapso
 * necesita su API key), si no, GET directo a `ref.url` con sus headers.
 * Tope duro de 25 MB y 20 s: los adjuntos se sirven en memoria.
 */
import type { Connection, MediaRef, Prisma } from '@prisma/client';

import { AppError } from '../shared/errors';
import { logger } from '../shared/logger';
import { prisma } from '../shared/prisma';

import { readStoredMedia } from './media-store';
import { findProvider, type FetchedMedia } from './providers/registry';

export const MEDIA_MAX_BYTES = 25 * 1024 * 1024;
export const MEDIA_TIMEOUT_MS = 20_000;

export interface MediaRefValue {
  provider?: string;
  id?: string;
  url?: string;
  headers?: Record<string, string>;
}

export interface FetchedMediaResult {
  buffer: Buffer;
  contentType: string;
  filename: string;
}

function refOf(media: MediaRef): MediaRefValue {
  return ((media.ref ?? {}) as Prisma.JsonObject) as MediaRefValue;
}

function fallbackName(media: MediaRef, contentType: string): string {
  if (media.filename) return media.filename;
  const ext = contentType.split(';')[0]?.split('/')[1]?.replace(/[^a-z0-9]/gi, '') ?? 'bin';
  return `${media.id}.${ext || 'bin'}`;
}

/** GET directo a la URL del adjunto (Meta/Resend firman URLs temporales). */
async function fetchDirect(url: string, headers?: Record<string, string>): Promise<FetchedMedia | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MEDIA_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      logger.warn({ url, status: res.status }, 'media: descarga directa falló');
      return null;
    }
    const declared = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > MEDIA_MAX_BYTES) {
      throw new AppError('UNPROCESSABLE', 'media_too_large', { size: declared, max: MEDIA_MAX_BYTES });
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    if (buffer.length > MEDIA_MAX_BYTES) {
      throw new AppError('UNPROCESSABLE', 'media_too_large', { size: buffer.length, max: MEDIA_MAX_BYTES });
    }
    return { buffer, contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
  } finally {
    clearTimeout(timer);
  }
}

/** Baja un adjunto por su id. `null` si no existe o el provider no lo devuelve. */
export async function fetchMedia(mediaId: string): Promise<FetchedMediaResult | null> {
  const media = await prisma.mediaRef.findUnique({ where: { id: mediaId }, include: { connection: true } });
  if (!media) return null;
  return fetchMediaRef(media, media.connection);
}

async function fetchMediaRef(media: MediaRef, conn: Connection): Promise<FetchedMediaResult | null> {
  const ref = refOf(media);
  const provider = findProvider(conn.provider);

  // 1) Copia local (media store): la URL del provider puede haber vencido.
  const stored = await readStoredMedia(media);
  if (stored) {
    const contentType = media.mime || 'application/octet-stream';
    return { buffer: stored, contentType, filename: fallbackName(media, contentType) };
  }

  let fetched: FetchedMedia | null = null;
  if (provider?.fetchMedia) {
    fetched = await provider.fetchMedia(conn, { id: ref.id, url: ref.url, headers: ref.headers });
  } else if (ref.url) {
    fetched = await fetchDirect(ref.url, ref.headers);
  } else {
    logger.warn({ mediaId: media.id, provider: conn.provider }, 'media: sin fetchMedia y sin url');
    return null;
  }
  if (!fetched) return null;

  const contentType = fetched.contentType || media.mime || 'application/octet-stream';
  return {
    buffer: fetched.buffer,
    contentType,
    filename: fetched.filename ?? fallbackName(media, contentType),
  };
}

/**
 * Igual que `fetchMedia` pero verificando que el suscriptor tenga una Route
 * hacia la conexión dueña del adjunto. Sin route → 404 (nunca 403: no se filtra
 * la existencia de adjuntos de otros).
 */
export async function requireMediaForSubscriber(mediaId: string, subscriberId: string): Promise<FetchedMediaResult> {
  const media = await prisma.mediaRef.findUnique({ where: { id: mediaId }, include: { connection: true } });
  if (!media) throw new AppError('NOT_FOUND', 'media_not_found');

  const route = await prisma.route.findUnique({
    where: { connectionId_subscriberId: { connectionId: media.connectionId, subscriberId } },
    select: { id: true },
  });
  if (!route) throw new AppError('NOT_FOUND', 'media_not_found');

  const fetched = await fetchMediaRef(media, media.connection);
  if (!fetched) throw new AppError('NOT_FOUND', 'media_unavailable');
  return fetched;
}
