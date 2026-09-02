/**
 * Onboarding de números de WhatsApp vía Kapso (Cloud API oficial).
 *
 * Flujo hospedado (`/connect/whatsapp/:token`):
 *   1. startKapsoConnect: crea/reusa el customer de Kapso (external_customer_id =
 *      Tenant.id de Channels), lo guarda en el estado de la sesión y genera un
 *      setup link (Embedded Signup de Meta) → redirige al cliente.
 *   2. El cliente conecta su número (dedicado o coexistencia) y vuelve a
 *      `/connect/whatsapp/:token/done`.
 *   3. finishKapsoConnect: lista los números del customer. Si Meta todavía no
 *      terminó el registro, muestra una página de espera con auto-refresh (hasta
 *      ~2 min). Cuando aparece: crea la Connection ACTIVE, registra el webhook
 *      por número y vuelve al returnUrl del suscriptor.
 *
 * No dependemos del webhook de lifecycle de Kapso: todo se resuelve por polling.
 */
import type { Connection } from '@prisma/client';
import type { Request, Response } from 'express';

import { loadEnv } from '../../../config/env';
import { upsertConnection } from '../../../core/connections.service';
import {
  completeSetupSession,
  failSetupSession,
  finishRedirect,
  updateSetupState,
  type SetupSessionWithRels,
} from '../../../core/setup.service';
import { AppError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { prisma } from '../../../shared/prisma';
import { renderPage } from '../../connect/layout';

import { createSetupLink, ensureCustomer, listCustomerNumbers, registerNumberWebhook, type KapsoNumber } from './client';
import { kapsoWebhookUrl } from './provider';

/** Cuánto esperamos a que Meta registre el número antes de dar la sesión por fallida. */
const ACTIVATION_TIMEOUT_MS = 2 * 60 * 1000;

interface KapsoSetupState {
  kapsoCustomerId?: string;
  connectionTypes?: ('dedicated' | 'coexistence')[];
}

function stateOf(session: SetupSessionWithRels): KapsoSetupState {
  return ((session.state ?? {}) as KapsoSetupState) || {};
}

function doneUrl(sessionId: string): string {
  return `${loadEnv().PUBLIC_URL}/connect/whatsapp/${sessionId}/done`;
}

/** Registra el webhook del número. Best-effort: un duplicado no debe romper la activación. */
async function registerWebhookBestEffort(phoneNumberId: string): Promise<void> {
  const secret = loadEnv().KAPSO_WEBHOOK_SECRET;
  if (!secret) {
    logger.warn('kapso: KAPSO_WEBHOOK_SECRET no seteado — el webhook entrante quedaría sin validar');
    return;
  }
  try {
    await registerNumberWebhook({ phoneNumberId, url: kapsoWebhookUrl(), secretKey: secret });
  } catch (err) {
    logger.warn({ err, phoneNumberId }, 'kapso: registerNumberWebhook falló (se sigue)');
  }
}

/** Paso 1: customer + setup link → redirect al Embedded Signup de Meta. */
export async function startKapsoConnect(
  session: SetupSessionWithRels,
  _req: Request,
  res: Response,
): Promise<void> {
  const customer = await ensureCustomer(session.tenant.name, session.tenant.id);
  await updateSetupState(session.id, { kapsoCustomerId: customer.id });

  const done = doneUrl(session.id);
  const connectionTypes = stateOf(session).connectionTypes;
  const link = await createSetupLink({
    customerId: customer.id,
    ...(connectionTypes?.length ? { allowedConnectionTypes: connectionTypes } : {}),
    successRedirectUrl: done,
    failureRedirectUrl: `${done}?failed=1`,
    language: 'es',
    // El cliente paga a Meta directo por los templates (pass-through del costo).
    metaBillingMode: 'customer_managed',
  });

  res.redirect(302, link.url);
}

/** Página intermedia mientras Meta termina de registrar el número. */
function renderWaitingPage(session: SetupSessionWithRels): string {
  return renderPage({
    title: 'Activando tu número',
    heading: 'Estamos activando tu número…',
    channelLabel: 'WhatsApp',
    tenantName: session.tenant.name,
    refreshSeconds: 5,
    bodyHtml: `
      <p><span class="spinner"></span> Meta está terminando de registrar tu número. Esto suele tardar menos de un minuto.</p>
      <p class="muted">No cierres esta ventana: se actualiza sola.</p>`,
  });
}

/** Paso 3: resuelve el número del customer y activa la conexión. */
export async function finishKapsoConnect(
  session: SetupSessionWithRels,
  req: Request,
  res: Response,
): Promise<void> {
  if (req.query.failed) {
    await failSetupSession(session.id, 'setup_abandoned');
    finishRedirect(session, res, { status: 'failed', reason: 'setup_abandoned' });
    return;
  }

  // El customer queda en el estado en el paso 1; si falta (sesión vieja), se
  // vuelve a resolver — ensureCustomer es idempotente por external_customer_id.
  let customerId = stateOf(session).kapsoCustomerId;
  if (!customerId) {
    const customer = await ensureCustomer(session.tenant.name, session.tenant.id);
    customerId = customer.id;
    await updateSetupState(session.id, { kapsoCustomerId: customerId });
  }

  let number: KapsoNumber | undefined;
  try {
    number = (await listCustomerNumbers(customerId)).find((n) => n.phone_number_id);
  } catch (err) {
    logger.warn({ err, customerId }, 'kapso: listCustomerNumbers falló — se reintenta con el auto-refresh');
  }

  if (!number) {
    // Todavía no completó el signup (o Meta sigue registrando): esperamos.
    if (Date.now() - session.createdAt.getTime() > ACTIVATION_TIMEOUT_MS) {
      await failSetupSession(session.id, 'number_not_registered');
      finishRedirect(session, res, { status: 'failed', reason: 'number_not_registered' });
      return;
    }
    res.status(200).type('html').send(renderWaitingPage(session));
    return;
  }

  const conn = await upsertConnection({
    tenantId: session.tenantId,
    channel: 'WHATSAPP',
    provider: 'KAPSO',
    externalId: number.phone_number_id,
    displayName: number.display_phone_number ?? number.name ?? null,
    status: 'ACTIVE',
    meta: {
      ...(number.business_account_id ? { wabaId: number.business_account_id } : {}),
      kapsoCustomerId: customerId,
      ...(number.display_phone_number ? { displayPhone: number.display_phone_number } : {}),
    },
    subscriberIds: [session.subscriberId],
  });

  await registerWebhookBestEffort(number.phone_number_id);
  await completeSetupSession(session.id, conn.id);
  finishRedirect(session, res, { status: 'connected', connectionId: conn.id });
}

/**
 * Resuelve una conexión Kapso pendiente (POST /v1/whatsapp/connections/:id/resolve).
 * Mismo lookup que `/done`, para que el suscriptor pueda pollear desde su backend.
 * Idempotente: si ya está ACTIVE, no toca nada.
 */
export async function resolveKapsoConnection(connectionId: string): Promise<Connection> {
  const conn = await prisma.connection.findUnique({ where: { id: connectionId } });
  if (!conn || conn.provider !== 'KAPSO') throw new AppError('NOT_FOUND', 'connection_not_found');
  if (conn.status === 'ACTIVE') return conn;

  const meta = (conn.meta ?? {}) as { kapsoCustomerId?: string };
  if (!meta.kapsoCustomerId) throw new AppError('BAD_REQUEST', 'kapso_customer_missing');

  const number = (await listCustomerNumbers(meta.kapsoCustomerId)).find((n) => n.phone_number_id);
  if (!number) return conn; // sigue pendiente

  const routes = await prisma.route.findMany({
    where: { connectionId: conn.id, active: true },
    select: { subscriberId: true },
  });

  const updated = await upsertConnection({
    tenantId: conn.tenantId,
    channel: 'WHATSAPP',
    provider: 'KAPSO',
    externalId: number.phone_number_id,
    displayName: number.display_phone_number ?? conn.displayName,
    status: 'ACTIVE',
    meta: {
      ...(number.business_account_id ? { wabaId: number.business_account_id } : {}),
      kapsoCustomerId: meta.kapsoCustomerId,
      ...(number.display_phone_number ? { displayPhone: number.display_phone_number } : {}),
    },
    subscriberIds: routes.map((r) => r.subscriberId),
  });

  await registerWebhookBestEffort(number.phone_number_id);
  return updated;
}
