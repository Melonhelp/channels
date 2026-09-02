/**
 * Renovación de tokens de Instagram.
 *
 * Los long-lived tokens duran 60 días. Meta solo deja renovarlos si el token
 * tiene **más de 24 h de vida y todavía no venció**: una vez vencido no hay
 * refresh posible y el cliente tiene que volver a autorizar. Por eso corremos
 * con mucho margen (10 días antes) — un cron caído un par de días no cuesta la
 * conexión.
 *
 * Las que ya vencieron se marcan EXPIRED (lo que emite `connection.updated` a
 * los suscriptores) para que la UI pida reconectar en vez de fallar en silencio
 * cada vez que alguien responde.
 *
 * Lo llama el cron de `jobs/handlers/maintenance.handlers.ts` (03:30 UTC).
 */
import type { Connection } from '@prisma/client';

import { getCredentials, setConnectionStatus, setCredentials } from '../../core/connections.service';
import { AppError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

import { refreshLongLivedToken } from './client';
import type { InstagramCredentials } from './provider';

/** Cuánto antes del vencimiento renovamos. */
export const RENEW_BEFORE_MS = 10 * 24 * 60 * 60 * 1000;

export interface RefreshSummary {
  refreshed: number;
  expired: number;
  failed: number;
}

function tokenOf(conn: Connection): string | null {
  return getCredentials<InstagramCredentials>(conn)?.accessToken ?? null;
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
      summary.refreshed += 1;
      logger.info({ connectionId: conn.id }, 'instagram: token renovado');
    } catch (err) {
      // No marcamos EXPIRED todavía: quedan días de margen y puede ser un fallo
      // transitorio de la API. Si sigue fallando, el chequeo de arriba lo agarra.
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

  const refreshed = await refreshLongLivedToken(token);
  await setCredentials(
    conn.id,
    { accessToken: refreshed.access_token },
    new Date(Date.now() + refreshed.expires_in * 1000),
  );
  // Si estaba EXPIRED pero el token seguía siendo renovable, vuelve a la vida.
  if (conn.status !== 'ACTIVE') await setConnectionStatus(conn.id, 'ACTIVE', 'token_refreshed', { lastError: null });

  return prisma.connection.findUniqueOrThrow({ where: { id: conn.id } });
}
