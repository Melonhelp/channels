import { notFound } from "next/navigation";
import { api } from "@/lib/api";

/**
 * Gate de las secciones de operador (conexiones, tenants, suscriptores,
 * entregas, auditoría, ajustes de plataforma). El gate real vive en la api
 * (GET /admin/access + requirePlatformAdmin); acá solo evitamos renderizarle
 * la consola a quien no corresponde — un 404, sin revelar que la ruta existe.
 *
 * Si la api no responde (access === null) renderizamos igual: las pantallas
 * muestran su estado vacío. Solo un `isPlatformAdmin: false` explícito 404ea.
 */
export default async function SuperadminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const access = await api.access();
  if (access && !access.isPlatformAdmin) notFound();
  return <>{children}</>;
}
