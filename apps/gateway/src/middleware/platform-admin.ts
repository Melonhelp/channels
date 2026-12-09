import type { NextFunction, Request, Response } from 'express';

import { loadEnv } from '../config/env';

/**
 * Superadmin de plataforma: se concede SOLO por env (PLATFORM_ADMIN_EMAILS).
 * Nadie puede auto-promoverse; la identidad la da el login de la consola, la autorización es local.
 */
export function isPlatformAdmin(req: Request): boolean {
  const env = loadEnv();
  if (env.devAuth) return true;
  const email = req.auth?.email;
  return typeof email === 'string' && env.platformAdminEmails.includes(email.toLowerCase());
}

export function requirePlatformAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!isPlatformAdmin(req)) {
    res.status(403).json({ error: 'platform_admin_required' });
    return;
  }
  next();
}
