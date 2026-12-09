import { NextResponse, type NextRequest } from "next/server";
import { ACCOUNTS_URL, APP_PUBLIC_URL, AUTH_MODE, SESSION_COOKIE, verifySessionToken } from "@/lib/auth-config";

/**
 * Login gate. With AUTH_MODE=password or sso every page needs a valid session
 * cookie; otherwise the browser goes to this app's public /login, carrying the
 * original path. AUTH_MODE=dev skips this entirely (see lib/auth-config.ts).
 */
export async function middleware(req: NextRequest) {
  if (AUTH_MODE === "dev") return NextResponse.next();

  if (await verifySessionToken(req.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.next();
  }

  const path = `${req.nextUrl.pathname}${req.nextUrl.search}`;
  const origin = APP_PUBLIC_URL || req.nextUrl.origin;

  if (AUTH_MODE === "password") {
    const login = new URL("/login", origin);
    if (path !== "/") login.searchParams.set("return_to", path);
    return NextResponse.redirect(login);
  }

  // sso: without APP_PUBLIC_URL the request origin may be the container's
  // internal host, so go straight to the identity provider instead of
  // building a broken landing URL.
  if (APP_PUBLIC_URL) {
    const landing = new URL("/login", APP_PUBLIC_URL);
    landing.searchParams.set("return_to", `${APP_PUBLIC_URL}${path}`);
    return NextResponse.redirect(landing);
  }
  const login = new URL("/login", ACCOUNTS_URL);
  login.searchParams.set("return_to", req.nextUrl.href);
  return NextResponse.redirect(login);
}

export const config = {
  // Everything except Next internals, static files and the public /login.
  matcher: [
    "/((?!_next/|favicon\\.ico|brand/|login|.*\\.(?:png|svg|ico|jpg|jpeg|webp)$).*)",
  ],
};
