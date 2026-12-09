"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { API_URL } from "@/lib/api";
import { APP_PUBLIC_URL, SESSION_COOKIE, safeReturnPath } from "@/lib/auth-config";

export type LoginState = {
  error: "invalid" | "locked" | "not_configured" | "unreachable" | null;
  /** Echoed back so a failed attempt keeps what was typed. */
  email?: string;
};

/** Sends the credentials to the gateway and stores the session it returns. */
export async function login(_prev: LoginState, form: FormData): Promise<LoginState> {
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  const returnTo = safeReturnPath(String(form.get("return_to") ?? ""));

  const h = await headers();
  // The gateway rate-limits by client IP; pass along the one we received.
  const clientIp = h.get("x-forwarded-for")?.split(",").pop()?.trim() ?? h.get("x-real-ip") ?? "";

  let res: Response;
  try {
    res = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(clientIp ? { "x-forwarded-for": clientIp } : {}) },
      body: JSON.stringify({ email, password }),
      cache: "no-store",
    });
  } catch {
    return { error: "unreachable", email };
  }
  if (res.status === 429) return { error: "locked", email };
  if (res.status === 503 || res.status === 404) return { error: "not_configured", email };
  if (!res.ok) return { error: "invalid", email };

  const { token, expiresAt } = (await res.json()) as { token: string; expiresAt: string };
  const secure = APP_PUBLIC_URL.startsWith("https://") || h.get("x-forwarded-proto") === "https";
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    expires: new Date(expiresAt),
  });
  redirect(returnTo);
}
