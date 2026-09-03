"use server";

import { revalidatePath } from "next/cache";
import { apiMutate } from "@/lib/api";
import type { Subscriber, SubscriberKind } from "@/lib/api";

/** Alta de suscriptor. Devuelve la apiKey y el webhookSecret UNA sola vez. */
export async function createSubscriberAction(input: {
  kind: SubscriberKind;
  name: string;
  webhookUrl?: string;
}): Promise<{
  ok: boolean;
  apiKey?: string;
  webhookSecret?: string;
  subscriber?: Subscriber;
  error?: string;
}> {
  const res = await apiMutate<{
    subscriber: Subscriber;
    apiKey: string;
    webhookSecret: string;
  }>("/admin/subscribers", { method: "POST", body: input });
  if (!res.ok || !res.data) {
    return { ok: false, error: res.error ?? "No se pudo crear el suscriptor" };
  }
  revalidatePath("/subscribers");
  return {
    ok: true,
    apiKey: res.data.apiKey,
    webhookSecret: res.data.webhookSecret,
    subscriber: res.data.subscriber,
  };
}

/** Edición del suscriptor/proyecto (superadmin). */
export async function updateSubscriberAction(
  id: string,
  input: {
    name?: string;
    webhookUrl?: string;
    active?: boolean;
    slug?: string | null;
  },
): Promise<{ ok: boolean; error?: string }> {
  const res = await apiMutate<{ subscriber: Subscriber }>(`/admin/subscribers/${id}`, {
    method: "PATCH",
    body: input,
  });
  if (res.ok) {
    revalidatePath("/subscribers");
    revalidatePath("/projects");
    revalidatePath(`/projects/${id}`);
  }
  return { ok: res.ok, error: res.error };
}

/** Rota la API key (se muestra una sola vez; la anterior deja de servir). */
export async function rotateKeyAction(
  id: string,
): Promise<{ ok: boolean; apiKey?: string; error?: string }> {
  const res = await apiMutate<{ apiKey: string }>(`/admin/subscribers/${id}/rotate-key`, {
    method: "POST",
  });
  if (res.ok) revalidatePath("/subscribers");
  return { ok: res.ok, apiKey: res.data?.apiKey, error: res.error };
}

/** Rota el secreto con el que se firman los webhooks salientes. */
export async function rotateSecretAction(
  id: string,
): Promise<{ ok: boolean; webhookSecret?: string; error?: string }> {
  const res = await apiMutate<{ webhookSecret: string }>(
    `/admin/subscribers/${id}/rotate-secret`,
    { method: "POST" },
  );
  if (res.ok) revalidatePath("/subscribers");
  return { ok: res.ok, webhookSecret: res.data?.webhookSecret, error: res.error };
}

/** Ping al webhook del suscriptor. */
export async function testWebhookAction(
  id: string,
): Promise<{ ok: boolean; status?: number; error?: string }> {
  const res = await apiMutate<{ ok: boolean; status: number; error?: string }>(
    `/admin/subscribers/${id}/test-webhook`,
    { method: "POST" },
  );
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: res.data?.ok ?? false,
    status: res.data?.status,
    error: res.data?.error,
  };
}
