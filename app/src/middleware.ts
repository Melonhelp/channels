import { NextResponse, type NextRequest } from "next/server";
import { createRemoteJWKSet, jwtVerify } from "jose";

/**
 * Suite auth gate. Enabled with AUTH_MODE=sso: every page requires a valid
 * mh_session JWT (verified against the accounts JWKS); otherwise the browser
 * is sent to THIS app's public /login landing (which shows branding + a "Sign
 * in" button into the SSO), carrying the original path as return_to. Default
 * AUTH_MODE=dev skips this entirely (local development against DEV_AUTH apis).
 */
const AUTH_MODE = process.env.AUTH_MODE ?? "dev";
const ACCOUNTS_URL = process.env.NEXT_PUBLIC_ACCOUNTS_URL ?? "http://localhost:8005";
const JWKS_URL = process.env.SSO_JWKS_URL ?? `${ACCOUNTS_URL}/.well-known/jwks.json`;
const COOKIE = process.env.SESSION_COOKIE ?? "mh_session";
const ISSUER = process.env.JWT_ISSUER ?? "https://accounts.melonhelp.com";
const AUDIENCE = process.env.JWT_AUDIENCE ?? "melonhelp-suite";
// Public origin of THIS app (behind nginx the request URL reflects the
// container's internal host, so return_to must come from config).
const APP_PUBLIC_URL = process.env.APP_PUBLIC_URL ?? "";

const jwks = AUTH_MODE === "sso" ? createRemoteJWKSet(new URL(JWKS_URL)) : null;

export async function middleware(req: NextRequest) {
  if (AUTH_MODE !== "sso" || !jwks) return NextResponse.next();

  const token = req.cookies.get(COOKIE)?.value;
  if (token) {
    try {
      await jwtVerify(token, jwks, { issuer: ISSUER, audience: AUDIENCE });
      return NextResponse.next();
    } catch {
      // fall through → login
    }
  }
  const returnTo = APP_PUBLIC_URL
    ? `${APP_PUBLIC_URL.replace(/\/$/, "")}${req.nextUrl.pathname}${req.nextUrl.search}`
    : req.nextUrl.href;
  // Landing pública de channels (marca + botón → SSO), en vez del rebote directo
  // al login del SSO. El /login está excluido del matcher (no se auto-redirige).
  // Solo si APP_PUBLIC_URL está configurado: detrás de nginx, req.nextUrl.origin
  // es el host interno del contenedor, así que sin config caemos al rebote seguro
  // al SSO (comportamiento previo) para no armar un redirect roto.
  if (APP_PUBLIC_URL) {
    const landing = new URL(`${APP_PUBLIC_URL.replace(/\/$/, "")}/login`);
    landing.searchParams.set("return_to", returnTo);
    return NextResponse.redirect(landing);
  }
  const login = new URL("/login", ACCOUNTS_URL);
  login.searchParams.set("return_to", returnTo);
  return NextResponse.redirect(login);
}

export const config = {
  // Todo menos los internals de Next, los estáticos y la landing pública /login.
  matcher: [
    "/((?!_next/|favicon\\.ico|brand/|login|.*\\.(?:png|svg|ico|jpg|jpeg|webp)$).*)",
  ],
};
