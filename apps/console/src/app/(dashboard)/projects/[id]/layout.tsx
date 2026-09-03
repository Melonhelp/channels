import { notFound } from "next/navigation";
import { Topbar } from "@/components/layout/topbar";
import { ProjectTabs } from "@/components/projects/project-tabs";
import { ProjectSwitcher } from "@/components/projects/project-switcher";
import { api } from "@/lib/api";
import { getProjectPermissions } from "@/lib/access";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

/**
 * Workspace de un proyecto: una sola topbar + pestañas para todas las
 * secciones. El gate real lo hace la api; acá 404eamos si sabemos que la
 * persona no es miembro ni superadmin (sin revelar que el proyecto existe).
 */
export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [perms, project, locale] = await Promise.all([
    getProjectPermissions(id),
    api.project(id),
    getLocale(),
  ]);
  if (!perms.canView) notFound();

  const name = project?.name ?? id;

  return (
    <>
      <Topbar
        title={name}
        subtitle={t(locale, "Proyecto de Channels", "Channels project")}
        actions={
          perms.projects.length > 1 || perms.isPlatformAdmin ? (
            <ProjectSwitcher current={{ id, name }} projects={perms.projects} />
          ) : undefined
        }
      />
      <ProjectTabs projectId={id} canAdmin={perms.canAdmin} />
      {children}
    </>
  );
}
