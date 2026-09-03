/**
 * API pública de Instagram — `/v1/instagram/*` (Bearer API key del proyecto).
 *
 * Esta es la cara de producto. Un tercero pide un setup
 * link, su cliente conecta la cuenta en nuestra página hospedada, y a partir de
 * ahí recibe los DMs y comentarios por webhook firmado (Standard Webhooks) y
 * responde por acá. Documentación: `docs/INSTAGRAM_API.md`.
 *
 * Todas las rutas operan solo sobre conexiones **ruteadas al suscriptor que
 * llama** (`requireRoutedConnection`): una cuenta conectada por otro proyecto no
 * existe para vos (404, nunca 403).
 */
import type { Connection, Prisma } from '@prisma/client';
import type { Request } from 'express';
import { Router } from 'express';
import { z } from 'zod';

import { getCredentials, publicConnection, removeConnection } from '../../core/connections.service';
import { publicOutbound, sendMessage } from '../../core/messages.service';
import { createSetupSession, publicSetupLink, type SetupTheme } from '../../core/setup.service';
import { requireTenant, resolveTenant } from '../../core/tenants.service';
import { windowState } from '../../core/window';
import { subscriberOf } from '../../middleware/service-auth';
import { AppError } from '../../shared/errors';
import { queryString, wrap } from '../../shared/http';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

import {
  deleteComment,
  getAccountProfile,
  getIceBreakers,
  getPersistentMenu,
  listComments,
  replyToComment,
  setCommentHidden,
  setCommentsEnabled,
  setIceBreakers,
  setPersistentMenu,
  deleteIceBreakers,
  deletePersistentMenu,
  type IceBreakerGroup,
  type PersistentMenuGroup,
} from './client';
import {
  assertPrivateReplyAllowed,
  listStoredComments,
  markPrivateReplySent,
  publicComment,
  requireComment,
} from './comments';
import { instagramProvider, runHealth, type InstagramCredentials } from './provider';
import { reconcileConversations, refreshOne } from './refresh';
import { sendInstagramRich } from './send';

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

function tokenOf(conn: Connection): string {
  const token = getCredentials<InstagramCredentials>(conn)?.accessToken;
  if (!token) throw new AppError('UNPROCESSABLE', 'instagram_token_missing');
  return token;
}

function igUserId(conn: Connection): string {
  const meta = (conn.meta as Record<string, unknown> | null) ?? {};
  return typeof meta.igUserId === 'string' && meta.igUserId ? meta.igUserId : conn.externalId;
}

// ── Schemas ──────────────────────────────────────────────────────────────────

const ThemeSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional();

const SetupLinkSchema = z.object({
  // `customer` es el vocabulario público; `tenantRef` se mantiene por compat.
  tenantRef: z.string().min(1).max(191).optional(),
  customer: z.object({ ref: z.string().min(1).max(191), name: z.string().min(1).max(191).optional() }).optional(),
  tenantName: z.string().min(1).max(191).optional(),
  returnUrl: z.string().url().optional(),
  failureUrl: z.string().url().optional(),
  theme: ThemeSchema,
  language: z.enum(['es', 'en', 'pt']).optional(),
  reconnectConnectionId: z.string().min(1).max(64).optional(),
});

const ButtonSchema = z.object({
  type: z.enum(['web_url', 'postback']),
  title: z.string().min(1).max(20),
  url: z.string().url().optional(),
  payload: z.string().min(1).max(1000).optional(),
});

const SendSchema = z
  .object({
    to: z.string().min(1),
    text: z.string().min(1).max(4000).optional(),
    attachment: z.object({ type: z.enum(['image', 'audio', 'video', 'file']), url: z.string().url() }).optional(),
    action: z.enum(['mark_seen', 'typing_on', 'typing_off']).optional(),
    reaction: z
      .object({
        providerMessageId: z.string().min(1),
        emoji: z.string().min(1).max(8).optional(),
        action: z.enum(['react', 'unreact']).optional(),
      })
      .optional(),
    quickReplies: z
      .array(
        z.object({
          title: z.string().min(1).max(20),
          payload: z.string().min(1).max(1000),
          contentType: z.enum(['text', 'user_phone_number', 'user_email']).optional(),
        }),
      )
      .min(1)
      .max(13)
      .optional(),
    buttons: z.array(ButtonSchema).min(1).max(3).optional(),
    generic: z
      .array(
        z.object({
          title: z.string().min(1).max(80),
          subtitle: z.string().max(80).optional(),
          imageUrl: z.string().url().optional(),
          defaultActionUrl: z.string().url().optional(),
          buttons: z.array(ButtonSchema).max(3).optional(),
        }),
      )
      .min(1)
      .max(10)
      .optional(),
    humanAgent: z.boolean().optional(),
    /** `mid` del mensaje que se está citando. */
    replyTo: z.string().min(1).optional(),
  })
  .refine(
    (v) => Boolean(v.text || v.attachment || v.action || v.reaction || v.quickReplies || v.buttons || v.generic),
    { message: 'message_content_required' },
  );

const CommentTextSchema = z.object({ text: z.string().min(1).max(2000) });

const IceBreakersSchema = z.object({
  iceBreakers: z
    .array(
      z.object({
        locale: z.string().min(2).max(10).optional(),
        callToActions: z
          .array(z.object({ question: z.string().min(1).max(80), payload: z.string().min(1).max(1000) }))
          .min(1)
          .max(4),
      }),
    )
    .min(1)
    .max(20),
});

const PersistentMenuSchema = z.object({
  persistentMenu: z
    .array(
      z.object({
        locale: z.string().min(2).max(10).optional(),
        callToActions: z
          .array(
            z.object({
              type: z.enum(['postback', 'web_url']),
              title: z.string().min(1).max(30),
              payload: z.string().min(1).max(1000).optional(),
              url: z.string().url().optional(),
            }),
          )
          .min(1)
          .max(5),
      }),
    )
    .min(1)
    .max(20),
});

async function healthOf(conn: Connection): Promise<Record<string, unknown> | null> {
  try {
    return await runHealth(conn);
  } catch (err) {
    logger.warn({ err, connectionId: conn.id }, 'instagram v1: health falló');
    return null;
  }
}

// ── Router ───────────────────────────────────────────────────────────────────

export function instagramV1Routes(): Router {
  const r = Router();

  /** POST /v1/instagram/setup-links → link de onboarding hospedado (alias por canal). */
  r.post(
    '/setup-links',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const body = SetupLinkSchema.parse(req.body);
      const ref = body.customer?.ref ?? body.tenantRef;
      if (!ref) throw new AppError('BAD_REQUEST', 'customer_ref_required');
      const tenant = await resolveTenant(sub.id, ref, body.customer?.name ?? body.tenantName);

      // Reconexión: la conexión tiene que ser de este cliente, de Instagram y
      // estar ruteada acá. Si no, sería una vía para apuntar a cuentas ajenas.
      if (body.reconnectConnectionId) {
        const target = await prisma.connection.findFirst({
          where: {
            id: body.reconnectConnectionId,
            tenantId: tenant.id,
            channel: 'INSTAGRAM',
            routes: { some: { subscriberId: sub.id, active: true } },
          },
          select: { id: true },
        });
        if (!target) throw new AppError('NOT_FOUND', 'connection_not_found');
      }

      const session = await createSetupSession({
        subscriberId: sub.id,
        tenantId: tenant.id,
        channel: 'INSTAGRAM',
        provider: 'INSTAGRAM',
        returnUrl: body.returnUrl ?? null,
        failureUrl: body.failureUrl ?? null,
        ...(body.theme ? { theme: body.theme as SetupTheme } : {}),
        language: body.language ?? null,
        reconnectConnectionId: body.reconnectConnectionId ?? null,
      });
      const row = await prisma.setupSession.findUnique({ where: { id: session.id }, include: { tenant: true } });
      res.status(201).json({
        ...(row ? publicSetupLink(row) : session),
        setupId: session.id,
        url: session.url,
        expiresAt: session.expiresAt,
      });
    }),
  );

  /** GET /v1/instagram/accounts?tenantRef= → cuentas conectadas y ruteadas acá. */
  r.get(
    '/accounts',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const tenantRef = queryString(req, 'customer') ?? queryString(req, 'tenantRef');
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

  /** GET /v1/instagram/accounts/:id → detalle + último health conocido. */
  r.get(
    '/accounts/:id',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      res.json({
        account: publicConnection(conn),
        health: conn.lastHealth ?? null,
        healthCheckedAt: conn.lastHealthAt,
      });
    }),
  );

  /** POST /v1/instagram/accounts/:id/health → diagnóstico fresco contra Meta. */
  r.post(
    '/accounts/:id/health',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      res.json({ health: await healthOf(conn) });
    }),
  );

  /**
   * GET /v1/instagram/accounts/:id/profile → perfil de la cuenta en Instagram
   * (username, tipo de cuenta, seguidores, bio…). Va a Meta: no lo pongas en un
   * render loop.
   */
  r.get(
    '/accounts/:id/profile',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const profile = await getAccountProfile(tokenOf(conn));
      const meta = (conn.meta as Record<string, unknown> | null) ?? {};
      await prisma.connection.update({
        where: { id: conn.id },
        data: {
          meta: {
            ...meta,
            ...(profile.username ? { username: profile.username } : {}),
            ...(profile.name ? { name: profile.name } : {}),
            ...(profile.account_type ? { accountType: profile.account_type.toUpperCase() } : {}),
            ...(profile.profile_picture_url ? { profilePictureUrl: profile.profile_picture_url } : {}),
            ...(profile.followers_count !== undefined ? { followersCount: profile.followers_count } : {}),
            ...(profile.media_count !== undefined ? { mediaCount: profile.media_count } : {}),
          } as Prisma.InputJsonValue,
        },
      });
      res.json({
        profile: {
          igUserId: profile.user_id ?? igUserId(conn),
          appScopedId: profile.id ?? null,
          username: profile.username ?? null,
          name: profile.name ?? null,
          accountType: profile.account_type ?? null,
          profilePictureUrl: profile.profile_picture_url ?? null,
          followersCount: profile.followers_count ?? null,
          followsCount: profile.follows_count ?? null,
          mediaCount: profile.media_count ?? null,
          biography: profile.biography ?? null,
          website: profile.website ?? null,
        },
      });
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
   * POST /v1/instagram/accounts/:id/resubscribe → re-suscribe la cuenta a todos
   * los campos del webhook. Es el arreglo de "conectó pero no llega nada".
   */
  r.post(
    '/accounts/:id/resubscribe',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      await instagramProvider.resubscribe?.(conn);
      const fresh = await prisma.connection.findUnique({ where: { id: conn.id } });
      const meta = (fresh?.meta as Record<string, unknown> | null) ?? {};
      res.json({ ok: true, subscribedFields: meta.subscribedFields ?? [] });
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
   * POST /v1/instagram/accounts/:id/reconcile → red de seguridad contra la
   * pérdida silenciosa de webhooks (Conversations API, 2 llamadas/s).
   */
  r.post(
    '/accounts/:id/reconcile',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const limit = z.object({ limit: z.number().int().min(1).max(100).optional() }).parse(req.body ?? {}).limit;
      const summary = await reconcileConversations(conn.id, { ...(limit ? { limit } : {}) });
      res.json(summary);
    }),
  );

  /**
   * GET /v1/instagram/accounts/:id/contacts/:igsid → contacto + estado de la
   * ventana (lo que hay que consultar antes de responder).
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
          profileFetchedAt: contact.profileFetchedAt,
          lastInboundAt: contact.lastInboundAt,
          lastOutboundAt: contact.lastOutboundAt,
          humanAgentUntil: contact.humanAgentUntil,
        },
        window: windowState(conn.channel, contact.lastInboundAt, new Date(), contact.humanAgentUntil),
      });
    }),
  );

  /**
   * POST /v1/instagram/accounts/:id/messages → envío. Atajo de `POST /v1/messages`.
   *
   * text / attachment / action pasan por el núcleo (202, cola, `message.status`).
   * reaction / quickReplies / buttons / generic se despachan síncronos (ver
   * `send.ts`) y devuelven el estado final.
   */
  r.post(
    '/accounts/:id/messages',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const body = SendSchema.parse(req.body);

      const options = {
        ...(body.humanAgent !== undefined ? { humanAgent: body.humanAgent } : {}),
        ...(body.replyTo ? { replyTo: body.replyTo } : {}),
      };

      if (body.reaction || body.quickReplies || body.buttons || body.generic) {
        const kind = body.reaction ? 'reaction' : body.quickReplies ? 'quick_replies' : body.buttons ? 'buttons' : 'generic';
        const out = await sendInstagramRich({
          connectionId: conn.id,
          to: body.to,
          kind,
          ...(body.text ? { text: body.text } : {}),
          ...(body.reaction ? { reaction: body.reaction } : {}),
          ...(body.quickReplies ? { quickReplies: body.quickReplies } : {}),
          ...(body.buttons ? { buttons: body.buttons } : {}),
          ...(body.generic ? { generic: body.generic } : {}),
          ...(Object.keys(options).length ? { options } : {}),
          subscriberId: sub.id,
        });
        res.status(202).json(publicOutbound(out));
        return;
      }

      const out = await sendMessage({
        connectionId: conn.id,
        to: body.to,
        ...(body.text ? { text: body.text } : {}),
        ...(body.attachment ? { media: { url: body.attachment.url, kind: body.attachment.type } } : {}),
        ...(body.action ? { action: body.action } : {}),
        ...(Object.keys(options).length ? { options } : {}),
        subscriberId: sub.id,
      });

      res.status(202).json({ id: out.id, status: out.status });
    }),
  );

  // ── Comentarios ────────────────────────────────────────────────────────────

  /**
   * GET /v1/instagram/accounts/:id/comments?since=&limit=&cursor=&mediaId=
   *
   * Sirve desde nuestra tabla (el webhook `comments` los guarda). Con `mediaId`
   * consulta a Meta el hilo de ese post — útil para ver comentarios anteriores a
   * la conexión.
   */
  r.get(
    '/accounts/:id/comments',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const mediaId = queryString(req, 'mediaId');
      if (mediaId) {
        const comments = await listComments(mediaId, tokenOf(conn), Number(queryString(req, 'limit') ?? 50));
        res.json({ comments, source: 'instagram' });
        return;
      }
      const sinceRaw = queryString(req, 'since');
      const since = sinceRaw ? new Date(sinceRaw) : undefined;
      const limitRaw = Number(queryString(req, 'limit') ?? '');
      const result = await listStoredComments(conn.id, {
        ...(since && !Number.isNaN(since.getTime()) ? { since } : {}),
        ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {}),
        ...(queryString(req, 'cursor') ? { cursor: queryString(req, 'cursor') as string } : {}),
      });
      res.json({ ...result, source: 'channels' });
    }),
  );

  /** POST …/comments/:commentId/reply → responde EN EL HILO público. */
  r.post(
    '/accounts/:id/comments/:commentId/reply',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const { text } = CommentTextSchema.parse(req.body);
      const commentId = String(req.params.commentId);
      // Aceptamos tanto el id de Meta como el nuestro; a Meta va el suyo.
      const stored = await requireComment(conn.id, commentId).catch(() => null);
      const providerCommentId = stored?.providerCommentId ?? commentId;
      const created = await replyToComment(providerCommentId, text, tokenOf(conn));
      res.status(201).json({ id: created.id ?? null });
    }),
  );

  /** POST …/comments/:commentId/hide | /unhide → moderación. */
  for (const [path, hide] of [
    ['hide', true],
    ['unhide', false],
  ] as const) {
    r.post(
      `/accounts/:id/comments/:commentId/${path}`,
      wrap(async (req, res) => {
        const conn = await requireRoutedConnection(req, String(req.params.id));
        const commentId = String(req.params.commentId);
        const stored = await requireComment(conn.id, commentId).catch(() => null);
        const providerCommentId = stored?.providerCommentId ?? commentId;
        await setCommentHidden(providerCommentId, hide, tokenOf(conn));
        if (stored) await prisma.comment.update({ where: { id: stored.id }, data: { hidden: hide } });
        res.json({ ok: true, hidden: hide });
      }),
    );
  }

  /** DELETE …/comments/:commentId → solo comentarios autorados por la cuenta. */
  r.delete(
    '/accounts/:id/comments/:commentId',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const commentId = String(req.params.commentId);
      const stored = await requireComment(conn.id, commentId).catch(() => null);
      await deleteComment(stored?.providerCommentId ?? commentId, tokenOf(conn));
      res.status(204).end();
    }),
  );

  /**
   * POST …/comments/:commentId/private-reply → comentario → DM.
   *
   * Las dos reglas de Meta se aplican ANTES de llamar (el intento es único):
   * 7 días desde el comentario → 422 `private_reply_invalid`; ya respondido →
   * 422 `already_replied`.
   */
  r.post(
    '/accounts/:id/comments/:commentId/private-reply',
    wrap(async (req, res) => {
      const sub = subscriberOf(req);
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const { text } = CommentTextSchema.parse(req.body);
      const comment = await requireComment(conn.id, String(req.params.commentId));
      assertPrivateReplyAllowed(comment);

      const out = await sendInstagramRich({
        connectionId: conn.id,
        to: comment.fromId ?? `comment:${comment.providerCommentId}`,
        kind: 'private_reply',
        text,
        commentId: comment.providerCommentId,
        subscriberId: sub.id,
      });
      await markPrivateReplySent(comment.id);
      res.status(202).json({ ...publicOutbound(out), comment: publicComment(comment) });
    }),
  );

  /** POST …/media/:mediaId/comments-enabled { enabled } → abre/cierra comentarios. */
  r.post(
    '/accounts/:id/media/:mediaId/comments-enabled',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
      await setCommentsEnabled(String(req.params.mediaId), enabled, tokenOf(conn));
      res.json({ ok: true, enabled });
    }),
  );

  // ── messenger_profile: ice breakers y menú persistente ────────────────────

  /**
   * Ice breakers: las preguntas que Instagram muestra ANTES del primer mensaje.
   * Máx. 4 por idioma. Las respuestas llegan como `message.postback`.
   */
  r.get(
    '/accounts/:id/ice-breakers',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      res.json({ iceBreakers: await getIceBreakers(tokenOf(conn)) });
    }),
  );

  r.put(
    '/accounts/:id/ice-breakers',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const body = IceBreakersSchema.parse(req.body);
      const groups: IceBreakerGroup[] = body.iceBreakers.map((g) => ({
        ...(g.locale ? { locale: g.locale } : {}),
        call_to_actions: g.callToActions.map((c) => ({ question: c.question, payload: c.payload })),
      }));
      await setIceBreakers(igUserId(conn), groups, tokenOf(conn));
      res.json({ ok: true, iceBreakers: groups });
    }),
  );

  r.delete(
    '/accounts/:id/ice-breakers',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      await deleteIceBreakers(igUserId(conn), tokenOf(conn));
      res.status(204).end();
    }),
  );

  /** Menú persistente: máx. 5 ítems, sin anidar. No se refresca en chats abiertos. */
  r.get(
    '/accounts/:id/persistent-menu',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      res.json({ persistentMenu: await getPersistentMenu(tokenOf(conn)) });
    }),
  );

  r.put(
    '/accounts/:id/persistent-menu',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      const body = PersistentMenuSchema.parse(req.body);
      const groups: PersistentMenuGroup[] = body.persistentMenu.map((g) => ({
        ...(g.locale ? { locale: g.locale } : {}),
        call_to_actions: g.callToActions.map((c) => ({
          type: c.type,
          title: c.title,
          ...(c.payload ? { payload: c.payload } : {}),
          ...(c.url ? { url: c.url } : {}),
        })),
      }));
      await setPersistentMenu(igUserId(conn), groups, tokenOf(conn));
      res.json({ ok: true, persistentMenu: groups });
    }),
  );

  r.delete(
    '/accounts/:id/persistent-menu',
    wrap(async (req, res) => {
      const conn = await requireRoutedConnection(req, String(req.params.id));
      await deletePersistentMenu(igUserId(conn), tokenOf(conn));
      res.status(204).end();
    }),
  );

  return r;
}
