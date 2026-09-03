/**
 * Reglas de visibilidad de la API pública: un suscriptor solo ve conexiones a
 * las que tiene una Route activa. Sin route → 404 (no 403: no se filtra la
 * existencia de conexiones de otros).
 */
import type { Connection } from '@prisma/client';

import { AppError } from '../../shared/errors';
import { prisma } from '../../shared/prisma';

export async function requireRoutedConnection(subscriberId: string, connectionId: string): Promise<Connection> {
  const conn = await prisma.connection.findFirst({
    where: { id: connectionId, routes: { some: { subscriberId, active: true } } },
  });
  if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
  return conn;
}

/** Filtro Prisma reutilizable: conexiones ruteadas hacia este suscriptor. */
export function routedTo(subscriberId: string) {
  return { routes: { some: { subscriberId, active: true } } };
}
