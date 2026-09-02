/**
 * Pipeline de entrada: provider → InboundInput → InboundMessage + Contact +
 * MediaRef → Delivery por cada Route activa → job de entrega.
 *
 * Idempotente por (connectionId, providerMessageId): los providers reintentan
 * webhooks (Meta, Kapso, Svix) y el mismo mensaje puede llegar 2+ veces.
 *
 * Echo (direction 'echo'): si el providerMessageId coincide con un envío nuestro
 * (OutboundMessage.providerMessageId), es el eco de nuestro propio mensaje y se
 * descarta. Los providers encolan los echoes con delay (JOB.echoCheck) para dar
 * tiempo a que nuestro envío persista su id antes del chequeo.
 */
import type { Connection, Contact, InboundMessage, Prisma, Route, Subscriber, Tenant } from '@prisma/client';

import { loadEnv } from '../config/env';
import { deliveriesQueue, inboundQueue, JOB, safeJobId } from '../jobs/queues';
import { newId } from '../shared/ids';
import { logger } from '../shared/logger';
import { prisma } from '../shared/prisma';

import { findProvider } from './providers/registry';
import { channelSlug, type ChannelsEvent, type EventMedia, type InboundInput, type InboundThreadInput } from './types';
import { windowState } from './window';

export interface IngestResult {
  status: 'created' | 'duplicate' | 'echo_of_own' | 'connection_inactive';
  message?: InboundMessage;
  deliveries: string[];
}

export type RouteWithSubscriber = Route & { subscriber: Subscriber };
export type ConnWithTenant = Connection & { tenant: Tenant; routes: RouteWithSubscriber[] };

export async function loadConnection(id: string): Promise<ConnWithTenant | null> {
  return prisma.connection.findUnique({
    where: { id },
    include: { tenant: true, routes: { where: { active: true }, include: { subscriber: true } } },
  });
}

async function upsertContact(conn: Connection, input: InboundInput): Promise<Contact> {
  const now = input.timestamp ?? new Date();
  const existing = await prisma.contact.findUnique({
    where: { connectionId_peerId: { connectionId: conn.id, peerId: input.peer.id } },
  });
  const isInbound = input.direction === 'inbound';

  // Perfil: lo que venga en el input; si no hay nombre y el provider lo expone, lo pedimos (best-effort).
  let name = input.peer.name;
  let handle = input.peer.handle;
  let profile = input.peer.profile;
  if (!existing?.name && !name) {
    const provider = findProvider(conn.provider);
    if (provider?.fetchPeerProfile) {
      try {
        const p = await provider.fetchPeerProfile(conn, input.peer.id);
        name = p?.name ?? name;
        handle = p?.handle ?? handle;
        profile = p?.profile ?? profile;
      } catch (err) {
        logger.debug({ err, peer: input.peer.id }, 'inbound: fetchPeerProfile falló');
      }
    }
  }

  if (existing) {
    return prisma.contact.update({
      where: { id: existing.id },
      data: {
        ...(name && !existing.name ? { name } : {}),
        ...(handle && !existing.handle ? { handle } : {}),
        ...(profile ? { profile: profile as Prisma.InputJsonValue } : {}),
        ...(isInbound ? { lastInboundAt: now } : { lastOutboundAt: now }),
      },
    });
  }
  return prisma.contact.create({
    data: {
      id: newId('ct'),
      connectionId: conn.id,
      peerId: input.peer.id,
      name: name ?? null,
      handle: handle ?? null,
      ...(profile ? { profile: profile as Prisma.InputJsonValue } : {}),
      ...(isInbound ? { lastInboundAt: now } : { lastOutboundAt: now }),
    },
  });
}

export function mediaUrl(id: string): string {
  return `${loadEnv().PUBLIC_URL}/v1/media/${id}`;
}

/** Construye el body del evento para un suscriptor concreto (tenant.ref es el suyo). */
export function buildMessageEvent(
  conn: ConnWithTenant,
  contact: Contact,
  msg: InboundMessage,
  tenantRef: string | null,
): ChannelsEvent {
  const media = Array.isArray(msg.media) ? (msg.media as unknown as EventMedia[]) : [];
  const isEcho = msg.direction === 'ECHO';
  return {
    id: newId('dlv'),
    type: isEcho ? 'message.echo' : 'message.received',
    occurredAt: new Date().toISOString(),
    connection: {
      id: conn.id,
      channel: channelSlug(conn.channel),
      provider: conn.provider,
      externalId: conn.externalId,
      displayName: conn.displayName,
      status: conn.status,
    },
    tenant: { id: conn.tenantId, ref: tenantRef, name: conn.tenant.name },
    contact: { id: contact.id, peerId: contact.peerId, name: contact.name, handle: contact.handle },
    message: {
      id: msg.id,
      direction: isEcho ? 'echo' : 'inbound',
      providerMessageId: msg.providerMessageId,
      from: isEcho ? { id: conn.externalId, name: conn.displayName } : { id: contact.peerId, name: contact.name },
      to: isEcho ? { id: contact.peerId } : { id: conn.externalId },
      text: msg.text,
      media,
      thread: (msg.thread as InboundThreadInput | null) ?? null,
      timestamp: msg.receivedAt.toISOString(),
    },
    window: windowState(conn.channel, contact.lastInboundAt, new Date(), contact.humanAgentUntil),
  };
}

export async function tenantRefsBySubscriber(tenantId: string): Promise<Map<string, string>> {
  const refs = await prisma.tenantRef.findMany({ where: { tenantId } });
  return new Map(refs.map((r) => [r.subscriberId, r.externalRef]));
}

/** Persiste una Delivery y encola su job. */
export async function createDelivery(
  event: ChannelsEvent,
  subscriberId: string,
  routeId: string | null,
  messageId: string | null,
): Promise<string> {
  const delivery = await prisma.delivery.create({
    data: {
      id: event.id,
      messageId,
      subscriberId,
      routeId,
      eventType: event.type,
      payload: event as unknown as Prisma.InputJsonValue,
    },
  });
  await deliveriesQueue().add(JOB.deliver, { deliveryId: delivery.id }, { jobId: safeJobId(`deliver-${delivery.id}`), attempts: 1 });
  return delivery.id;
}

/**
 * Crea las Delivery (outbox) de un mensaje para cada Route activa y encola los
 * jobs. Si la ruta tiene debounce, en vez de entregar ya se programa un flush.
 */
export async function fanOutMessage(conn: ConnWithTenant, contact: Contact, msg: InboundMessage): Promise<string[]> {
  const ids: string[] = [];
  const refBySub = await tenantRefsBySubscriber(conn.tenantId);

  for (const route of conn.routes) {
    if (!route.subscriber.active) continue;
    const cfg = (route.config as { debounceSeconds?: number } | null) ?? {};
    const debounce =
      msg.direction === 'INBOUND' && typeof cfg.debounceSeconds === 'number' && cfg.debounceSeconds > 0
        ? cfg.debounceSeconds
        : 0;

    if (debounce > 0) {
      // Un solo flush por (ruta, contacto): cada mensaje nuevo reprograma el timer.
      const jobId = safeJobId(`debounce-${route.id}-${contact.id}`);
      const q = inboundQueue();
      const existing = await q.getJob(jobId);
      if (existing) await existing.remove().catch(() => undefined);
      await q.add(
        JOB.debounceFlush,
        { connectionId: conn.id, peerId: contact.peerId, routeId: route.id },
        { jobId, delay: debounce * 1000, attempts: 3 },
      );
      continue;
    }

    const event = buildMessageEvent(conn, contact, msg, refBySub.get(route.subscriberId) ?? null);
    ids.push(await createDelivery(event, route.subscriberId, route.id, msg.id));
  }
  return ids;
}

/**
 * Punto de entrada de todos los providers. Devuelve `duplicate` si ya se procesó.
 */
export async function ingestInbound(input: InboundInput): Promise<IngestResult> {
  const conn = await loadConnection(input.connectionId);
  if (!conn) throw new Error(`connection_not_found:${input.connectionId}`);

  if (conn.status !== 'ACTIVE') {
    // Auto-heal: si Kapso/Evolution entregan mensajes, la línea está viva. Para
    // Instagram/Slack un estado no-ACTIVE es deliberado (desconectada/expirada).
    if (conn.channel === 'WHATSAPP' && conn.status !== 'DISCONNECTED') {
      await prisma.connection.update({ where: { id: conn.id }, data: { status: 'ACTIVE' } });
      conn.status = 'ACTIVE';
    } else {
      logger.info({ connectionId: conn.id, status: conn.status }, 'inbound: conexión no activa — ignorado');
      return { status: 'connection_inactive', deliveries: [] };
    }
  }

  if (input.direction === 'echo') {
    const own = await prisma.outboundMessage.findFirst({
      where: { connectionId: conn.id, providerMessageId: input.providerMessageId },
      select: { id: true },
    });
    if (own) return { status: 'echo_of_own', deliveries: [] };
  }

  const dup = await prisma.inboundMessage.findUnique({
    where: { connectionId_providerMessageId: { connectionId: conn.id, providerMessageId: input.providerMessageId } },
  });
  if (dup) return { status: 'duplicate', message: dup, deliveries: [] };

  const contact = await upsertContact(conn, input);
  const receivedAt = input.timestamp ?? new Date();

  // MediaRefs primero para poder embeber sus URLs en el mensaje.
  const msgId = newId('msg');
  const mediaOut: EventMedia[] = [];
  for (const m of input.media ?? []) {
    const id = newId('med');
    await prisma.mediaRef.create({
      data: {
        id,
        connectionId: conn.id,
        messageId: msgId,
        kind: m.kind,
        mime: m.mime ?? null,
        filename: m.filename ?? null,
        size: m.size ?? null,
        ref: m.ref as unknown as Prisma.InputJsonValue,
      },
    });
    mediaOut.push({ id, kind: m.kind, mime: m.mime ?? null, filename: m.filename ?? null, size: m.size ?? null, url: mediaUrl(id) });
  }

  let rawTrimmed: Prisma.InputJsonValue | undefined;
  if (input.raw !== undefined) {
    const s = JSON.stringify(input.raw);
    rawTrimmed = s.length > 20_000 ? { truncated: true, head: s.slice(0, 20_000) } : (input.raw as Prisma.InputJsonValue);
  }

  let message: InboundMessage;
  try {
    message = await prisma.inboundMessage.create({
      data: {
        id: msgId,
        connectionId: conn.id,
        contactId: contact.id,
        direction: input.direction === 'echo' ? 'ECHO' : 'INBOUND',
        providerMessageId: input.providerMessageId,
        peerId: input.peer.id,
        text: input.text,
        ...(mediaOut.length ? { media: mediaOut as unknown as Prisma.InputJsonValue } : {}),
        ...(input.thread ? { thread: input.thread as unknown as Prisma.InputJsonValue } : {}),
        ...(rawTrimmed !== undefined ? { raw: rawTrimmed } : {}),
        receivedAt,
      },
    });
  } catch (err) {
    // Carrera entre dos webhooks del mismo mensaje.
    const again = await prisma.inboundMessage.findUnique({
      where: { connectionId_providerMessageId: { connectionId: conn.id, providerMessageId: input.providerMessageId } },
    });
    if (again) return { status: 'duplicate', message: again, deliveries: [] };
    throw err;
  }

  if (input.direction === 'inbound') {
    await prisma.connection.update({ where: { id: conn.id }, data: { lastInboundAt: receivedAt } });
  }

  const deliveries = await fanOutMessage(conn, contact, message);
  logger.info(
    { connectionId: conn.id, messageId: message.id, direction: message.direction, deliveries: deliveries.length },
    'inbound: mensaje ingresado',
  );
  return { status: 'created', message, deliveries };
}

/** Encola un echo con delay para el echo-check (ver cabecera). */
export async function enqueueEcho(input: InboundInput, delayMs = 4000): Promise<void> {
  await inboundQueue().add(
    JOB.echoCheck,
    { input: { ...input, timestamp: input.timestamp?.toISOString() } },
    { jobId: safeJobId(`echo-${input.connectionId}-${input.providerMessageId}`), delay: delayMs, attempts: 3 },
  );
}

/** Emite connection.updated a todos los suscriptores ruteados de una conexión. */
export async function emitConnectionUpdated(
  connectionId: string,
  change: { status: string; previous?: string; reason?: string },
): Promise<void> {
  const conn = await loadConnection(connectionId);
  if (!conn) return;
  const refBySub = await tenantRefsBySubscriber(conn.tenantId);
  for (const route of conn.routes) {
    if (!route.subscriber.active) continue;
    const event: ChannelsEvent = {
      id: newId('dlv'),
      type: 'connection.updated',
      occurredAt: new Date().toISOString(),
      connection: {
        id: conn.id,
        channel: channelSlug(conn.channel),
        provider: conn.provider,
        externalId: conn.externalId,
        displayName: conn.displayName,
        status: conn.status,
      },
      tenant: { id: conn.tenantId, ref: refBySub.get(route.subscriberId) ?? null, name: conn.tenant.name },
      change,
    };
    await createDelivery(event, route.subscriberId, route.id, null);
  }
}
