import { notFound } from "next/navigation";
import { ApiDownCard } from "@/components/channels/api-down";
import { api } from "@/lib/api";
import { getProjectPermissions } from "@/lib/access";
import { getLocale } from "@/lib/i18n-server";
import { ProjectSettings } from "./settings-client";

export const dynamic = "force-dynamic";

export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [perms, project, locale] = await Promise.all([
    getProjectPermissions(id),
    api.project(id),
    getLocale(),
  ]);
  if (!perms.canAdmin) notFound();

  return (
    <main className="flex-1 space-y-4 p-4 sm:p-6">
      {!project && <ApiDownCard locale={locale} />}
      <ProjectSettings
        projectId={id}
        project={project}
        canDeactivate={perms.isPlatformAdmin || perms.role === "OWNER"}
      />
    </main>
  );
}
