import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

import { loadEnv } from '../config/env';
import { verifySession } from '../modules/auth/password-auth';

let jwks: JWTVerifyGetKey | undefined;

/**
 * Sesión de la consola. Lee el JWT de Authorization: Bearer o de la cookie de
 * sesión. Con AUTH_MODE=password lo verifica con SESSION_SECRET (lo emitió
 * POST /auth/login); con AUTH_MODE=sso, contra el JWKS de tu proveedor de
 * identidad. DEV_AUTH (nunca en prod) inyecta un usuario ficticio que además
 * es superadmin.
 */
export async function requireConsoleAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const env = loadEnv();
  if (env.devAuth) {
    req.auth = { sub: 'dev-user', email: env.platformAdminEmails[0] ?? 'dev@localhost', name: 'Dev' };
    next();
    return;
  }
  const header = req.headers.authorization;
  const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  const token = bearer || (req.cookies as Record<string, string> | undefined)?.[env.SESSION_COOKIE];
  if (!token) {
    res.status(401).json({ error: 'unauthenticated' });
    return;
  }
  try {
    if (env.AUTH_MODE === 'password') {
      req.auth = (await verifySession(token)) as Request['auth'];
    } else if (env.AUTH_MODE === 'dev') {
      // AUTH_MODE=dev en producción: nadie entra.
      throw new Error('AUTH_MODE=dev is ignored in production');
    } else {
      jwks ??= createRemoteJWKSet(new URL(env.SSO_JWKS_URL));
      const { payload } = await jwtVerify(token, jwks, { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE });
      req.auth = payload as Request['auth'];
    }
    next();
  } catch {
    res.status(401).json({ error: 'invalid_token' });
  }
}
