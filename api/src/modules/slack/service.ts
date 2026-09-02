/**
 * Onboarding de Slack: la página hospedada (/connect/slack/:token) redirige al
 * OAuth v2 de Slack con `state` = id de la SetupSession, y el callback
 * (/oauth/slack/callback) crea la Connection del workspace.
 */
import type { Connection } from '@prisma/client';
import type { Request, Response } from 'express';

import { loadEnv } from '../../config/env';
import { upsertConnection } from '../../core/connections.service';
import { completeSetupSession, loadSetupSession, type SetupSessionWithRels } from '../../core/setup.service';
import { AppError } from '../../shared/errors';
import { logger } from '../../shared/logger';

import { installUrl, oauthAccess } from './client';

/** Paso 1: mandar al usuario al authorize de Slack. */
export async function startSlackConnect(
  session: SetupSessionWithRels,
  _req: Request,
  res: Response,
): Promise<void> {
  const env = loadEnv();
  // Modo fake: saltamos Slack y volvemos derecho al callback con un code inventado.
  if (env.FAKE_PROVIDERS) {
    res.redirect(302, `${env.PUBLIC_URL}/oauth/slack/callback?code=fake&state=${encodeURIComponent(session.id)}`);
    return;
  }
  if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET) {
    throw new AppError('INTERNAL', 'slack_not_configured');
  }
  res.redirect(302, installUrl(session.id));
}

/** Paso 2: callback OAuth → bot token + team id (clave de ruteo del webhook). */
export async function completeSlackConnect(input: {
  code: string;
  state: string;
}): Promise<{ connection: Connection; session: SetupSessionWithRels }> {
  const session = await loadSetupSession(input.state, 'SLACK');
  if (!session) throw new AppError('BAD_REQUEST', 'setup_session_invalid');

  const oauth = await oauthAccess(input.code);
  const teamName = oauth.team.name ?? oauth.team.id;

  const connection = await upsertConnection({
    tenantId: session.tenantId,
    channel: 'SLACK',
    provider: 'SLACK',
    externalId: oauth.team.id,
    displayName: teamName,
    status: 'ACTIVE',
    credentials: { botToken: oauth.access_token },
    meta: {
      teamName,
      ...(oauth.bot_user_id ? { botUserId: oauth.bot_user_id } : {}),
      ...(oauth.scope ? { scope: oauth.scope } : {}),
    },
    subscriberIds: [session.subscriberId],
  });

  await completeSetupSession(session.id, connection.id);
  logger.info({ connectionId: connection.id, teamId: oauth.team.id }, 'slack: workspace conectado');
  return { connection, session };
}
