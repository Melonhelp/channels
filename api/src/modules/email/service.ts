/**
 * Alta de una conexión de email: genera la dirección de intake del tenant y la
 * deja ACTIVE. No hay OAuth ni página hospedada — la dirección existe desde el
 * momento en que se crea (Resend entrega todo `@EMAIL_INBOUND_DOMAIN`).
 */
import type { Connection } from '@prisma/client';

import { loadEnv } from '../../config/env';
import { upsertConnection } from '../../core/connections.service';
import { logger } from '../../shared/logger';

import { generateAddress } from './addresses';

export interface CreateEmailConnectionInput {
  tenantId: string;
  subscriberId: string;
  tenantName: string;
  /** Local-part propuesto por el cliente; se sanea y se desambigua igual. */
  localPart?: string;
}

export async function createEmailConnection(input: CreateEmailConnectionInput): Promise<Connection> {
  const domain = loadEnv().EMAIL_INBOUND_DOMAIN.toLowerCase();
  const address = await generateAddress(input.tenantName, input.localPart);

  const connection = await upsertConnection({
    tenantId: input.tenantId,
    channel: 'EMAIL',
    provider: 'RESEND',
    externalId: address,
    displayName: address,
    status: 'ACTIVE',
    meta: { domain },
    subscriberIds: [input.subscriberId],
  });

  logger.info({ connectionId: connection.id, address }, 'email: dirección de intake creada');
  return connection;
}
