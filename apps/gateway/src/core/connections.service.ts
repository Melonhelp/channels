/**
 * Ciclo de vida de conexiones. Los providers crean/activan conexiones por acá
 * (nunca con prisma directo) para que el ruteo y los eventos queden consistentes.
 */
import type { ChannelKind, Connection, ConnectionStatus, Prisma, ProviderKey } from '@prisma/client';

import { decryptJson, encryptJson } from '../shared/crypto';
import { AppError } from '../shared/errors';
import { newId } from '../shared/ids';
import { logger } from '../shared/logger';
import { prisma } from '../shared/prisma';

import { emitConnectionUpdated } from './inbound.service';
import { findProvider } from './providers/registry';

export interface UpsertConnectionInput {
  tenantId: string;
  channel: ChannelKind;
  provider: ProviderKey;
  externalId: string;
  displayName?: string | null;
  status?: ConnectionStatus;
  /** Se cifra. `undefined` = no tocar; `null` = borrar. */
  credentials?: Record<string, unknown> | null;
  tokenExpiresAt?: Date | null;
  meta?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  /** Suscriptores a los que rutear (se asegura una Route activa por cada uno). */
  subscriberIds?: string[];
}

/**
 * Crea la conexión o la actualiza si ya existe (misma clave `provider+externalId`).
 * Una conexión ya tomada por OTRO tenant se rechaza (409): una cuenta de IG / un
 * número no puede estar en dos empresas a la vez.
 */
export async function upsertConnection(input: UpsertConnectionInput): Promise<Connection> {
  const existing = await prisma.connection.findUnique({
    where: { provider_externalId: { provider: input.provider, externalId: input.externalId } },
  });
  if (existing && existing.tenantId !== input.tenantId) {
    throw new AppError('CONFLICT', 'connection_already_linked', { connectionId: existing.id });
  }

  const data = {
    channel: input.channel,
    ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.credentials === null
      ? { credentials: null }
      : input.credentials
        ? { credentials: encryptJson(input.credentials) }
        : {}),
    ...(input.tokenExpiresAt !== undefined ? { tokenExpiresAt: input.tokenExpiresAt } : {}),
    ...(input.meta ? { meta: { ...((existing?.meta as Record<string, unknown> | null) ?? {}), ...input.meta } as Prisma.InputJsonValue } : {}),
    ...(input.settings ? { settings: input.settings as Prisma.InputJsonValue } : {}),
    lastError: null,
  };

  const previous = existing?.status;
  const conn = existing
    ? await prisma.connection.update({ where: { id: existing.id }, data })
    : await prisma.connection.create({
        data: {
          id: newId('conn'),
          tenantId: input.tenantId,
          provider: input.provider,
          externalId: input.externalId,
          status: input.status ?? 'PENDING',
          ...data,
        },
      });

  for (const subscriberId of input.subscriberIds ?? []) await ensureRoute(conn.id, subscriberId);

  if (previous && previous !== conn.status) {
    await emitConnectionUpdated(conn.id, { status: conn.status, previous, reason: 'upsert' });
  }
  return conn;
}

export async function ensureRoute(
  connectionId: string,
  subscriberId: string,
  opts: {
    active?: boolean;
    webhookUrl?: string | null;
    config?: Record<string, unknown>;
  } = {},
): Promise<void> {
  await prisma.route.upsert({
    where: { connectionId_subscriberId: { connectionId, subscriberId } },
    create: {
      id: newId('rt'),
      connectionId,
      subscriberId,
      active: opts.active ?? true,
      webhookUrl: opts.webhookUrl ?? null,
      ...(opts.config ? { config: opts.config as Prisma.InputJsonValue } : {}),
    },
    update: {
      ...(opts.active !== undefined ? { active: opts.active } : {}),
      ...(opts.webhookUrl !== undefined ? { webhookUrl: opts.webhookUrl } : {}),
      ...(opts.config ? { config: opts.config as Prisma.InputJsonValue } : {}),
    },
  });
}

/** Cambia el estado y avisa a los suscriptores (connection.updated). */
export async function setConnectionStatus(
  id: string,
  status: ConnectionStatus,
  reason?: string,
  extra: { lastError?: string | null; credentials?: null } = {},
): Promise<Connection> {
  const before = await prisma.connection.findUnique({ where: { id } });
  if (!before) throw new AppError('NOT_FOUND', 'connection_not_found');
  const conn = await prisma.connection.update({
    where: { id },
    data: {
      status,
      ...(extra.lastError !== undefined ? { lastError: extra.lastError } : {}),
      ...(extra.credentials === null ? { credentials: null } : {}),
    },
  });
  if (before.status !== status) {
    await emitConnectionUpdated(id, { status, previous: before.status, ...(reason ? { reason } : {}) });
  }
  return conn;
}

export function getCredentials<T extends Record<string, unknown>>(conn: Connection): T | null {
  if (!conn.credentials) return null;
  try {
    return decryptJson<T>(conn.credentials);
  } catch (err) {
    logger.error({ err, connectionId: conn.id }, 'connections: no se pudieron descifrar las credenciales');
    return null;
  }
}

export async function setCredentials(
  connectionId: string,
  credentials: Record<string, unknown>,
  tokenExpiresAt?: Date | null,
): Promise<void> {
  await prisma.connection.update({
    where: { id: connectionId },
    data: { credentials: encryptJson(credentials), ...(tokenExpiresAt !== undefined ? { tokenExpiresAt } : {}) },
  });
}

/** Desconectar (soft): teardown en el provider, credenciales fuera, fila DISCONNECTED. */
export async function disconnectConnection(id: string, reason = 'disconnect'): Promise<Connection> {
  const conn = await prisma.connection.findUnique({ where: { id } });
  if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
  const provider = findProvider(conn.provider);
  if (provider?.disconnect) {
    try {
      await provider.disconnect(conn);
    } catch (err) {
      logger.warn({ err, connectionId: id }, 'connections: disconnect en el provider falló (se sigue)');
    }
  }
  return setConnectionStatus(id, 'DISCONNECTED', reason, { credentials: null });
}

/** Eliminar (hard): teardown en el provider + borra la fila (cascade a mensajes/rutas). */
export async function removeConnection(id: string): Promise<void> {
  const conn = await prisma.connection.findUnique({ where: { id } });
  if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
  const provider = findProvider(conn.provider);
  if (provider?.remove) {
    try {
      await provider.remove(conn);
    } catch (err) {
      logger.warn({ err, connectionId: id }, 'connections: remove en el provider falló (se borra igual)');
    }
  }
  await emitConnectionUpdated(id, { status: 'REMOVED', previous: conn.status, reason: 'remove' });
  await prisma.connection.delete({ where: { id } });
}

/** Ruteo del webhook: conexión por clave del provider. */
export async function findByExternalId(provider: ProviderKey, externalId: string): Promise<Connection | null> {
  return prisma.connection.findUnique({ where: { provider_externalId: { provider, externalId } } });
}

/** Vista pública de una conexión (sin credenciales). */
export function publicConnection(conn: Connection) {
  return {
    id: conn.id,
    tenantId: conn.tenantId,
    /** Alias público (CONTRACT: customer). */
    customerId: conn.tenantId,
    channel: conn.channel.toLowerCase(),
    provider: conn.provider,
    externalId: conn.externalId,
    displayName: conn.displayName,
    status: conn.status,
    meta: conn.meta ?? {},
    settings: conn.settings ?? {},
    tokenExpiresAt: conn.tokenExpiresAt,
    lastInboundAt: conn.lastInboundAt,
    lastHealth: conn.lastHealth ?? null,
    lastHealthAt: conn.lastHealthAt,
    lastError: conn.lastError,
    createdAt: conn.createdAt,
    updatedAt: conn.updatedAt,
  };
}

/**
 * Corre el health check del provider y lo persiste (`lastHealth`/`lastHealthAt`).
 * Un provider sin `health` devuelve `{ supported: false }` sin fallar.
 */
export async function runConnectionHealth(id: string): Promise<Record<string, unknown>> {
  const conn = await prisma.connection.findUnique({ where: { id } });
  if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
  const provider = findProvider(conn.provider);
  if (!provider?.health) return { supported: false, status: conn.status };

  let health: Record<string, unknown>;
  try {
    health = { ...(await provider.health(conn)), checkedAt: new Date().toISOString() };
  } catch (err) {
    health = { ok: false, error: err instanceof Error ? err.message : String(err), checkedAt: new Date().toISOString() };
  }
  await prisma.connection.update({
    where: { id },
    data: { lastHealth: health as Prisma.InputJsonValue, lastHealthAt: new Date() },
  });
  return health;
}
