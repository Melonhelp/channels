import { cookies } from "next/headers";
import { ACCOUNTS_URL, APP_PUBLIC_URL, AUTH_MODE, SESSION_COOKIE, verifySessionToken } from "./auth-config";

/**
 * Server-side session reader. With AUTH_MODE=password or sso it verifies the
 * session cookie; in dev mode it returns null (screens show their defaults).
 * The middleware has already gated access, so a null here outside dev mode
 * should not happen for rendered pages.
 */
export type Session = { sub: string; email: string; name: string };

export async function getSession(): Promise<Session | null> {
  if (AUTH_MODE === "dev") return null;
  try {
    const payload = await verifySessionToken((await cookies()).get(SESSION_COOKIE)?.value);
    if (!payload) return null;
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
    return (await cookies()).get(SESSION_COOKIE)?.value ?? null;
  } catch {
    return null;
  }
}

export function authMode() {
  return AUTH_MODE;
}

export function accountsUrl(): string {
  return ACCOUNTS_URL;
}

/** Public URL of this console (to come back here after an SSO login). */
export function appUrl(): string {
  return APP_PUBLIC_URL;
}
