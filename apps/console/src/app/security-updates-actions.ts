"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { apiMutate } from "@/lib/api";
import { SECURITY_UPDATES_COOKIE } from "@/lib/security-updates";

export type SecurityUpdatesState = {
  status: "idle" | "done" | "invalid" | "unreachable";
  email?: string;
};

async function remember(value: "subscribed" | "dismissed"): Promise<void> {
  (await cookies()).set(SECURITY_UPDATES_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 365 * 24 * 60 * 60,
  });
}

/** Registra un email para avisos de seguridad (pasa por el gateway). */
export async function subscribeSecurityUpdates(
  _prev: SecurityUpdatesState,
  form: FormData,
): Promise<SecurityUpdatesState> {
  const email = String(form.get("email") ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { status: "invalid", email };
  const res = await apiMutate<{ ok: boolean }>("/admin/telemetry/subscribe", {
    method: "POST",
    body: { email },
  });
  if (res.status === 400) return { status: "invalid", email };
  if (!res.ok) return { status: "unreachable", email };
  await remember("subscribed");
  return { status: "done", email };
}

/** Oculta el aviso del Resumen sin registrarse. */
export async function dismissSecurityUpdates(): Promise<void> {
  await remember("dismissed");
  revalidatePath("/");
}
