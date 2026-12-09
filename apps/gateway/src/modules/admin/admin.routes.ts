/**
 * Consola superadmin (`/admin`). SSO de la suite + PLATFORM_ADMIN_EMAILS.
 *
 * `GET /admin/access` queda FUERA del gate: la consola necesita saber si el
 * usuario logueado es superadmin para decidir qué mostrar (403 sería opaco).
 * Todo el resto exige requirePlatformAdmin y audita sus mutaciones.
 */
import type { ChannelKind, ProviderKey } from '@prisma/client';
import { Router } from 'express';
import { z } from 'zod';

import { loadEnv } from '../../config/env';
import { findProvider } from '../../core/providers/registry';
import { createSetupSession, publicSetupLink, revokeSetupSession, type SetupTheme } from '../../core/setup.service';
import { isPlatformAdmin, requirePlatformAdmin } from '../../middleware/platform-admin';
import { projectsOf } from '../../middleware/project-access';
import { requireConsoleAuth } from '../../middleware/console-auth';
import { AppError } from '../../shared/errors';
import { queryString, wrap } from '../../shared/http';
import { prisma } from '../../shared/prisma';
import { telemetryRoutes } from '../telemetry/telemetry.routes';
import { ThemeSchema } from '../v1/v1.setup-links.routes';

import { writeAudit } from './admin.audit';
import { adminConnectionsRoutes } from './admin.connections.routes';
import { adminDeliveriesRoutes } from './admin.deliveries.routes';
import { adminProjectsRoutes } from './admin.projects.routes';
import { adminSubscribersRoutes } from './admin.subscribers.routes';
import { adminTenantsRoutes } from './admin.tenants.routes';

interface ProviderRow {
  key: ProviderKey;
  channel: 'whatsapp' | 'instagram' | 'slack' | 'email';
  path: string;
  env: string[];
}

/** Tabla fija: qué webhook expone cada provider y qué env necesita. */
const PROVIDERS: ProviderRow[] = [
  { key: 'KAPSO', channel: 'whatsapp', path: '/webhooks/kapso', env: ['KAPSO_API_KEY', 'KAPSO_WEBHOOK_SECRET'] },
  {
    key: 'EVOLUTION',
    channel: 'whatsapp',
    path: '/webhooks/evolution',
    env: ['EVOLUTION_API_URL', 'EVOLUTION_API_KEY', 'EVOLUTION_WEBHOOK_TOKEN'],
  },
  {
    key: 'INSTAGRAM',
    channel: 'instagram',
    path: '/webhooks/instagram',
    env: ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET', 'INSTAGRAM_WEBHOOK_VERIFY_TOKEN'],
  },
  {
    key: 'SLACK',
    channel: 'slack',
    path: '/webhooks/slack/events',
    env: ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET', 'SLACK_SIGNING_SECRET'],
  },
  { key: 'RESEND', channel: 'email', path: '/webhooks/email/resend', env: ['RESEND_API_KEY', 'RESEND_WEBHOOK_SECRET'] },
];

const SETUP_PROVIDER: Record<string, { channel: ChannelKind; provider: ProviderKey }> = {
  whatsapp: { channel: 'WHATSAPP', provider: 'KAPSO' },
  instagram: { channel: 'INSTAGRAM', provider: 'INSTAGRAM' },
  slack: { channel: 'SLACK', provider: 'SLACK' },
};

const SetupLinkSchema = z.object({
  tenantId: z.string().min(1),
  channel: z.enum(['whatsapp', 'instagram', 'slack']),
  subscriberId: z.string().min(1),
  returnUrl: z.string().url().optional(),
  failureUrl: z.string().url().optional(),
  theme: ThemeSchema.optional(),
  language: z.enum(['es', 'en', 'pt']).optional(),
  reconnectConnectionId: z.string().min(1).optional(),
});

const SETUP_STATUSES = ['active', 'used', 'expired', 'revoked'] as const;

function zero<T extends string>(keys: readonly T[]): Record<T, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<T, number>;
}

export function adminRoutes(): Router {
  const router = Router();
  router.use(requireConsoleAuth);

  // Sin gate: la consola pregunta "¿qué soy?" antes de renderizar. Un usuario
  // que no es superadmin puede igual ser miembro de uno o más proyectos.
  router.get(
    '/access',
    wrap(async (req, res) => {
      res.json({
        isPlatformAdmin: isPlatformAdmin(req),
        email: req.auth?.email ?? null,
        projects: await projectsOf(req),
      });
    }),
  );

  // Consola por proyecto: superadmin O miembro (gate propio adentro).
  router.use(adminProjectsRoutes());

  router.use(requirePlatformAdmin);

  router.get(
    '/metrics',
    wrap(async (_req, res) => {
      const now = Date.now();
      const d24 = new Date(now - 24 * 60 * 60 * 1000);
      const d7 = new Date(now - 7 * 24 * 60 * 60 * 1000);

      const [
        total,
        byChannelRows,
        byStatusRows,
        inbound24h,
        inbound7d,
        outbound24h,
        outboundFailed24h,
        deliveryRows,
        delivered24h,
        subscribers,
        tenants,
      ] = await Promise.all([
        prisma.connection.count(),
        prisma.connection.groupBy({ by: ['channel'], _count: { _all: true } }),
        prisma.connection.groupBy({ by: ['status'], _count: { _all: true } }),
        prisma.inboundMessage.count({ where: { direction: 'INBOUND', receivedAt: { gte: d24 } } }),
        prisma.inboundMessage.count({ where: { direction: 'INBOUND', receivedAt: { gte: d7 } } }),
        prisma.outboundMessage.count({ where: { createdAt: { gte: d24 } } }),
        prisma.outboundMessage.count({ where: { createdAt: { gte: d24 }, status: 'FAILED' } }),
        prisma.delivery.groupBy({ by: ['status'], _count: { _all: true } }),
        prisma.delivery.count({ where: { status: 'DELIVERED', deliveredAt: { gte: d24 } } }),
        prisma.subscriber.count(),
        prisma.tenant.count(),
      ]);

      const byChannel = zero(['whatsapp', 'instagram', 'slack', 'email'] as const);
      for (const r of byChannelRows) {
        const key = r.channel.toLowerCase() as keyof typeof byChannel;
        byChannel[key] = r._count._all;
      }
      const byStatus = zero(['pending', 'active', 'expired', 'disconnected', 'error'] as const);
      for (const r of byStatusRows) {
        const key = r.status.toLowerCase() as keyof typeof byStatus;
        byStatus[key] = r._count._all;
      }
      const deliveryCounts = zero(['pending', 'failed', 'dead'] as const);
      for (const r of deliveryRows) {
        const key = r.status.toLowerCase();
        if (key === 'pending' || key === 'failed' || key === 'dead') deliveryCounts[key] = r._count._all;
      }

      res.json({
        connections: { total, byChannel, byStatus },
        messages: { inbound24h, inbound7d, outbound24h, outboundFailed24h },
        deliveries: { ...deliveryCounts, delivered24h },
        subscribers,
        tenants,
      });
    }),
  );

  router.get('/providers', (_req, res) => {
    const env = loadEnv() as unknown as Record<string, unknown>;
    const publicUrl = String(env.PUBLIC_URL ?? '');
    res.json({
      providers: PROVIDERS.map((p) => {
        const provider = findProvider(p.key);
        let enabled = false;
        try {
          enabled = provider?.enabled() ?? false;
        } catch {
          enabled = false;
        }
        return {
          key: p.key,
          channel: p.channel,
          enabled,
          webhookUrl: publicUrl ? `${publicUrl}${p.path}` : null,
          missingEnv: p.env.filter((name) => !env[name]),
        };
      }),
    });
  });

  router.use(adminSubscribersRoutes());
  router.use(adminTenantsRoutes());
  router.use(adminConnectionsRoutes());
  router.use(adminDeliveriesRoutes());
  router.use(telemetryRoutes());

  router.get(
    '/audit',
    wrap(async (req, res) => {
      const raw = Number(queryString(req, 'limit'));
      const limit = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 500) : 100;
      const entries = await prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: limit });
      res.json({ entries });
    }),
  );

  // GET /admin/setup-links?tenantId=&subscriberId=&status=
  router.get(
    '/setup-links',
    wrap(async (req, res) => {
      const tenantId = queryString(req, 'tenantId');
      const subscriberId = queryString(req, 'subscriberId');
      const status = queryString(req, 'status');
      if (status && !SETUP_STATUSES.includes(status as (typeof SETUP_STATUSES)[number])) {
        throw new AppError('BAD_REQUEST', 'invalid_status');
      }
      const rows = await prisma.setupSession.findMany({
        where: {
          ...(tenantId ? { tenantId } : {}),
          ...(subscriberId ? { subscriberId } : {}),
          ...(status ? { status } : {}),
        },
        include: { tenant: true, subscriber: { select: { id: true, name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      res.json({
        setupLinks: rows.map((r) => ({ ...publicSetupLink(r), subscriber: r.subscriber })),
      });
    }),
  );

  // Genera un link de onboarding hospedado para un tenant concreto.
  router.post(
    '/setup-links',
    wrap(async (req, res) => {
      const body = SetupLinkSchema.parse(req.body);
      const target = SETUP_PROVIDER[body.channel];
      if (!target) throw new AppError('BAD_REQUEST', 'invalid_channel');

      const [tenant, subscriber] = await Promise.all([
        prisma.tenant.findUnique({ where: { id: body.tenantId }, select: { id: true } }),
        prisma.subscriber.findUnique({ where: { id: body.subscriberId }, select: { id: true } }),
      ]);
      if (!tenant) throw new AppError('NOT_FOUND', 'tenant_not_found');
      if (!subscriber) throw new AppError('NOT_FOUND', 'subscriber_not_found');

      const session = await createSetupSession({
        subscriberId: body.subscriberId,
        tenantId: body.tenantId,
        channel: target.channel,
        provider: target.provider,
        returnUrl: body.returnUrl ?? null,
        failureUrl: body.failureUrl ?? null,
        ...(body.theme ? { theme: body.theme as SetupTheme } : {}),
        language: body.language ?? null,
        reconnectConnectionId: body.reconnectConnectionId ?? null,
      });
      await writeAudit(req, 'setup_link.create', session.id, { ...body });
      res.json({ id: session.id, url: session.url, expiresAt: session.expiresAt, status: session.status });
    }),
  );

  router.post(
    '/setup-links/:id/revoke',
    wrap(async (req, res) => {
      const id = req.params.id ?? '';
      const session = await revokeSetupSession(id);
      await writeAudit(req, 'setup_link.revoke', id);
      res.json({ setupLink: publicSetupLink(session) });
    }),
  );

  return router;
}
