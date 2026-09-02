"use server";

import { revalidatePath } from "next/cache";
import { apiMutate } from "@/lib/api";

/**
 * Vincula el tenant de channels con su id en un producto suscriptor
 * (p. ej. el workspaceId de Agents o el tenantId de Tickets).
 */
export async function addTenantRefAction(
  tenantId: string,
  input: { subscriberId: string; externalRef: string },
): Promise<{ ok: boolean; error?: string }> {
  const res = await apiMutate<{ ok: boolean }>(`/admin/tenants/${tenantId}/refs`, {
    method: "POST",
    body: input,
  });
  if (res.ok) revalidatePath(`/tenants/${tenantId}`);
  return { ok: res.ok, error: res.error };
}
