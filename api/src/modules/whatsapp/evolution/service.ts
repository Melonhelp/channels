/**
 * Alta de líneas de WhatsApp self-hosted (Evolution / Baileys).
 *
 * Crea la instancia en Evolution, guarda su token (cifrado en `credentials`) y
 * devuelve el QR para vincular el teléfono. La conexión nace PENDING y pasa a
 * ACTIVE cuando llega `connection.update: open` por el webhook.
 */
import type { Connection } from '@prisma/client';

import { loadEnv } from '../../../config/env';
import { upsertConnection } from '../../../core/connections.service';
import { AppError } from '../../../shared/errors';
import { randomToken } from '../../../shared/ids';
import { logger } from '../../../shared/logger';
import { prisma } from '../../../shared/prisma';

import { createInstance, fetchQrCode, instanceTokenOf, setWebhook } from './client';
import { evolutionWebhookUrl } from './provider';

export interface CreateEvolutionInput {
  tenantId: string;
  subscriberId: string;
  phoneNumber?: string;
}

export async function createEvolutionConnection(
  input: CreateEvolutionInput,
): Promise<{ connection: Connection; qrcode: string | null }> {
  const env = loadEnv();
  if (!env.FAKE_PROVIDERS && (!env.EVOLUTION_API_URL || !env.EVOLUTION_API_KEY)) {
    throw new AppError('INTERNAL', 'evolution_not_configured');
  }

  const tenant = await prisma.tenant.findUnique({ where: { id: input.tenantId }, select: { slug: true } });
  if (!tenant) throw new AppError('NOT_FOUND', 'tenant_not_found');

  const instanceName = `wa_${tenant.slug}_${randomToken(8)}`;
  const webhookUrl = evolutionWebhookUrl();
  const result = await createInstance({
    instanceName,
    ...(input.phoneNumber ? { phoneNumber: input.phoneNumber } : {}),
    webhookUrl,
    ...(env.EVOLUTION_WEBHOOK_TOKEN ? { webhookToken: env.EVOLUTION_WEBHOOK_TOKEN } : {}),
  });

  // Best-effort: algunas versiones de Evolution no aceptan el webhook inline en create.
  try {
    await setWebhook(instanceName, webhookUrl, env.EVOLUTION_WEBHOOK_TOKEN);
  } catch (err) {
    logger.warn({ err, instanceName }, 'evolution: setWebhook de respaldo falló');
  }

  const token = instanceTokenOf(result.hash);
  const connection = await upsertConnection({
    tenantId: input.tenantId,
    channel: 'WHATSAPP',
    provider: 'EVOLUTION',
    externalId: instanceName,
    displayName: input.phoneNumber ?? null,
    status: 'PENDING',
    ...(token ? { credentials: { instanceToken: token } } : {}),
    ...(input.phoneNumber ? { meta: { phoneNumber: input.phoneNumber } } : {}),
    subscriberIds: [input.subscriberId],
  });

  return { connection, qrcode: result.qrcode?.base64 ?? null };
}

/** QR vigente de una instancia (para re-escanear si la sesión se cayó). */
export async function getQr(connectionId: string): Promise<{ qrcode: string | null; status: string }> {
  const conn = await prisma.connection.findUnique({ where: { id: connectionId } });
  if (!conn || conn.provider !== 'EVOLUTION') throw new AppError('NOT_FOUND', 'connection_not_found');

  let qrcode: string | null = null;
  try {
    const r = await fetchQrCode(conn.externalId);
    qrcode = r.base64 ?? null;
  } catch (err) {
    logger.warn({ err, instance: conn.externalId }, 'evolution: fetch QR falló');
  }
  return { qrcode, status: conn.status };
}
