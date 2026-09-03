"use server";

import { revalidatePath } from "next/cache";
import { apiMutate } from "@/lib/api";
import type { ChannelKey, Connection, ConnectionRoute } from "@/lib/api";

/** Genera un link de conexión (onboarding) para un tenant + canal + suscriptor. */
export async function createSetupLinkAction(input: {
  tenantId: string;
  channel: Exclude<ChannelKey, "email">;
  subscriberId: string;
  returnUrl?: string;
}): Promise<{ ok: boolean; url?: string; expiresAt?: string; error?: string }> {
  const res = await apiMutate<{ url: string; expiresAt: string }>("/admin/setup-links", {
    method: "POST",
    body: input,
  });
  if (!res.ok || !res.data) return { ok: false, error: res.error ?? "No se pudo generar el link" };
  return { ok: true, url: res.data.url, expiresAt: res.data.expiresAt };
}

type ConnectionOp = "disconnect" | "resubscribe" | "activate";

/** Acciones de ciclo de vida de una conexión. */
export async function connectionOpAction(
  id: string,
  op: ConnectionOp,
): Promise<{ ok: boolean; error?: string }> {
  const res = await apiMutate<{ connection: Connection }>(`/admin/connections/${id}/${op}`, {
    method: "POST",
  });
  if (res.ok) {
    revalidatePath("/connections");
    revalidatePath(`/connections/${id}`);
  }
  return { ok: res.ok, error: res.error };
}

/** Elimina la conexión (irreversible; la UI pide escribir el nombre). */
export async function removeConnectionAction(
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const res = await apiMutate<{ ok: boolean }>(`/admin/connections/${id}/remove`, {
    method: "POST",
  });
  if (res.ok) revalidatePath("/connections");
  return { ok: res.ok, error: res.error };
}

/** Renombra / ajusta settings / fuerza estado. */
export async function updateConnectionAction(
  id: string,
  input: { displayName?: string; settings?: Record<string, unknown>; status?: string },
): Promise<{ ok: boolean; error?: string }> {
  const res = await apiMutate<{ connection: Connection }>(`/admin/connections/${id}`, {
    method: "PATCH",
    body: input,
  });
  if (res.ok) revalidatePath(`/connections/${id}`);
  return { ok: res.ok, error: res.error };
}

/** Reemplaza el ruteo completo de la conexión (PUT idempotente). */
export async function saveRoutesAction(
  id: string,
  routes: {
    subscriberId: string;
    active: boolean;
    debounceSeconds?: number;
    webhookUrl?: string;
  }[],
): Promise<{ ok: boolean; error?: string }> {
  const res = await apiMutate<{ routes: ConnectionRoute[] }>(`/admin/connections/${id}/routes`, {
    method: "PUT",
    body: { routes },
  });
  if (res.ok) revalidatePath(`/connections/${id}`);
  return { ok: res.ok, error: res.error };
}

/** Envía un mensaje de prueba por la conexión. */
export async function sendTestMessageAction(input: {
  connectionId: string;
  to: string;
  text: string;
}): Promise<{ ok: boolean; error?: string }> {
  const res = await apiMutate<{ message: unknown }>("/admin/messages/send", {
    method: "POST",
    body: input,
  });
  if (res.ok) revalidatePath(`/connections/${input.connectionId}`);
  return { ok: res.ok, error: res.error };
}
