import { cookies } from "next/headers";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

/**
 * Server-side session reader. With AUTH_MODE=sso it verifies the suite JWT
 * from the mh_session cookie; in dev mode it returns null (screens show their
 * defaults). The middleware has already gated access, so a null here in sso
 * mode should not happen for rendered pages.
 */
const AUTH_MODE = process.env.AUTH_MODE ?? "dev";
const ACCOUNTS_URL = process.env.NEXT_PUBLIC_ACCOUNTS_URL ?? "http://localhost:8005";
// URL pública de ESTE app (detrás de nginx la request refleja el host interno,
// así que el return_to debe venir de config). Igual que en middleware.ts.
const APP_URL = process.env.APP_PUBLIC_URL ?? "";
const JWKS_URL = process.env.SSO_JWKS_URL ?? `${ACCOUNTS_URL}/.well-known/jwks.json`;
const COOKIE = process.env.SESSION_COOKIE ?? "mh_session";
const ISSUER = process.env.JWT_ISSUER ?? "https://accounts.melonhelp.com";
const AUDIENCE = process.env.JWT_AUDIENCE ?? "melonhelp-suite";

let jwks: JWTVerifyGetKey | null = null;

export type Session = { sub: string; email: string; name: string };

export async function getSession(): Promise<Session | null> {
  if (AUTH_MODE !== "sso") return null;
  try {
    const token = (await cookies()).get(COOKIE)?.value;
    if (!token) return null;
    jwks ??= createRemoteJWKSet(new URL(JWKS_URL));
    const { payload } = await jwtVerify(token, jwks, {
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    const email = typeof payload.email === "string" ? payload.email : "";
    return {
      sub: payload.sub ?? "",
      email,
      name: typeof payload.name === "string" && payload.name ? payload.name : email || "User",
    };
  } catch {
    return null;
  }
}

/** Raw session token for forwarding to the api (which verifies it itself). */
export async function getSessionToken(): Promise<string | null> {
  try {
    return (await cookies()).get(COOKIE)?.value ?? null;
  } catch {
    return null;
  }
}

export function accountsUrl(): string {
  return ACCOUNTS_URL;
}

/** URL pública de Channels (para volver acá tras el login en accounts). */
export function appUrl(): string {
  return APP_URL;
}
