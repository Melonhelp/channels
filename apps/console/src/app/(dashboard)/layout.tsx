import { Sidebar } from "@/components/layout/sidebar";
import { api } from "@/lib/api";

/**
 * Shell de la consola. Dos audiencias:
 *
 * - **superadmin de plataforma** (`PLATFORM_ADMIN_EMAILS`): ve la consola de
 *   operador completa (conexiones, tenants, suscriptores, entregas, auditoría)
 *   más sus proyectos;
 * - **miembro de un proyecto**: ve solo "Proyectos" y el workspace de
 *   los suyos. El gate duro de cada sección vive en la api; acá se decide qué
 *   se dibuja, y `(superadmin)/layout.tsx` hace el 404 de las rutas de operador.
 *
 * Si la api NO responde (access === null) igual renderizamos: las pantallas
 * muestran su estado vacío y el aviso de "API no disponible".
 */
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const access = await api.access();
  const isPlatformAdmin = access?.isPlatformAdmin ?? false;
  const metrics = isPlatformAdmin ? await api.metrics() : null;

  return (
    <div className="flex min-h-svh w-full bg-background">
      <Sidebar
        deliveriesPending={metrics?.deliveries.pending ?? null}
        connections={metrics?.connections.total ?? null}
        email={access?.email ?? null}
        isPlatformAdmin={isPlatformAdmin}
        projects={access?.projects ?? []}
      />
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
