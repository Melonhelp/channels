/**
 * API pública de WhatsApp — se monta en /v1/whatsapp (después de requireSubscriber).
 *
 *   POST /setup-links                      → link de onboarding hospedado (Kapso)
 *   POST /connections/:id/resolve          → resuelve un número todavía pendiente
 *   GET  /templates/examples               → catálogo de plantillas de ejemplo
 *   GET  /connections/:id/templates · POST → plantillas del WABA del cliente
 *   POST /connections/:id/backfill         → re-inyecta inbound perdidos (Kapso)
 *   POST /evolution/connections            → alta self-hosted (QR)
 *   GET  /evolution/connections/:id/qr     → QR vigente
 *
 * Toda conexión se toca solo si tiene una Route activa hacia el suscriptor que
 * llama (si no, 404: no existe para él).
 */
import type { Connection } from '@prisma/client';
import { Router, type Request } from 'express';
import { z } from 'zod';

import { publicConnection } from '../../core/connections.service';
import { ingestInbound } from '../../core/inbound.service';
import { createSetupSession } from '../../core/setup.service';
import { resolveTenant } from '../../core/tenants.service';
import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { wrap } from '../../shared/http';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

import { createEvolutionConnection, getQr } from './evolution/service';
import { listMessages } from './kapso/client';
import { toInbound, type KapsoMessage } from './kapso/kapso.routes';
import { resolveKapsoConnection } from './kapso/service';
import { createTemplateForConnection, EXAMPLE_TEMPLATES, listTemplatesForConnection } from './kapso/templates';

const SetupLinkSchema = z.object({
  tenantRef: z.string().min(1),
  tenantName: z.string().min(1).optional(),
  returnUrl: z.string().url().optional(),
  failureUrl: z.string().url().optional(),
  theme: z.record(z.unknown()).optional(),
  language: z.enum(['es', 'en', 'pt']).optional(),
  reconnectConnectionId: z.string().min(1).optional(),
  connectionTypes: z.array(z.enum(['dedicated', 'coexistence'])).min(1).optional(),
});

const TemplatePayloadSchema = z.object({
  name: z.string().min(1),
  category: z.enum(['UTILITY', 'MARKETING', 'AUTHENTICATION']),
  language: z.string().min(2),
  parameter_format: z.enum(['POSITIONAL', 'NAMED']).optional(),
  components: z.array(z.unknown()),
});

const CreateTemplateSchema = z
  .object({ exampleKey: z.string().min(1).optional(), payload: TemplatePayloadSchema.optional() })
  .refine((v) => Boolean(v.exampleKey || v.payload), { message: 'exampleKey_or_payload_required' });

const BackfillSchema = z.object({ sinceHours: z.coerce.number().int().min(1).max(720).default(48) });

const EvolutionConnectionSchema = z.object({
  tenantRef: z.string().min(1),
  tenantName: z.string().min(1).optional(),
  phoneNumber: z.string().min(5).optional(),
});

/** Conexión de WhatsApp con Route activa hacia el suscriptor que llama. */
export async function requireRoutedConnection(req: Request, id: string): Promise<Connection> {
  const subscriber = subscriberOf(req);
  const conn = await prisma.connection.findFirst({
    where: { id, channel: 'WHATSAPP', routes: { some: { subscriberId: subscriber.id, active: true } } },
  });
  if (!conn) throw new AppError('NOT_FOUND', 'connection_not_found');
  return conn;
}

const BACKFILL_MAX_PAGES = 30;

/**
 * Recupera inbound perdidos: Kapso no reenvía webhooks (solo reintenta ~2.5 min).
 * Se listan por la Platform API y se re-inyectan por el mismo pipeline
 * (idempotente por `providerMessageId`).
 */
async function backfillKapso(conn: Connection, sinceHours: number): Promise<{ imported: number; skipped: number }> {
  const sinceSec = Math.floor((Date.now() - sinceHours * 60 * 60 * 1000) / 1000);
  let after: string | undefined;
  let imported = 0;
  let skipped = 0;

  for (let page = 0; page < BACKFILL_MAX_PAGES; page += 1) {
    const res = await listMessages({ phoneNumberId: conn.externalId, direction: 'inbound', after, limit: 100 });
    const items = (res.data ?? []) as KapsoMessage[];
    if (items.length === 0) break;

    let reachedOld = false;
    for (const m of items) {
      // El historial viene de más nuevo a más viejo: fuera de ventana, cortamos.
      const ts = Number(m.timestamp ?? 0);
      if (ts && ts < sinceSec) {
        reachedOld = true;
        skipped += 1;
        continue;
      }
      const parsed = toInbound({ message: m, phone_number_id: conn.externalId });
      if (!parsed) {
        skipped += 1;
        continue;
      }
      try {
        const r = await ingestInbound({
          connectionId: conn.id,
          direction: 'inbound',
          providerMessageId: parsed.providerMessageId,
          peer: { id: parsed.peerId, ...(parsed.peerName ? { name: parsed.peerName } : {}) },
          text: parsed.text,
          ...(parsed.media ? { media: parsed.media } : {}),
          ...(parsed.timestamp ? { timestamp: parsed.timestamp } : {}),
          raw: m,
        });
        if (r.status === 'created') imported += 1;
        else skipped += 1;
      } catch (err) {
        logger.warn({ err, messageId: m.id }, 'kapso backfill: el intake falló para un mensaje');
        skipped += 1;
      }
    }

    const next = res.paging?.next ?? res.paging?.cursors?.after ?? undefined;
    if (reachedOld || !next) break;
    after = next;
  }

  logger.info({ connectionId: conn.id, sinceHours, imported, skipped }, 'kapso backfill: fin');
  return { imported, skipped };
}

export function whatsappV1Routes(): Router {
  const router = Router();

  // ── Onboarding hospedado (Kapso) ──────────────────────────────────────────
  router.post(
    '/setup-links',
    wrap(async (req, res) => {
      const body = SetupLinkSchema.parse(req.body);
      const subscriber = subscriberOf(req);
      const tenant = await resolveTenant(subscriber.id, body.tenantRef, body.tenantName);
      const session = await createSetupSession({
        subscriberId: subscriber.id,
        tenantId: tenant.id,
        channel: 'WHATSAPP',
        provider: 'KAPSO',
        returnUrl: body.returnUrl ?? null,
        failureUrl: body.failureUrl ?? null,
        ...(body.theme ? { theme: body.theme } : {}),
        language: body.language ?? null,
        reconnectConnectionId: body.reconnectConnectionId ?? null,
        ...(body.connectionTypes ? { state: { connectionTypes: body.connectionTypes } } : {}),
      });
      res.status(201).json({ setupId: session.id, url: session.url, expiresAt: session.expiresAt });
    }),
  );

  router.post(
    '/connections/:id/resolve',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      if (conn.provider !== 'KAPSO') throw new AppError('BAD_REQUEST', 'resolve_only_for_kapso');
      const resolved = await resolveKapsoConnection(conn.id);
      res.json({ id: resolved.id, status: resolved.status, displayName: resolved.displayName });
    }),
  );

  // ── Plantillas (Cloud API / Kapso) ────────────────────────────────────────
  router.get('/templates/examples', (_req, res) => {
    res.json({
      data: EXAMPLE_TEMPLATES.map((t) => ({
        key: t.key,
        title: t.title,
        description: t.description,
        payload: t.payload,
      })),
    });
  });

  router.get(
    '/connections/:id/templates',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      res.json({ data: await listTemplatesForConnection(conn) });
    }),
  );

  router.post(
    '/connections/:id/templates',
    wrap(async (req, res) => {
      const body = CreateTemplateSchema.parse(req.body);
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const template = await createTemplateForConnection(conn, {
        ...(body.exampleKey ? { exampleKey: body.exampleKey } : {}),
        ...(body.payload ? { payload: body.payload } : {}),
      });
      res.status(201).json(template);
    }),
  );

  // ── Backfill del historial (Kapso) ────────────────────────────────────────
  router.post(
    '/connections/:id/backfill',
    wrap(async (req, res) => {
      const body = BackfillSchema.parse(req.body ?? {});
      const conn = await requireRoutedConnection(req, String(req.params.id));
      if (conn.provider !== 'KAPSO') throw new AppError('BAD_REQUEST', 'backfill_only_for_kapso');
      res.json(await backfillKapso(conn, body.sinceHours));
    }),
  );

  // ── Evolution (self-hosted, QR) ───────────────────────────────────────────
  router.post(
    '/evolution/connections',
    wrap(async (req, res) => {
      const body = EvolutionConnectionSchema.parse(req.body);
      const subscriber = subscriberOf(req);
      const tenant = await resolveTenant(subscriber.id, body.tenantRef, body.tenantName);
      const { connection, qrcode } = await createEvolutionConnection({
        tenantId: tenant.id,
        subscriberId: subscriber.id,
        ...(body.phoneNumber ? { phoneNumber: body.phoneNumber } : {}),
      });
      res.status(201).json({ connection: publicConnection(connection), qrcode });
    }),
  );

  router.get(
    '/evolution/connections/:id/qr',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      if (conn.provider !== 'EVOLUTION') throw new AppError('BAD_REQUEST', 'qr_only_for_evolution');
      res.json(await getQr(conn.id));
    }),
  );

  return router;
}
