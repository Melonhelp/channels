/**
 * Montaje de rutas. Convención:
 *   /health                       — liveness (+ estado de providers)
 *   /webhooks/*                   — entrantes de providers (sin auth; firma por provider)
 *   /oauth/*                      — callbacks OAuth (Instagram, Slack)
 *   /connect/:channel/:token      — páginas hospedadas de onboarding (setup links)
 *   /v1/*                         — API pública para suscriptores (API key)
 *   /auth/login                   — login de la consola (AUTH_MODE=password)
 *   /admin/*                      — consola superadmin (sesión + PLATFORM_ADMIN_EMAILS)
 */
import type { Express } from 'express';

import { adminRoutes } from './modules/admin/admin.routes';
import { authRoutes } from './modules/auth/auth.routes';
import { connectRoutes } from './modules/connect/connect.routes';
import { emailWebhookRoutes } from './modules/email/email.routes';
import { healthRoutes } from './modules/health/health.routes';
import { instagramOAuthRoutes, instagramWebhookRoutes } from './modules/instagram/instagram.routes';
import { slackOAuthRoutes, slackWebhookRoutes } from './modules/slack/slack.routes';
import { v1Routes } from './modules/v1/v1.routes';
import { evolutionWebhookRoutes } from './modules/whatsapp/evolution/evolution.routes';
import { kapsoWebhookRoutes } from './modules/whatsapp/kapso/kapso.routes';

export function mountRoutes(app: Express): void {
  app.use('/health', healthRoutes());

  app.use('/webhooks', kapsoWebhookRoutes()); // POST /webhooks/kapso
  app.use('/webhooks', evolutionWebhookRoutes()); // POST /webhooks/evolution
  app.use('/webhooks', instagramWebhookRoutes()); // GET+POST /webhooks/instagram
  app.use('/webhooks', slackWebhookRoutes()); // POST /webhooks/slack/events|interactivity|commands
  app.use('/webhooks', emailWebhookRoutes()); // POST /webhooks/email/resend

  app.use('/oauth', instagramOAuthRoutes()); // GET /oauth/instagram/callback
  app.use('/oauth', slackOAuthRoutes()); // GET /oauth/slack/callback

  app.use('/connect', connectRoutes()); // GET /connect/:channel/:token (hosted onboarding)

  app.use('/v1', v1Routes());
  app.use('/auth', authRoutes());
  app.use('/admin', adminRoutes());
}
