/**
 * Ejecuta un OutboundMessage contra su provider.
 *
 * El estado final (SENT/FAILED) se persiste siempre; si el envío lo pidió un
 * suscriptor (subscriberId), además se le emite un evento `message.status`.
 * Los errores transitorios se relanzan para que BullMQ reintente; los de
 * negocio (422/404 del provider) no — reintentar no los va a arreglar.
 */
import type { Job } from 'bullmq';
import type { Connection, OutboundMessage } from '@prisma/client';

import { createDelivery, loadConnection, tenantRefsBySubscriber, type ConnWithTenant } from '../../core/inbound.service';
import type { OutboundPayload } from '../../core/messages.service';
import { getProvider, type SendResult } from '../../core/providers/registry';
import { channelSlug, type ChannelsEvent } from '../../core/types';
import { IG_HUMAN_AGENT_MS } from '../../core/window';
import { AppError } from '../../shared/errors';
import { newId } from '../../shared/ids';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

const ERROR_MAX = 2_000;

function errorText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.slice(0, ERROR_MAX);
}

/** Errores de negocio: no tiene sentido reintentarlos. */
function isTerminal(err: unknown): boolean {
  return err instanceof AppError && (err.code === 'UNPROCESSABLE' || err.code === 'NOT_FOUND');
}

/** Evento message.status hacia el suscriptor que pidió el envío. */
async function emitStatus(
  out: OutboundMessage,
  conn: ConnWithTenant,
  status: 'sent' | 'failed',
  providerMessageId?: string | null,
  error?: string,
): Promise<void> {
  if (!out.subscriberId) return;
  const refBySub = await tenantRefsBySubscriber(conn.tenantId);
  const event: ChannelsEvent = {
    id: newId('dlv'),
    type: 'message.status',
    occurredAt: new Date().toISOString(),
    connection: {
      id: conn.id,
      channel: channelSlug(conn.channel),
      provider: conn.provider,
      externalId: conn.externalId,
      displayName: conn.displayName,
      status: conn.status,
    },
    tenant: { id: conn.tenantId, ref: refBySub.get(out.subscriberId) ?? null, name: conn.tenant.name },
    delivery: {
      outboundMessageId: out.id,
      ...(providerMessageId ? { providerMessageId } : {}),
      status,
      ...(error ? { error } : {}),
    },
  };
  await createDelivery(event, out.subscriberId, null, null);
}

/** Actualiza la ventana saliente del contacto (y HUMAN_AGENT en Instagram). */
async function touchContact(conn: Connection, out: OutboundMessage, payload: OutboundPayload): Promise<void> {
  const now = new Date();
  const humanAgent = conn.channel === 'INSTAGRAM' && payload.options?.humanAgent === true;
  await prisma.contact.updateMany({
    where: { connectionId: conn.id, peerId: out.peerId },
    data: {
      lastOutboundAt: now,
      ...(humanAgent ? { humanAgentUntil: new Date(now.getTime() + IG_HUMAN_AGENT_MS) } : {}),
    },
  });
}

async function dispatch(
  conn: ConnWithTenant,
  out: OutboundMessage,
  payload: OutboundPayload,
): Promise<SendResult> {
  const provider = getProvider(conn.provider);
  const to = payload.to ?? out.peerId;

  switch (out.kind) {
    case 'text': {
      const text = payload.text ?? '';
      if (!text) throw new AppError('UNPROCESSABLE', 'empty_text');
      return provider.sendText(conn, to, text, payload.options);
    }
    case 'media': {
      if (!payload.media) throw new AppError('UNPROCESSABLE', 'media_missing');
      if (!provider.sendMedia) throw new AppError('UNPROCESSABLE', 'media_not_supported');
      return provider.sendMedia(conn, to, payload.media, payload.options);
    }
    case 'template': {
      if (!payload.template) throw new AppError('UNPROCESSABLE', 'template_missing');
      if (!provider.sendTemplate) throw new AppError('UNPROCESSABLE', 'template_not_supported');
      return provider.sendTemplate(conn, to, payload.template);
    }
    case 'action': {
      if (!payload.action) throw new AppError('UNPROCESSABLE', 'action_missing');
      if (!provider.sendAction) throw new AppError('UNPROCESSABLE', 'action_not_supported');
      await provider.sendAction(conn, to, payload.action);
      return {};
    }
    default:
      throw new AppError('UNPROCESSABLE', 'unknown_message_kind', { kind: out.kind });
  }
}

export async function handleSend(job: Job<{ outboundId: string }>): Promise<void> {
  const { outboundId } = job.data;
  const out = await prisma.outboundMessage.findUnique({ where: { id: outboundId } });
  if (!out) {
    logger.warn({ outboundId }, 'send: outbound inexistente');
    return;
  }
  if (out.status === 'SENT') return;

  const conn = await loadConnection(out.connectionId);
  if (!conn) {
    await prisma.outboundMessage.update({
      where: { id: out.id },
      data: { status: 'FAILED', error: 'connection_not_found' },
    });
    return;
  }

  const payload = ((out.payload ?? {}) as unknown) as OutboundPayload;

  try {
    const result = await dispatch(conn, out, payload);
    const sentAt = new Date();
    await prisma.outboundMessage.update({
      where: { id: out.id },
      data: {
        status: 'SENT',
        providerMessageId: result.providerMessageId ?? null,
        sentAt,
        error: null,
      },
    });
    await touchContact(conn, out, payload);
    await emitStatus(out, conn, 'sent', result.providerMessageId ?? null);
    logger.info(
      { outboundId: out.id, connectionId: conn.id, kind: out.kind, providerMessageId: result.providerMessageId },
      'send: enviado',
    );
  } catch (err) {
    const message = errorText(err);
    await prisma.outboundMessage.update({ where: { id: out.id }, data: { status: 'FAILED', error: message } });

    const terminal = isTerminal(err);
    const attemptsAllowed = job.opts?.attempts ?? 1;
    const lastAttempt = job.attemptsMade + 1 >= attemptsAllowed;
    // El evento message.status se emite una sola vez: cuando ya no habrá reintento.
    if (terminal || lastAttempt) await emitStatus(out, conn, 'failed', null, message);

    logger.warn({ outboundId: out.id, connectionId: conn.id, err: message, terminal }, 'send: falló');
    if (!terminal) throw err;
  }
}
