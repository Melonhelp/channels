import type { AddressInfo } from 'node:net';

import express from 'express';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { loadEnv, resetEnvCache } from '../../config/env';
import { requireConsoleAuth } from '../../middleware/console-auth';
import { isPlatformAdmin } from '../../middleware/platform-admin';
import { authRoutes } from './auth.routes';
import { checkPassword, issueSession, LoginLimiter, verifySession } from './password-auth';

const SECRET = 'test-session-secret-0123456789abcdef';

function setAuthEnv(vars: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetEnvCache();
}

beforeEach(() => {
  setAuthEnv({
    AUTH_MODE: 'password',
    ADMIN_EMAIL: 'Owner@Example.com',
    ADMIN_PASSWORD: 'correct horse battery',
    SESSION_SECRET: SECRET,
    DEV_AUTH: undefined,
  });
});

describe('checkPassword', () => {
  it('accepts the admin email (any case) and password', () => {
    expect(checkPassword(' owner@example.com ', 'correct horse battery')).toEqual({
      sub: 'admin:owner@example.com',
      email: 'owner@example.com',
      name: 'Admin',
    });
  });

  it('rejects a wrong password or email', () => {
    expect(checkPassword('owner@example.com', 'correct horse')).toBeNull();
    expect(checkPassword('other@example.com', 'correct horse battery')).toBeNull();
  });

  it('rejects everything when not configured', () => {
    setAuthEnv({ ADMIN_PASSWORD: undefined });
    expect(checkPassword('owner@example.com', 'correct horse battery')).toBeNull();
  });

  it('makes the admin a platform admin', () => {
    expect(loadEnv().platformAdminEmails).toContain('owner@example.com');
    expect(isPlatformAdmin({ auth: { email: 'owner@example.com' } } as never)).toBe(true);
  });
});

describe('sessions', () => {
  it('round-trips a session token', async () => {
    const { token, expiresAt } = await issueSession({ sub: 'admin:a@b.co', email: 'a@b.co', name: 'Admin' });
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    const claims = await verifySession(token);
    expect(claims.email).toBe('a@b.co');
    expect(claims.sub).toBe('admin:a@b.co');
  });

  it('rejects a token signed with another secret', async () => {
    const forged = await new SignJWT({ email: 'owner@example.com' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(loadEnv().JWT_ISSUER)
      .setAudience(loadEnv().JWT_AUDIENCE)
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('another-secret-0123456789abcdef0123'));
    await expect(verifySession(forged)).rejects.toThrow();
  });
});

describe('LoginLimiter', () => {
  it('blocks after too many failures and resets after the window', () => {
    const limiter = new LoginLimiter(3, 1000);
    for (let i = 0; i < 3; i += 1) limiter.fail('ip', 0);
    expect(limiter.retryAfter('ip', 10)).toBe(1);
    expect(limiter.retryAfter('other', 10)).toBe(0);
    expect(limiter.retryAfter('ip', 1001)).toBe(0);
  });

  it('forgets failures after a success', () => {
    const limiter = new LoginLimiter(2, 1000);
    limiter.fail('ip', 0);
    limiter.succeed('ip');
    limiter.fail('ip', 1);
    expect(limiter.retryAfter('ip', 2)).toBe(0);
  });
});

describe('POST /auth/login and the console guard', () => {
  let base = '';
  let close: () => void = () => undefined;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/auth', authRoutes(new LoginLimiter(3, 60_000)));
    app.get('/admin/whoami', requireConsoleAuth, (req, res) => res.json(req.auth));
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  const login = (email: string, password: string) =>
    fetch(`${base}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });

  it('logs in and the token opens admin routes', async () => {
    const res = await login('owner@example.com', 'correct horse battery');
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    const who = await fetch(`${base}/admin/whoami`, { headers: { authorization: `Bearer ${token}` } });
    expect(who.status).toBe(200);
    expect(((await who.json()) as { email: string }).email).toBe('owner@example.com');
  });

  it('rejects admin routes without a valid token', async () => {
    expect((await fetch(`${base}/admin/whoami`)).status).toBe(401);
    expect((await fetch(`${base}/admin/whoami`, { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
  });

  it('answers 503 when not configured and 404 in sso mode', async () => {
    setAuthEnv({ SESSION_SECRET: undefined });
    expect((await login('owner@example.com', 'correct horse battery')).status).toBe(503);
    setAuthEnv({ SESSION_SECRET: SECRET, AUTH_MODE: 'sso' });
    expect((await login('owner@example.com', 'correct horse battery')).status).toBe(404);
  });

  it('rate-limits repeated failures', async () => {
    for (let i = 0; i < 3; i += 1) expect((await login('owner@example.com', 'wrong')).status).toBe(401);
    const blocked = await login('owner@example.com', 'correct horse battery');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
