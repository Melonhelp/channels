import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

/**
 * Login configuration shared by the middleware (edge) and server code.
 *
 *   AUTH_MODE=password  one admin from the gateway env (ADMIN_EMAIL +
 *                       ADMIN_PASSWORD). The gateway issues the session; the
 *                       console verifies it with the same SESSION_SECRET.
 *   AUTH_MODE=sso       a JWT from your own identity provider, verified
 *                       against its JWKS (SSO_JWKS_URL, JWT_ISSUER).
 *   AUTH_MODE=dev       no login. Local development against a DEV_AUTH gateway.
 *
 * Default: dev outside production, password in production.
 */
export type AuthMode = "dev" | "password" | "sso";

function parseMode(v: string | undefined): AuthMode | null {
  return v === "dev" || v === "password" || v === "sso" ? v : null;
}

export const AUTH_MODE: AuthMode =
  parseMode(process.env.AUTH_MODE) ??
  (process.env.NODE_ENV === "production" ? "password" : "dev");

export const SESSION_COOKIE = process.env.SESSION_COOKIE ?? "mh_session";
export const ACCOUNTS_URL = process.env.NEXT_PUBLIC_ACCOUNTS_URL ?? "http://localhost:8005";
const JWKS_URL = process.env.SSO_JWKS_URL ?? `${ACCOUNTS_URL}/.well-known/jwks.json`;
const ISSUER = process.env.JWT_ISSUER ?? "melonhelp-channels";
const AUDIENCE = process.env.JWT_AUDIENCE ?? "melonhelp-channels";
const SESSION_SECRET = process.env.SESSION_SECRET ?? "";
/** Public origin of this app (behind a proxy the request host is internal). */
export const APP_PUBLIC_URL = (process.env.APP_PUBLIC_URL ?? "").replace(/\/$/, "");

let jwks: JWTVerifyGetKey | null = null;

/** Verified claims of a session token, or null when it is missing or invalid. */
export async function verifySessionToken(token: string | undefined): Promise<JWTPayload | null> {
  if (!token) return null;
  try {
    if (AUTH_MODE === "password") {
      if (SESSION_SECRET.length < 32) return null;
      const { payload } = await jwtVerify(token, new TextEncoder().encode(SESSION_SECRET), {
        issuer: ISSUER,
        audience: AUDIENCE,
        algorithms: ["HS256"],
      });
      return payload;
    }
    if (AUTH_MODE === "sso") {
      jwks ??= createRemoteJWKSet(new URL(JWKS_URL));
      const { payload } = await jwtVerify(token, jwks, { issuer: ISSUER, audience: AUDIENCE });
      return payload;
    }
    return null;
  } catch {
    return null;
  }
}

/** Only same-app paths are accepted as a post-login destination. */
export function safeReturnPath(value: string | undefined | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  return value;
}
