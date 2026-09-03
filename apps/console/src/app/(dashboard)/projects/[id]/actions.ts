"use server";

import { revalidatePath } from "next/cache";
import { apiMutateFirst } from "@/lib/api";
import type {
  ChannelKey,
  MemberRole,
  ProjectDetail,
  ProjectMember,
  ProjectTheme,
  SetupLink,
} from "@/lib/types";

type Result = { ok: boolean; error?: string };

/**
 * Rutas equivalentes: la scopeada por proyecto (miembros no superadmin) y la
 * superadmin. `apiMutateFirst` usa la primera que exista.
 */
function paths(id: string, suffix: string): string[] {
  return [`/admin/projects/${id}${suffix}`, `/admin/subscribers/${id}${suffix}`];
}

function refreshProject(id: string): void {
  revalidatePath(`/projects/${id}`);
  revalidatePath("/projects");
}

// ---- Proyecto --------------------------------------------------------------

export async function updateProjectAction(
  id: string,
  input: {
    name?: string;
    slug?: string | null;
    webhookUrl?: string | null;
    active?: boolean;
    language?: string | null;
    theme?: ProjectTheme | null;
  },
): Promise<Result> {
  const res = await apiMutateFirst<{ project?: ProjectDetail }>(paths(id, ""), {
    method: "PATCH",
    body: input,
  });
  if (res.ok) {
    refreshProject(id);
    revalidatePath(`/projects/${id}/settings`);
    revalidatePath("/subscribers");
  }
  return { ok: res.ok, error: res.error };
}

/** Rota la API key del proyecto. El secreto se muestra una sola vez. */
export async function rotateProjectKeyAction(
  id: string,
): Promise<Result & { apiKey?: string }> {
  const res = await apiMutateFirst<{ apiKey: string }>(paths(id, "/rotate-key"), {
    method: "POST",
  });
  if (res.ok) refreshProject(id);
  return { ok: res.ok, apiKey: res.data?.apiKey, error: res.error };
}

/** Rota el secreto con el que se firman los webhooks salientes. */
export async function rotateProjectSecretAction(
  id: string,
): Promise<Result & { webhookSecret?: string }> {
  const res = await apiMutateFirst<{ webhookSecret: string }>(paths(id, "/rotate-secret"), {
    method: "POST",
  });
  if (res.ok) refreshProject(id);
  return { ok: res.ok, webhookSecret: res.data?.webhookSecret, error: res.error };
}

/** Ping firmado al webhook del proyecto (evento `ping`). */
export async function testProjectWebhookAction(
  id: string,
): Promise<Result & { status?: number }> {
  const res = await apiMutateFirst<{ ok: boolean; status: number; error?: string }>(
    paths(id, "/test-webhook"),
    { method: "POST" },
  );
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: res.data?.ok ?? false,
    status: res.data?.status,
    ...(res.data?.error ? { error: res.data.error } : {}),
  };
}

/** Reanuda las entregas tras una auto-pausa por fallos. */
export async function resumeProjectWebhookAction(id: string): Promise<Result> {
  const res = await apiMutateFirst<{ ok: boolean }>(
    [...paths(id, "/resume-webhook"), ...paths(id, "/webhook/resume")],
    { method: "POST" },
  );
  if (res.ok) refreshProject(id);
  return { ok: res.ok, error: res.error };
}

// ---- Setup links -----------------------------------------------------------

export async function createProjectSetupLinkAction(
  id: string,
  input: {
    channel: ChannelKey;
    customer: { ref: string; name: string };
    returnUrl?: string;
    failureUrl?: string;
    language?: string;
    theme?: ProjectTheme;
    reconnectConnectionId?: string;
  },
): Promise<Result & { setupLink?: SetupLink }> {
  const res = await apiMutateFirst<{ setupLink?: SetupLink; url?: string; id?: string }>(
    [`/admin/projects/${id}/setup-links`, `/admin/setup-links`],
    { method: "POST", body: { ...input, subscriberId: id } },
  );
  if (!res.ok) return { ok: false, error: res.error };
  revalidatePath(`/projects/${id}/setup-links`);
  const link =
    res.data?.setupLink ??
    (res.data?.url
      ? ({
          id: res.data.id ?? "",
          url: res.data.url,
          channel: input.channel,
          status: "active",
          setupStatus: "pending",
          expiresAt: "",
          createdAt: new Date().toISOString(),
        } as SetupLink)
      : undefined);
  return { ok: true, ...(link ? { setupLink: link } : {}) };
}

export async function revokeSetupLinkAction(id: string, linkId: string): Promise<Result> {
  const res = await apiMutateFirst<{ setupLink?: SetupLink }>(
    [
      `/admin/projects/${id}/setup-links/${linkId}/revoke`,
      `/admin/setup-links/${linkId}/revoke`,
    ],
    { method: "POST" },
  );
  if (res.ok) revalidatePath(`/projects/${id}/setup-links`);
  return { ok: res.ok, error: res.error };
}

// ---- Eventos (entregas) ----------------------------------------------------

export async function retryProjectDeliveryAction(
  id: string,
  deliveryId: string,
): Promise<Result> {
  const res = await apiMutateFirst<{ delivery: unknown }>(
    [
      `/admin/projects/${id}/deliveries/${deliveryId}/retry`,
      `/admin/deliveries/${deliveryId}/retry`,
    ],
    { method: "POST" },
  );
  if (res.ok) revalidatePath(`/projects/${id}/events`);
  return { ok: res.ok, error: res.error };
}

export async function replayProjectDeliveriesAction(
  id: string,
  input: { since: string; until?: string; connectionId?: string },
): Promise<Result & { count?: number }> {
  const res = await apiMutateFirst<{ count: number }>(
    [`/admin/projects/${id}/deliveries/replay`, `/admin/deliveries/replay`],
    { method: "POST", body: { ...input, subscriberId: id } },
  );
  if (res.ok) revalidatePath(`/projects/${id}/events`);
  return { ok: res.ok, count: res.data?.count, error: res.error };
}

// ---- Miembros --------------------------------------------------------------

export async function addProjectMemberAction(
  id: string,
  input: { email: string; role: MemberRole; name?: string },
): Promise<Result & { member?: ProjectMember }> {
  const res = await apiMutateFirst<{ member: ProjectMember }>(paths(id, "/members"), {
    method: "POST",
    body: input,
  });
  if (res.ok) revalidatePath(`/projects/${id}/members`);
  return { ok: res.ok, member: res.data?.member, error: res.error };
}

export async function updateProjectMemberAction(
  id: string,
  memberId: string,
  input: { role: MemberRole },
): Promise<Result> {
  const res = await apiMutateFirst<{ member: ProjectMember }>(
    paths(id, `/members/${memberId}`),
    { method: "PATCH", body: input },
  );
  if (res.ok) revalidatePath(`/projects/${id}/members`);
  return { ok: res.ok, error: res.error };
}

export async function removeProjectMemberAction(
  id: string,
  memberId: string,
): Promise<Result> {
  const res = await apiMutateFirst<{ ok: boolean }>(paths(id, `/members/${memberId}`), {
    method: "DELETE",
  });
  if (res.ok) revalidatePath(`/projects/${id}/members`);
  return { ok: res.ok, error: res.error };
}
