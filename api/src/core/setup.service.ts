/**
 * Onboarding hospedado (setup links). Un suscriptor pide un link para que SU
 * cliente conecte un canal; el cliente lo abre en el navegador, completa el
 * flujo del provider y vuelve al `returnUrl` con `?status=connected|failed`.
 *
 * El token de la sesión es su id (setup_…) y expira en 60 min.
 */
import type { ChannelKind, Prisma, ProviderKey, SetupSession, Subscriber, Tenant } from '@prisma/client';
import type { Response } from 'express';

import { loadEnv } from '../config/env';
import { newId } from '../shared/ids';
import { prisma } from '../shared/prisma';

import { channelSlug } from './types';

export const SETUP_TTL_MS = 60 * 60 * 1000;

export type SetupSessionWithRels = SetupSession & { tenant: Tenant; subscriber: Subscriber };

export interface CreateSetupInput {
  subscriberId: string;
  tenantId: string;
  channel: ChannelKind;
  provider?: ProviderKey;
  returnUrl?: string | null;
  state?: Record<string, unknown>;
}

export function setupUrl(channel: ChannelKind, id: string): string {
  return `${loadEnv().PUBLIC_URL}/connect/${channelSlug(channel)}/${id}`;
}

export async function createSetupSession(input: CreateSetupInput): Promise<{ id: string; url: string; expiresAt: Date }> {
  const id = newId('setup', 24);
  const expiresAt = new Date(Date.now() + SETUP_TTL_MS);
  await prisma.setupSession.create({
    data: {
      id,
      subscriberId: input.subscriberId,
      tenantId: input.tenantId,
      channel: input.channel,
      provider: input.provider ?? null,
      returnUrl: input.returnUrl ?? null,
      ...(input.state ? { state: input.state as Prisma.InputJsonValue } : {}),
      expiresAt,
    },
  });
  return { id, url: setupUrl(input.channel, id), expiresAt };
}

/** Sesión válida (pendiente y no vencida) o null. */
export async function loadSetupSession(id: string, channel?: ChannelKind): Promise<SetupSessionWithRels | null> {
  const s = await prisma.setupSession.findUnique({ where: { id }, include: { tenant: true, subscriber: true } });
  if (!s) return null;
  if (channel && s.channel !== channel) return null;
  if (s.status !== 'pending' || s.expiresAt < new Date()) return null;
  return s;
}

export async function updateSetupState(id: string, state: Record<string, unknown>): Promise<void> {
  const s = await prisma.setupSession.findUnique({ where: { id }, select: { state: true } });
  await prisma.setupSession.update({
    where: { id },
    data: { state: { ...((s?.state as Record<string, unknown> | null) ?? {}), ...state } as Prisma.InputJsonValue },
  });
}

export async function completeSetupSession(id: string, connectionId: string): Promise<void> {
  await prisma.setupSession.update({ where: { id }, data: { status: 'completed', connectionId } });
}

export async function failSetupSession(id: string, reason: string): Promise<void> {
  const s = await prisma.setupSession.findUnique({ where: { id }, select: { state: true } });
  await prisma.setupSession.update({
    where: { id },
    data: { status: 'failed', state: { ...((s?.state as Record<string, unknown> | null) ?? {}), reason } as Prisma.InputJsonValue },
  });
}

/**
 * Cierre del flujo: redirige al returnUrl del suscriptor con el resultado, o
 * muestra una página de resultado si no hay returnUrl.
 */
export function finishRedirect(
  session: Pick<SetupSession, 'returnUrl' | 'channel'>,
  res: Response,
  result: { status: 'connected' | 'failed'; connectionId?: string; reason?: string },
): void {
  if (session.returnUrl) {
    const url = new URL(session.returnUrl);
    url.searchParams.set('channels', result.status);
    url.searchParams.set('channel', channelSlug(session.channel));
    if (result.connectionId) url.searchParams.set('connectionId', result.connectionId);
    if (result.reason) url.searchParams.set('reason', result.reason);
    res.redirect(302, url.toString());
    return;
  }
  // Sin returnUrl (p. ej. link abierto desde la consola): página de resultado.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { renderResultPage } = require('../modules/connect/layout') as typeof import('../modules/connect/layout');
  res.status(result.status === 'connected' ? 200 : 400).type('html').send(renderResultPage(result));
}
