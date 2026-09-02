/**
 * Cliente server-side de channels/api (superficie /admin).
 *
 * Todos los getters devuelven `null` ante cualquier falla (api caída, sin DB,
 * no-200) para que las pantallas rendericen igual con estado vacío. Server-only:
 * se llama desde server components y server actions (fetch por request).
 *
 * Auth: se reenvía la cookie de sesión de la suite (`mh_session`) como Bearer.
 * En dev la api corre con DEV_AUTH=1 y no exige nada.
 */
import { getSessionToken } from "./session";
import type {
  AdminAccess,
  AdminMetrics,
  AuditEntry,
  ChannelMessage,
  Connection,
  ConnectionDetail,
  Delivery,
  Provider,
  Subscriber,
  Tenant,
} from "./types";

export * from "./types";

export const API_URL =
  process.env.API_INTERNAL_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  "http://localhost:4200";

async function authHeaders(): Promise<Record<string, string>> {
  try {
    const token = await getSessionToken();
    return token ? { authorization: `Bearer ${token}` } : {};
  } catch {
    // fuera del scope de una request (build/prerender) — sin auth
    return {};
  }
}

async function get<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${API_URL}${path}`, {
      headers: await authHeaders(),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Mutación genérica usada por las server actions. Devuelve el body parseado. */
export async function apiMutate<T>(
  path: string,
  init: { method: "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown },
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  try {
    const res = await fetch(`${API_URL}${path}`, {
      method: init.method,
      headers: {
        "content-type": "application/json",
        ...(await authHeaders()),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
    });
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    const error =
      !res.ok && data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : undefined;
    return { ok: res.ok, status: res.status, data: (data as T) ?? null, error };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: e instanceof Error ? e.message : "network error",
    };
  }
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

// ---- Getters ---------------------------------------------------------------

export const api = {
  access: () => get<AdminAccess>("/admin/access"),
  metrics: () => get<AdminMetrics>("/admin/metrics"),
  providers: () =>
    get<{ providers: Provider[] }>("/admin/providers").then((r) => r?.providers ?? null),
  subscribers: () =>
    get<{ subscribers: Subscriber[] }>("/admin/subscribers").then(
      (r) => r?.subscribers ?? null,
    ),
  tenants: (q?: string) =>
    get<{ tenants: Tenant[] }>(`/admin/tenants${qs({ q })}`).then((r) => r?.tenants ?? null),
  tenant: (id: string) =>
    get<{ tenant: Tenant; connections: Connection[] }>(`/admin/tenants/${id}`),
  connections: (filters: {
    channel?: string;
    status?: string;
    tenantId?: string;
    q?: string;
  } = {}) =>
    get<{ connections: Connection[] }>(`/admin/connections${qs(filters)}`).then(
      (r) => r?.connections ?? null,
    ),
  connection: (id: string) => get<ConnectionDetail>(`/admin/connections/${id}`),
  messages: (filters: {
    connectionId?: string;
    peerId?: string;
    direction?: string;
    limit?: number;
  }) =>
    get<{ messages: ChannelMessage[] }>(`/admin/messages${qs(filters)}`).then(
      (r) => r?.messages ?? null,
    ),
  deliveries: (filters: {
    status?: string;
    subscriberId?: string;
    connectionId?: string;
    limit?: number;
    cursor?: string;
  } = {}) => get<{ deliveries: Delivery[]; nextCursor?: string | null }>(
    `/admin/deliveries${qs(filters)}`,
  ),
  audit: (limit = 100) =>
    get<{ entries: AuditEntry[] }>(`/admin/audit${qs({ limit })}`).then(
      (r) => r?.entries ?? null,
    ),
};
