import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

import { loadEnv } from '../config/env';

let jwks: JWTVerifyGetKey | undefined;

/**
 * Sesión de la suite (consola superadmin). Lee el JWT de la cookie mh_session o
 * de Authorization: Bearer y lo verifica contra el JWKS del SSO. DEV_AUTH
 * (nunca en prod) inyecta un usuario ficticio que además es superadmin.
 */
export async function requireSsoAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const env = loadEnv();
  if (env.devAuth) {
    req.auth = { sub: 'dev-user', email: env.platformAdminEmails[0] ?? 'dev@melonhelp.local', name: 'Dev' };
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
    jwks ??= createRemoteJWKSet(new URL(env.SSO_JWKS_URL));
    const { payload } = await jwtVerify(token, jwks, { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE });
    req.auth = payload as Request['auth'];
    next();
  } catch {
    res.status(401).json({ error: 'invalid_token' });
  }
}
