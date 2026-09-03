/**
 * `/v1/setup-links` — links de onboarding hospedado para CUALQUIER canal.
 *
 * Reemplaza (sin romperlos) a los alias por canal
 * `POST /v1/{whatsapp|instagram|slack}/setup-links`. Email no usa links: su
 * dirección se crea directo con `POST /v1/email/addresses`.
 */
import { Prisma, type ChannelKind, type ProviderKey } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';

import {
  createSetupSession,
  publicSetupLink,
  revokeSetupSession,
  SETUP_TTL_MS,
  type SetupTheme,
} from '../../core/setup.service';
import { resolveTenant } from '../../core/tenants.service';
import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { pagination, queryString, wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';

const CHANNEL_PROVIDER: Record<string, { channel: ChannelKind; provider: ProviderKey }> = {
  whatsapp: { channel: 'WHATSAPP', provider: 'KAPSO' },
  instagram: { channel: 'INSTAGRAM', provider: 'INSTAGRAM' },
  slack: { channel: 'SLACK', provider: 'SLACK' },
};

/** Colores + marca de la página hospedada (claves estilo Kapso theme_config). */
export const ThemeSchema = z
  .object({
    primaryColor: z.string().max(64).optional(),
    primaryForegroundColor: z.string().max(64).optional(),
    backgroundColor: z.string().max(64).optional(),
    textColor: z.string().max(64).optional(),
    mutedTextColor: z.string().max(64).optional(),
    cardColor: z.string().max(64).optional(),
    mutedColor: z.string().max(64).optional(),
    borderColor: z.string().max(64).optional(),
    secondaryColor: z.string().max(64).optional(),
    secondaryForegroundColor: z.string().max(64).optional(),
    destructiveColor: z.string().max(64).optional(),
    destructiveForegroundColor: z.string().max(64).optional(),
    brandName: z.string().max(80).optional(),
    logoUrl: z.string().url().max(500).optional(),
  })
  .strict();

export const LanguageSchema = z.enum(['es', 'en', 'pt']);

const CreateSchema = z.object({
  channel: z.enum(['whatsapp', 'instagram', 'slack', 'email']),
  customer: z.object({ ref: z.string().min(1).max(200), name: z.string().min(1).max(200).optional() }),
  returnUrl: z.string().url().optional(),
  failureUrl: z.string().url().optional(),
  theme: ThemeSchema.optional(),
  language: LanguageSchema.optional(),
  reconnectConnectionId: z.string().min(1).optional(),
  options: z
    .object({ connectionTypes: z.array(z.enum(['dedicated', 'coexistence'])).min(1).optional() })
    .optional(),
});

const PatchSchema = z.object({
  returnUrl: z.string().url().nullable().optional(),
  failureUrl: z.string().url().nullable().optional(),
  theme: ThemeSchema.nullable().optional(),
  language: LanguageSchema.nullable().optional(),
  expiresAt: z.string().datetime().optional(),
});

const STATUSES = ['active', 'used', 'expired', 'revoked'] as const;

export function v1SetupLinksRoutes(): Router {
  const router = Router();

  // POST /v1/setup-links
  router.post(
    '/setup-links',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const body = CreateSchema.parse(req.body);
      if (body.channel === 'email') {
        throw new AppError('BAD_REQUEST', 'email_uses_addresses_endpoint', { use: 'POST /v1/email/addresses' });
      }
      const target = CHANNEL_PROVIDER[body.channel];
      if (!target) throw new AppError('BAD_REQUEST', 'invalid_channel');

      const tenant = await resolveTenant(sub.id, body.customer.ref, body.customer.name);

      // Reconexión: la conexión tiene que ser de este cliente y estar ruteada acá.
      if (body.reconnectConnectionId) {
        const conn = await prisma.connection.findFirst({
          where: {
            id: body.reconnectConnectionId,
            tenantId: tenant.id,
            routes: { some: { subscriberId: sub.id, active: true } },
          },
          select: { id: true, channel: true },
        });
        if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
        if (conn.channel !== target.channel) throw new AppError('BAD_REQUEST', 'reconnect_mismatch');
      }

      const session = await createSetupSession({
        subscriberId: sub.id,
        tenantId: tenant.id,
        channel: target.channel,
        provider: target.provider,
        returnUrl: body.returnUrl ?? null,
        failureUrl: body.failureUrl ?? null,
        ...(body.theme ? { theme: body.theme as SetupTheme } : {}),
        language: body.language ?? null,
        reconnectConnectionId: body.reconnectConnectionId ?? null,
        ...(body.options?.connectionTypes ? { state: { connectionTypes: body.options.connectionTypes } } : {}),
      });

      const row = await prisma.setupSession.findUnique({ where: { id: session.id }, include: { tenant: true } });
      res.status(201).json({
        ...(row ? publicSetupLink(row) : session),
        // Compat con los alias por canal (que devolvían setupId).
        setupId: session.id,
        url: session.url,
        expiresAt: session.expiresAt,
        ttlMs: SETUP_TTL_MS,
      });
    }),
  );

  // GET /v1/setup-links?status=&customer=&channel=
  router.get(
    '/setup-links',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const { limit, cursor } = pagination(req, 50, 200);
      const status = queryString(req, 'status');
      if (status && !STATUSES.includes(status as (typeof STATUSES)[number])) {
        throw new AppError('BAD_REQUEST', 'invalid_status');
      }
      const customer = queryString(req, 'customer');
      const ref = customer
        ? await prisma.tenantRef.findUnique({
            where: { subscriberId_externalRef: { subscriberId: sub.id, externalRef: customer } },
            select: { tenantId: true },
          })
        : null;
      if (customer && !ref) throw new AppError('NOT_FOUND', 'customer_not_found');

      const rows = await prisma.setupSession.findMany({
        where: {
          subscriberId: sub.id,
          ...(status ? { status } : {}),
          ...(ref ? { tenantId: ref.tenantId } : {}),
        },
        include: { tenant: true },
        orderBy: { createdAt: 'desc' },
        take: limit,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      const last = rows.length === limit ? rows[rows.length - 1] : undefined;
      res.json({ setupLinks: rows.map((r) => publicSetupLink(r)), nextCursor: last ? last.id : null });
    }),
  );

  // GET /v1/setup-links/:id
  router.get(
    '/setup-links/:id',
    wrap(async (req, res) => {
      const row = await requireOwnSetupLink(req);
      res.json({ setupLink: publicSetupLink(row) });
    }),
  );

  // PATCH /v1/setup-links/:id
  router.patch(
    '/setup-links/:id',
    wrap(async (req, res) => {
      const row = await requireOwnSetupLink(req);
      const body = PatchSchema.parse(req.body);
      const updated = await prisma.setupSession.update({
        where: { id: row.id },
        data: {
          ...(body.returnUrl !== undefined ? { returnUrl: body.returnUrl } : {}),
          ...(body.failureUrl !== undefined ? { failureUrl: body.failureUrl } : {}),
          ...(body.theme !== undefined
            ? { theme: body.theme === null ? Prisma.DbNull : (body.theme as unknown as Prisma.InputJsonValue) }
            : {}),
          ...(body.language !== undefined ? { language: body.language } : {}),
          ...(body.expiresAt !== undefined ? { expiresAt: new Date(body.expiresAt) } : {}),
        },
        include: { tenant: true },
      });
      res.json({ setupLink: publicSetupLink(updated) });
    }),
  );

  // POST /v1/setup-links/:id/revoke
  router.post(
    '/setup-links/:id/revoke',
    wrap(async (req, res) => {
      const row = await requireOwnSetupLink(req);
      await revokeSetupSession(row.id);
      const fresh = await prisma.setupSession.findUnique({ where: { id: row.id }, include: { tenant: true } });
      res.json({ setupLink: fresh ? publicSetupLink(fresh) : null });
    }),
  );

  return router;
}

async function requireOwnSetupLink(req: Request) {
  const sub = subscriberOf(req);
  const id = req.params.id ?? '';
  const row = await prisma.setupSession.findFirst({ where: { id, subscriberId: sub.id }, include: { tenant: true } });
  if (!row) throw new AppError('NOT_FOUND', 'setup_link_not_found');
  return row;
}
