/**
 * Trabajos diferidos del intake.
 *
 *   echo-check      — un echo del provider se procesa con delay para darle tiempo
 *                     a nuestro propio envío a persistir su providerMessageId
 *                     (así `ingestInbound` lo descarta como eco propio).
 *   debounce-flush  — ráfagas: en vez de un evento por mensaje se entrega UNO con
 *                     el texto de todas las partes unidas por '\n' y `message.parts[]`.
 */
import type { Job } from 'bullmq';
import type { Prisma } from '@prisma/client';

import {
  buildMessageEvent,
  createDelivery,
  ingestInbound,
  loadConnection,
  tenantRefsBySubscriber,
} from '../../core/inbound.service';
import type { InboundInput } from '../../core/types';
import { newId } from '../../shared/ids';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

/** El input viaja por Redis: `timestamp` va como ISO y se reconstruye acá. */
export type SerializedInboundInput = Omit<InboundInput, 'timestamp'> & { timestamp?: string };

export async function handleEchoCheck(job: Job<{ input: SerializedInboundInput }>): Promise<void> {
  const raw = job.data.input;
  if (!raw) return;
  const { timestamp, ...rest } = raw;
  const input: InboundInput = {
    ...rest,
    ...(timestamp ? { timestamp: new Date(timestamp) } : {}),
  };
  const result = await ingestInbound(input);
  logger.debug(
    { connectionId: input.connectionId, providerMessageId: input.providerMessageId, status: result.status },
    'echo-check: procesado',
  );
}

export const DEBOUNCE_MAX_PARTS = 100;

export async function handleDebounceFlush(
  job: Job<{ connectionId: string; peerId: string; routeId: string }>,
): Promise<void> {
  const { connectionId, peerId, routeId } = job.data;

  const route = await prisma.route.findUnique({ where: { id: routeId }, include: { subscriber: true } });
  if (!route || !route.active || !route.subscriber.active) return;

  const conn = await loadConnection(connectionId);
  if (!conn) return;

  const contact = await prisma.contact.findUnique({ where: { connectionId_peerId: { connectionId, peerId } } });
  if (!contact) return;

  // Partes pendientes: entrantes de este contacto sin Delivery para este suscriptor.
  const parts = await prisma.inboundMessage.findMany({
    where: {
      connectionId,
      contactId: contact.id,
      direction: 'INBOUND',
      deliveries: { none: { subscriberId: route.subscriberId } },
    },
    orderBy: { receivedAt: 'asc' },
    take: DEBOUNCE_MAX_PARTS,
  });
  if (parts.length === 0) return;

  const last = parts[parts.length - 1];
  if (!last) return;

  const refBySub = await tenantRefsBySubscriber(conn.tenantId);
  const event = buildMessageEvent(conn, contact, last, refBySub.get(route.subscriberId) ?? null);
  if (event.message) {
    event.message.text = parts
      .map((p) => p.text)
      .filter((t) => t.length > 0)
      .join('\n');
    event.message.parts = parts.map((p) => ({
      id: p.id,
      providerMessageId: p.providerMessageId,
      text: p.text,
      timestamp: p.receivedAt.toISOString(),
    }));
    event.message.id = last.id;
  }

  const deliveryId = await createDelivery(event, route.subscriberId, route.id, last.id);

  // Las otras partes quedan marcadas como entregadas (dentro del evento coalescido)
  // para que un flush posterior no las vuelva a mandar.
  for (const part of parts) {
    if (part.id === last.id) continue;
    await prisma.delivery.create({
      data: {
        id: newId('dlv'),
        messageId: part.id,
        subscriberId: route.subscriberId,
        routeId: route.id,
        eventType: 'message.received',
        payload: { coalescedInto: event.id } as unknown as Prisma.InputJsonValue,
        status: 'DELIVERED',
        deliveredAt: new Date(),
      },
    });
  }

  logger.info(
    { connectionId, peerId, routeId, parts: parts.length, deliveryId },
    'debounce: ráfaga entregada en un solo evento',
  );
}
