"use server";

import { revalidatePath } from "next/cache";
import { apiMutate, API_URL, type Delivery } from "@/lib/api";
import { getSessionToken } from "@/lib/session";

/** Detalle de una entrega (incluye el payload enviado). */
export async function getDeliveryAction(
  id: string,
): Promise<{ ok: boolean; delivery?: Delivery; error?: string }> {
  try {
    const token = await getSessionToken();
    const res = await fetch(`${API_URL}/admin/deliveries/${id}`, {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as { delivery: Delivery };
    return { ok: true, delivery: data.delivery };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "network error" };
  }
}

/** Reintenta una entrega puntual. */
export async function retryDeliveryAction(
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const res = await apiMutate<{ delivery: Delivery }>(`/admin/deliveries/${id}/retry`, {
    method: "POST",
  });
  if (res.ok) revalidatePath("/deliveries");
  return { ok: res.ok, error: res.error };
}

/** Reencola en lote por ventana temporal (y opcionalmente suscriptor/conexión). */
export async function replayDeliveriesAction(input: {
  since: string;
  until?: string;
  subscriberId?: string;
  connectionId?: string;
}): Promise<{ ok: boolean; count?: number; error?: string }> {
  const res = await apiMutate<{ count: number }>("/admin/deliveries/replay", {
    method: "POST",
    body: input,
  });
  if (res.ok) revalidatePath("/deliveries");
  return { ok: res.ok, count: res.data?.count, error: res.error };
}
