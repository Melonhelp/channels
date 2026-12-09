import { Router } from 'express';
import { z } from 'zod';

import { loadEnv } from '../../config/env';
import { logger } from '../../shared/logger';
import { checkPassword, issueSession, LoginLimiter, passwordLoginConfigured } from './password-auth';

const LoginBody = z.object({
  email: z.string().min(1).max(320),
  password: z.string().min(1).max(1024),
});

/**
 * POST /auth/login (AUTH_MODE=password). Devuelve un token de sesión para la
 * consola. No pone cookies: la consola decide cómo guardarlo.
 */
export function authRoutes(limiter = new LoginLimiter()): Router {
  const router = Router();

  router.post('/login', async (req, res) => {
    const env = loadEnv();
    if (env.AUTH_MODE !== 'password') {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    if (!passwordLoginConfigured()) {
      logger.warn('password login is not configured: set ADMIN_EMAIL, ADMIN_PASSWORD and SESSION_SECRET');
      res.status(503).json({ error: 'not_configured' });
      return;
    }
    const key = req.ip ?? 'unknown';
    const wait = limiter.retryAfter(key);
    if (wait > 0) {
      res.setHeader('retry-after', String(wait));
      res.status(429).json({ error: 'too_many_attempts', retryAfter: wait });
      return;
    }
    const body = LoginBody.safeParse(req.body);
    const user = body.success ? checkPassword(body.data.email, body.data.password) : null;
    if (!user) {
      limiter.fail(key);
      res.status(401).json({ error: 'invalid_credentials' });
      return;
    }
    limiter.succeed(key);
    const { token, expiresAt } = await issueSession(user);
    res.json({ token, expiresAt: expiresAt.toISOString(), user });
  });

  return router;
}
