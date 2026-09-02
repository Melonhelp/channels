import { notFound } from "next/navigation";
import { Sidebar } from "@/components/layout/sidebar";
import { api } from "@/lib/api";

/**
 * Shell de la consola. El gate real de superadmin vive en la api
 * (GET /admin/access); acá solo evitamos renderizar la consola a quien no
 * corresponde — un 404, sin revelar que la ruta existe.
 *
 * Si la api NO responde (access === null) igual renderizamos: las pantallas
 * muestran su estado vacío y un aviso de "API no disponible". Solo un
 * `isPlatformAdmin: false` explícito produce el 404.
 */
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const access = await api.access();
  if (access && !access.isPlatformAdmin) notFound();

  const metrics = await api.metrics();

  return (
    <div className="flex min-h-svh w-full bg-background">
      <Sidebar
        deliveriesPending={metrics?.deliveries.pending ?? null}
        connections={metrics?.connections.total ?? null}
        email={access?.email ?? null}
      />
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
