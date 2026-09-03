/**
 * API pública de Instagram — `/v1/instagram/*` (Bearer API key del suscriptor).
 *
 * Esta es la cara de producto. Un tercero pide un setup
 * link, su cliente conecta la cuenta en nuestra página hospedada, y a partir de
 * ahí recibe los DMs por webhook firmado y responde por `POST .../messages`.
 * Documentación: `docs/INSTAGRAM_API.md`.
 *
 * Todas las rutas operan solo sobre conexiones **ruteadas al suscriptor que
 * llama** (`requireRoutedConnection`): una cuenta conectada por otro producto no
 * existe para vos.
 */
import type { Connection, Prisma } from '@prisma/client';
import type { Request } from 'express';
import { Router } from 'express';
import { z } from 'zod';

import { publicConnection, removeConnection } from '../../core/connections.service';
import { sendMessage } from '../../core/messages.service';
import { createSetupSession } from '../../core/setup.service';
import { requireTenant, resolveTenant } from '../../core/tenants.service';
import { windowState } from '../../core/window';
import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { queryString, wrap } from '../../shared/http';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

import { instagramProvider } from './provider';
import { refreshOne } from './refresh';

/**
 * Conexión de Instagram visible para el suscriptor que llama. 404 (y no 403)
 * para no revelar la existencia de conexiones de otros.
 */
export async function requireRoutedConnection(
  req: Request,
  id: string,
  provider: 'INSTAGRAM' = 'INSTAGRAM',
): Promise<Connection> {
  const sub = subscriberOf(req);
  const conn = await prisma.connection.findUnique({ where: { id } });
  if (!conn || conn.provider !== provider) throw new AppError('NOT_FOUND', 'connection_not_found');
  const route = await prisma.route.findUnique({
    where: { connectionId_subscriberId: { connectionId: conn.id, subscriberId: sub.id } },
  });
  if (!route || !route.active) throw new AppError('NOT_FOUND', 'connection_not_found');
  return conn;
}

const SetupLinkSchema = z.object({
  tenantRef: z.string().min(1).max(191),
  tenantName: z.string().min(1).max(191).optional(),
  returnUrl: z.string().url().optional(),
});

const SendSchema = z
  .object({
    to: z.string().min(1),
    text: z.string().min(1).max(4000).optional(),
    attachment: z.object({ type: z.enum(['image', 'audio', 'video', 'file']), url: z.string().url() }).optional(),
    action: z.enum(['mark_seen', 'typing_on', 'typing_off']).optional(),
    humanAgent: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.text || v.attachment || v.action), {
    message: 'text_attachment_or_action_required',
  });

async function healthOf(conn: Connection): Promise<Record<string, unknown> | null> {
  try {
    return (await instagramProvider.health?.(conn)) ?? null;
  } catch (err) {
    logger.warn({ err, connectionId: conn.id }, 'instagram v1: health falló');
    return null;
  }
}

export function instagramV1Routes(): Router {
  const r = Router();

  /** POST /v1/instagram/setup-links → link de onboarding hospedado. */
  r.post(
    '/setup-links',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const body = SetupLinkSchema.parse(req.body);
      const tenant = await resolveTenant(sub.id, body.tenantRef, body.tenantName);
      const session = await createSetupSession({
        subscriberId: sub.id,
        tenantId: tenant.id,
        channel: 'INSTAGRAM',
        provider: 'INSTAGRAM',
        returnUrl: body.returnUrl ?? null,
      });
      res.status(201).json({ setupId: session.id, url: session.url, expiresAt: session.expiresAt });
    }),
  );

  /** GET /v1/instagram/accounts?tenantRef= → cuentas conectadas y ruteadas acá. */
  r.get(
    '/accounts',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const tenantRef = queryString(req, 'tenantRef');
      const tenant = tenantRef ? await requireTenant(sub.id, tenantRef) : null;
      const conns = await prisma.connection.findMany({
        where: {
          channel: 'INSTAGRAM',
          ...(tenant ? { tenantId: tenant.id } : {}),
          routes: { some: { subscriberId: sub.id, active: true } },
        },
        orderBy: { createdAt: 'desc' },
      });
      res.json({ accounts: conns.map(publicConnection) });
    }),
  );

  /** GET /v1/instagram/accounts/:id → detalle + diagnóstico en Meta. */
  r.get(
    '/accounts/:id',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      res.json({ account: publicConnection(conn), health: await healthOf(conn) });
    }),
  );

  /** POST /v1/instagram/accounts/:id/refresh-token → renueva el long-lived token. */
  r.post(
    '/accounts/:id/refresh-token',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const updated = await refreshOne(conn.id);
      res.json({ account: publicConnection(updated) });
    }),
  );

  /**
   * POST /v1/instagram/accounts/:id/resubscribe → re-suscribe la cuenta al campo
   * `messages`. Es el arreglo de "conectó pero no llega ningún DM".
   */
  r.post(
    '/accounts/:id/resubscribe',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      await instagramProvider.resubscribe?.(conn);
      res.json({ ok: true });
    }),
  );

  /** DELETE /v1/instagram/accounts/:id → desuscribe en Meta y borra la conexión. */
  r.delete(
    '/accounts/:id',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      await removeConnection(conn.id);
      res.status(204).end();
    }),
  );

  /**
   * GET /v1/instagram/accounts/:id/contacts/:igsid → contacto + estado de la
   * ventana de 24 h (lo que hay que consultar antes de responder).
   */
  r.get(
    '/accounts/:id/contacts/:igsid',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const peerId = String(req.params.igsid);
      let contact = await prisma.contact.findUnique({
        where: { connectionId_peerId: { connectionId: conn.id, peerId } },
      });
      if (!contact) throw new AppError('NOT_FOUND', 'contact_not_found');

      // Perfil fresco solo si nunca lo pudimos resolver (es una llamada a Meta).
      if (!contact.name && !contact.handle) {
        try {
          const profile = await instagramProvider.fetchPeerProfile?.(conn, peerId);
          if (profile && (profile.name || profile.handle)) {
            contact = await prisma.contact.update({
              where: { id: contact.id },
              data: {
                ...(profile.name ? { name: profile.name } : {}),
                ...(profile.handle ? { handle: profile.handle } : {}),
                ...(profile.profile ? { profile: profile.profile as Prisma.InputJsonValue } : {}),
              },
            });
          }
        } catch (err) {
          logger.debug({ err, connectionId: conn.id, peerId }, 'instagram v1: perfil no disponible');
        }
      }

      res.json({
        contact: {
          id: contact.id,
          peerId: contact.peerId,
          name: contact.name,
          handle: contact.handle,
          profile: contact.profile ?? {},
          lastInboundAt: contact.lastInboundAt,
          lastOutboundAt: contact.lastOutboundAt,
          humanAgentUntil: contact.humanAgentUntil,
        },
        window: windowState(conn.channel, contact.lastInboundAt, new Date(), contact.humanAgentUntil),
      });
    }),
  );

  /**
   * POST /v1/instagram/accounts/:id/messages → envío. Wrapper fino sobre el
   * núcleo: la validación de la ventana de 24 h, el OutboundMessage y la cola
   * viven en `core/messages.service` (422 `window_expired` si venció).
   */
  r.post(
    '/accounts/:id/messages',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const body = SendSchema.parse(req.body);

      const out = await sendMessage({
        connectionId: conn.id,
        to: body.to,
        ...(body.text ? { text: body.text } : {}),
        ...(body.attachment ? { media: { url: body.attachment.url, kind: body.attachment.type } } : {}),
        ...(body.action ? { action: body.action } : {}),
        ...(body.humanAgent !== undefined ? { options: { humanAgent: body.humanAgent } } : {}),
        subscriberId: sub.id,
      });

      res.status(202).json({ id: out.id, status: out.status });
    }),
  );

  return r;
}
