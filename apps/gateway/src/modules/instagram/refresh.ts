/**
 * Renovación de tokens de Instagram y reconciliación de conversaciones.
 *
 * **Tokens.** Los long-lived duran 60 días. Meta solo deja renovarlos si el
 * token tiene **más de 24 h de vida y todavía no venció**: una vez vencido no
 * hay refresh posible y el cliente tiene que volver a autorizar. Renovamos con
 * 15 días de margen (día ~45) — un cron caído una semana no cuesta la conexión.
 * Un `190` no se reintenta: significa que el token fue invalidado (cambio de
 * contraseña, app revocada) y solo se arregla con un re-OAuth.
 *
 * Las que ya vencieron se marcan EXPIRED (lo que emite `connection.updated` a
 * los suscriptores) para que la UI pida reconectar en vez de fallar en silencio
 * cada vez que alguien responde. Los eventos `connection.token_expiring` /
 * `token_expired` los emite el núcleo.
 *
 * **Reconciliación.** La pérdida silenciosa de webhooks de Instagram está
 * confirmada (reportes de entregas parciales desde feb-2026, sin fix). La
 * Conversations API es la red de seguridad: 2 llamadas/segundo y solo los ~20
 * mensajes más recientes por conversación, así que sirve para tapar agujeros,
 * no para importar historia.
 *
 * Lo llama el cron de `jobs/handlers/maintenance.handlers.ts` (03:30 UTC).
 */
import type { Connection } from '@prisma/client';

import { getCredentials, setConnectionStatus, setCredentials } from '../../core/connections.service';
import { ingestInbound } from '../../core/inbound.service';
import { AppError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

import { listConversations, refreshLongLivedToken } from './client';
import type { InstagramCredentials } from './provider';

/** Cuánto antes del vencimiento renovamos (día ~45 de 60). */
export const RENEW_BEFORE_MS = 15 * 24 * 60 * 60 * 1000;

export interface RefreshSummary {
  refreshed: number;
  expired: number;
  failed: number;
}

function tokenOf(conn: Connection): string | null {
  return getCredentials<InstagramCredentials>(conn)?.accessToken ?? null;
}

function igUserId(conn: Connection): string {
  const meta = (conn.meta as Record<string, unknown> | null) ?? {};
  return typeof meta.igUserId === 'string' && meta.igUserId ? meta.igUserId : conn.externalId;
}

/** Barrido diario: renueva lo que vence pronto y marca EXPIRED lo ya vencido. */
export async function refreshInstagramTokens(): Promise<RefreshSummary> {
  const now = new Date();
  const threshold = new Date(now.getTime() + RENEW_BEFORE_MS);
  const summary: RefreshSummary = { refreshed: 0, expired: 0, failed: 0 };

  const due = await prisma.connection.findMany({
    where: {
      provider: 'INSTAGRAM',
      status: 'ACTIVE',
      credentials: { not: null },
      tokenExpiresAt: { not: null, lte: threshold },
    },
  });
  if (due.length === 0) return summary;

  for (const conn of due) {
    // Ya vencido: no hay refresh posible, hay que reconectar.
    if (conn.tokenExpiresAt && conn.tokenExpiresAt <= now) {
      await setConnectionStatus(conn.id, 'EXPIRED', 'token_expired', { lastError: 'token_expired' });
      summary.expired += 1;
      logger.warn({ connectionId: conn.id }, 'instagram: token vencido — el cliente tiene que reconectar');
      continue;
    }

    const token = tokenOf(conn);
    if (!token) {
      summary.failed += 1;
      logger.warn({ connectionId: conn.id }, 'instagram: conexión ACTIVE sin token utilizable');
      continue;
    }

    try {
      const refreshed = await refreshLongLivedToken(token);
      await setCredentials(
        conn.id,
        { accessToken: refreshed.access_token },
        new Date(Date.now() + refreshed.expires_in * 1000),
      );
      await prisma.connection.update({ where: { id: conn.id }, data: { tokenNotifiedAt: null, lastError: null } });
      summary.refreshed += 1;
      logger.info({ connectionId: conn.id }, 'instagram: token renovado');
    } catch (err) {
      // 190: el token fue invalidado. Reintentar no sirve — se necesita re-OAuth.
      if (err instanceof AppError && err.message === 'instagram_token_invalid') {
        await setConnectionStatus(conn.id, 'EXPIRED', 'token_invalid', { lastError: 'instagram_token_invalid' });
        summary.expired += 1;
        logger.warn({ connectionId: conn.id }, 'instagram: token invalidado (190) — requiere reconexión');
        continue;
      }
      // Resto: quedan días de margen y puede ser un fallo transitorio de la API.
      summary.failed += 1;
      logger.error({ err, connectionId: conn.id }, 'instagram: falló la renovación');
    }
  }

  logger.info(summary, 'instagram: barrido de tokens terminado');
  return summary;
}

/**
 * Renovación manual de una conexión (`POST /v1/instagram/accounts/:id/refresh-token`).
 * Devuelve la conexión ya actualizada.
 */
export async function refreshOne(connectionId: string): Promise<Connection> {
  const conn = await prisma.connection.findUnique({ where: { id: connectionId } });
  if (!conn || conn.provider !== 'INSTAGRAM') throw new AppError('NOT_FOUND', 'connection_not_found');

  if (conn.tokenExpiresAt && conn.tokenExpiresAt <= new Date()) {
    await setConnectionStatus(conn.id, 'EXPIRED', 'token_expired', { lastError: 'token_expired' });
    throw new AppError('UNPROCESSABLE', 'instagram_token_expired');
  }

  const token = tokenOf(conn);
  if (!token) throw new AppError('UNPROCESSABLE', 'instagram_token_missing');

  try {
    const refreshed = await refreshLongLivedToken(token);
    await setCredentials(
      conn.id,
      { accessToken: refreshed.access_token },
      new Date(Date.now() + refreshed.expires_in * 1000),
    );
  } catch (err) {
    if (err instanceof AppError && err.message === 'instagram_token_invalid') {
      await setConnectionStatus(conn.id, 'EXPIRED', 'token_invalid', { lastError: 'instagram_token_invalid' });
    }
    throw err;
  }
  await prisma.connection.update({ where: { id: conn.id }, data: { tokenNotifiedAt: null } });
  // Si estaba EXPIRED pero el token seguía siendo renovable, vuelve a la vida.
  if (conn.status !== 'ACTIVE') await setConnectionStatus(conn.id, 'ACTIVE', 'token_refreshed', { lastError: null });

  return prisma.connection.findUniqueOrThrow({ where: { id: conn.id } });
}

// ── Reconciliación de conversaciones ────────────────────────────────────────

export interface ReconcileSummary {
  conversations: number;
  scanned: number;
  ingested: number;
}

/** Cuántas conversaciones mira por defecto una pasada de reconciliación. */
export const RECONCILE_DEFAULT_LIMIT = 20;

function conversationDate(iso: string | undefined): Date | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * Recupera del historial de Meta los mensajes ENTRANTES que el webhook no nos
 * entregó, y los mete al pipeline con `origin: 'backfill'` (el consumidor puede
 * distinguirlos de los de tiempo real).
 *
 * No trae adjuntos: la Conversations API devuelve solo el texto. Un mensaje que
 * era una foto entra como mensaje sin media — mejor eso que perderlo.
 */
export async function reconcileConversations(
  connectionId: string,
  opts: { limit?: number } = {},
): Promise<ReconcileSummary> {
  const conn = await prisma.connection.findUnique({ where: { id: connectionId } });
  if (!conn || conn.provider !== 'INSTAGRAM') throw new AppError('NOT_FOUND', 'connection_not_found');
  const token = tokenOf(conn);
  if (!token) throw new AppError('UNPROCESSABLE', 'instagram_token_missing');

  const wanted = Math.min(Math.max(opts.limit ?? RECONCILE_DEFAULT_LIMIT, 1), 100);
  const summary: ReconcileSummary = { conversations: 0, scanned: 0, ingested: 0 };
  const selfIds = new Set<string>([conn.externalId, igUserId(conn)]);

  let after: string | undefined;
  while (summary.conversations < wanted) {
    // El throttle de 2/s vive en el cliente: acá solo paginamos.
    const page = await listConversations(igUserId(conn), token, {
      limit: Math.min(wanted - summary.conversations, 50),
      ...(after ? { after } : {}),
    });
    if (page.conversations.length === 0) break;

    for (const conversation of page.conversations) {
      summary.conversations += 1;
      for (const msg of conversation.messages?.data ?? []) {
        if (!msg.id) continue;
        summary.scanned += 1;
        const fromId = msg.from?.id;
        // Los salientes ya los tenemos como OutboundMessage; los echoes de la app
        // nativa no se pueden distinguir acá, así que solo traemos entrantes.
        if (!fromId || selfIds.has(fromId)) continue;

        const exists = await prisma.inboundMessage.findUnique({
          where: { connectionId_providerMessageId: { connectionId: conn.id, providerMessageId: msg.id } },
          select: { id: true },
        });
        if (exists) continue;

        const timestamp = conversationDate(msg.created_time);
        const result = await ingestInbound({
          connectionId: conn.id,
          direction: 'inbound',
          origin: 'backfill',
          kind: 'text',
          providerMessageId: msg.id,
          peer: { id: fromId, ...(msg.from?.username ? { handle: msg.from.username } : {}) },
          text: msg.message ?? '',
          ...(timestamp ? { timestamp } : {}),
          raw: msg,
        });
        if (result.status === 'created') summary.ingested += 1;
      }
    }

    if (!page.after) break;
    after = page.after;
  }

  logger.info({ connectionId, ...summary }, 'instagram: reconciliación de conversaciones');
  return summary;
}

/**
 * Reconciliación nocturna de todas las cuentas activas. Exportada para que el
 * cron de mantenimiento la llame; secuencial a propósito (la Conversations API
 * admite 2 llamadas/segundo por cuenta y no queremos ráfagas).
 */
export async function reconcileAllInstagram(
  opts: { limitPerAccount?: number } = {},
): Promise<ReconcileSummary & { accounts: number }> {
  const conns = await prisma.connection.findMany({
    where: { provider: 'INSTAGRAM', status: 'ACTIVE', credentials: { not: null } },
    select: { id: true },
  });
  const total = { accounts: 0, conversations: 0, scanned: 0, ingested: 0 };
  for (const c of conns) {
    try {
      const s = await reconcileConversations(c.id, { limit: opts.limitPerAccount ?? RECONCILE_DEFAULT_LIMIT });
      total.accounts += 1;
      total.conversations += s.conversations;
      total.scanned += s.scanned;
      total.ingested += s.ingested;
    } catch (err) {
      logger.warn({ err, connectionId: c.id }, 'instagram: reconciliación fallida para una cuenta');
    }
  }
  logger.info(total, 'instagram: reconciliación nocturna terminada');
  return total;
}
