/**
 * Cliente server-side de channels/api (superficie /admin).
 *
 * Todos los getters devuelven `null` ante cualquier falla (api caída, sin DB,
 * no-200) para que las pantallas rendericen igual con estado vacío. Server-only:
 * se llama desde server components y server actions (fetch por request).
 *
 * Auth: se reenvía la cookie de sesión de la consola como Bearer.
 * Con AUTH_MODE=dev la api no exige nada.
 */
import { getSessionToken } from "./session";
import type {
  AdminAccess,
  AdminMetrics,
  TelemetryStatus,
  AuditEntry,
  ChannelMessage,
  Connection,
  ConnectionDetail,
  Delivery,
  ProjectCustomer,
  ProjectDetail,
  ProjectMember,
  ProjectSummary,
  ProjectUsage,
  Provider,
  SetupLink,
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

/**
 * Igual que `apiMutate`, pero probando varias rutas: el gateway está migrando
 * de `/admin/subscribers/:id/*` (superadmin) a `/admin/projects/:id/*`
 * (scopeado por membresía). Se usa la primera que no conteste 404/405, así la
 * consola funciona con las dos superficies.
 */
export async function apiMutateFirst<T>(
  paths: string[],
  init: { method: "POST" | "PATCH" | "PUT" | "DELETE"; body?: unknown },
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  let last: { ok: boolean; status: number; data: T | null; error?: string } | null = null;
  for (const path of paths) {
    const res = await apiMutate<T>(path, init);
    if (res.ok || (res.status !== 404 && res.status !== 405 && res.status !== 0)) return res;
    last = res;
  }
  return last ?? { ok: false, status: 0, data: null, error: "network error" };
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
  telemetry: () => get<TelemetryStatus>("/admin/telemetry"),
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

  // ---- Proyectos ----------------------------------------------------------
  //
  // Cada getter prueba la ruta scopeada por proyecto (`/admin/projects/:id/*`,
  // la que ve un miembro no-superadmin) y cae a la superficie superadmin si la
  // api todavía no la expone. Todo devuelve `null` ante cualquier falla.

  /** Proyectos del usuario (todos, si es superadmin). */
  projects: async (): Promise<ProjectSummary[] | null> => {
    const scoped = await get<{ projects: ProjectSummary[] }>("/admin/projects");
    if (scoped?.projects) return scoped.projects;
    const subs = await get<{ subscribers: Subscriber[] }>("/admin/subscribers");
    if (!subs?.subscribers) return null;
    return subs.subscribers.map(subscriberToProject);
  },

  project: async (id: string): Promise<ProjectDetail | null> => {
    const scoped = await get<{ project: ProjectDetail }>(`/admin/projects/${id}`);
    if (scoped?.project) return scoped.project;
    const sub = await get<{ subscriber: Subscriber }>(`/admin/subscribers/${id}`);
    if (sub?.subscriber) return subscriberToProject(sub.subscriber);
    // Última red: la lista (la api vieja no tiene detalle por id).
    const list = await get<{ subscribers: Subscriber[] }>("/admin/subscribers");
    const found = list?.subscribers?.find((s) => s.id === id);
    return found ? subscriberToProject(found) : null;
  },

  /** Uso del período corriente. */
  projectUsage: async (
    id: string,
  ): Promise<{ usage: ProjectUsage } | null> =>
    (await get<{ usage: ProjectUsage }>(
      `/admin/projects/${id}/usage`,
    )) ??
    (await get<{ usage: ProjectUsage }>(
      `/admin/subscribers/${id}/usage`,
    )),

  projectConnections: async (id: string): Promise<Connection[] | null> =>
    (
      await get<{ connections: Connection[] }>(`/admin/projects/${id}/connections`)
    )?.connections ??
    (await get<{ connections: Connection[] }>(`/admin/connections${qs({ subscriberId: id })}`))
      ?.connections ??
    null,

  projectCustomers: async (id: string): Promise<ProjectCustomer[] | null> => {
    const scoped = await get<{ customers: ProjectCustomer[] }>(
      `/admin/projects/${id}/customers`,
    );
    if (scoped?.customers) return scoped.customers;
    const tenants = await get<{ tenants: Tenant[] }>(`/admin/tenants${qs({ subscriberId: id })}`);
    if (!tenants?.tenants) return null;
    return tenants.tenants
      .filter((t) => (t.refs ?? []).some((r) => r.subscriberId === id) || !t.refs?.length)
      .map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        externalRef: t.refs?.find((r) => r.subscriberId === id)?.externalRef ?? null,
        createdAt: t.createdAt,
        counts: { connections: t.counts?.connections ?? 0 },
      }));
  },

  projectSetupLinks: async (id: string): Promise<SetupLink[] | null> =>
    (await get<{ setupLinks: SetupLink[] }>(`/admin/projects/${id}/setup-links`))?.setupLinks ??
    (await get<{ setupLinks: SetupLink[] }>(`/admin/setup-links${qs({ subscriberId: id })}`))
      ?.setupLinks ??
    null,

  projectDeliveries: async (
    id: string,
    filters: { status?: string; limit?: number; cursor?: string } = {},
  ): Promise<{ deliveries: Delivery[]; nextCursor?: string | null } | null> =>
    (await get<{ deliveries: Delivery[]; nextCursor?: string | null }>(
      `/admin/projects/${id}/deliveries${qs(filters)}`,
    )) ??
    (await get<{ deliveries: Delivery[]; nextCursor?: string | null }>(
      `/admin/deliveries${qs({ ...filters, subscriberId: id })}`,
    )),

  projectMembers: async (id: string): Promise<ProjectMember[] | null> =>
    (await get<{ members: ProjectMember[] }>(`/admin/projects/${id}/members`))?.members ??
    (await get<{ members: ProjectMember[] }>(`/admin/subscribers/${id}/members`))?.members ??
    null,
};

/** Adapta un `Subscriber` de la api superadmin al shape de proyecto. */
export function subscriberToProject(s: Subscriber): ProjectDetail {
  return {
    id: s.id,
    name: s.name,
    slug: s.slug ?? null,
    ...(s.usage ? { usage: s.usage } : {}),
    active: s.active,
    keyPrefix: s.keyPrefix,
    webhookUrl: s.webhookUrl,
    webhookPausedAt: s.webhookPausedAt ?? null,
    createdAt: s.createdAt,
    counts: {
      routes: s.counts?.routes ?? 0,
      deliveriesPending: s.counts?.deliveriesPending ?? 0,
      deliveriesDead: s.counts?.deliveriesDead ?? 0,
    },
  };
}
