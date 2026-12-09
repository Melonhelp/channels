/**
 * Login con contraseña para quien instala Channels en su servidor
 * (AUTH_MODE=password). Hay un solo administrador, definido por env:
 * ADMIN_EMAIL + ADMIN_PASSWORD. La sesión es un JWT HS256 firmado con
 * SESSION_SECRET; la consola lo guarda en una cookie httpOnly y lo reenvía al
 * gateway como Bearer.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

import { jwtVerify, SignJWT } from 'jose';

import { loadEnv } from '../../config/env';

export interface SessionClaims {
  sub: string;
  email: string;
  name: string;
}

function secretKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/** Comparación en tiempo constante, también cuando los largos difieren. */
function sameText(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export function passwordLoginConfigured(): boolean {
  const env = loadEnv();
  return env.AUTH_MODE === 'password' && Boolean(env.ADMIN_EMAIL && env.ADMIN_PASSWORD && env.SESSION_SECRET);
}

/** Devuelve el usuario si email y contraseña coinciden con los del env. */
export function checkPassword(email: string, password: string): SessionClaims | null {
  const env = loadEnv();
  if (!passwordLoginConfigured()) return null;
  const adminEmail = env.ADMIN_EMAIL!.trim().toLowerCase();
  const emailOk = sameText(email.trim().toLowerCase(), adminEmail);
  const passwordOk = sameText(password, env.ADMIN_PASSWORD!);
  if (!emailOk || !passwordOk) return null;
  return { sub: `admin:${adminEmail}`, email: adminEmail, name: 'Admin' };
}

export async function issueSession(user: SessionClaims): Promise<{ token: string; expiresAt: Date }> {
  const env = loadEnv();
  if (!env.SESSION_SECRET) throw new Error('SESSION_SECRET is not set');
  const expiresAt = new Date(Date.now() + env.SESSION_TTL_HOURS * 3600 * 1000);
  const token = await new SignJWT({ email: user.email, name: user.name })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.sub)
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(secretKey(env.SESSION_SECRET));
  return { token, expiresAt };
}

/** Verifica una sesión emitida por issueSession. Lanza si no es válida. */
export async function verifySession(token: string): Promise<Record<string, unknown>> {
  const env = loadEnv();
  if (!env.SESSION_SECRET) throw new Error('SESSION_SECRET is not set');
  const { payload } = await jwtVerify(token, secretKey(env.SESSION_SECRET), {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    algorithms: ['HS256'],
  });
  return payload;
}

/**
 * Límite de intentos fallidos por IP, en memoria: alcanza para una consola de
 * un solo administrador. Se reinicia con el proceso.
 */
export class LoginLimiter {
  private readonly failures = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly maxFailures = 10,
    private readonly windowMs = 15 * 60 * 1000,
  ) {}

  /** Segundos que faltan para poder reintentar, o 0 si puede intentar ya. */
  retryAfter(key: string, now = Date.now()): number {
    const f = this.failures.get(key);
    if (!f || f.resetAt <= now) return 0;
    return f.count >= this.maxFailures ? Math.ceil((f.resetAt - now) / 1000) : 0;
  }

  fail(key: string, now = Date.now()): void {
    const f = this.failures.get(key);
    if (!f || f.resetAt <= now) {
      this.failures.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    f.count += 1;
  }

  succeed(key: string): void {
    this.failures.delete(key);
  }
}
