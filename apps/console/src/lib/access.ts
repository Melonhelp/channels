import { api } from "./api";
import { canAdminProject, type AdminAccess, type MemberRole, type ProjectAccess } from "./types";

export type ConsoleAccess = {
  isPlatformAdmin: boolean;
  email: string | null;
  projects: ProjectAccess[];
  /** La api no contestó: se renderiza igual, con estado vacío. */
  unknown: boolean;
};

/** `GET /admin/access` normalizado. Nunca lanza. */
export async function getAccess(): Promise<ConsoleAccess> {
  const raw: AdminAccess | null = await api.access();
  return {
    isPlatformAdmin: raw?.isPlatformAdmin ?? false,
    email: raw?.email ?? null,
    projects: raw?.projects ?? [],
    unknown: raw === null,
  };
}

export type ProjectPermissions = ConsoleAccess & {
  role: MemberRole | null;
  /** OWNER/ADMIN del proyecto, o superadmin de plataforma. */
  canAdmin: boolean;
  /** Es miembro o superadmin (puede ver el workspace). */
  canView: boolean;
};

/**
 * Permisos sobre un proyecto. Con la api caída (`unknown`) se asume que puede
 * ver y administrar: las pantallas van a mostrar el estado vacío igual, y el
 * gate real lo hace la api en cada request.
 */
export async function getProjectPermissions(projectId: string): Promise<ProjectPermissions> {
  const access = await getAccess();
  const role = access.projects.find((p) => p.id === projectId)?.role ?? null;
  return {
    ...access,
    role,
    canAdmin: access.unknown || access.isPlatformAdmin || canAdminProject(role),
    canView: access.unknown || access.isPlatformAdmin || role !== null,
  };
}
