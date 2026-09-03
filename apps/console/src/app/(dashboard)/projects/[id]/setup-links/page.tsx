import { ApiDownCard } from "@/components/channels/api-down";
import { api } from "@/lib/api";
import { getProjectPermissions } from "@/lib/access";
import { getLocale } from "@/lib/i18n-server";
import { SetupLinksManager } from "./setup-links-client";

export const dynamic = "force-dynamic";

export default async function ProjectSetupLinksPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [links, connections, project, perms, locale] = await Promise.all([
    api.projectSetupLinks(id),
    api.projectConnections(id),
    api.project(id),
    getProjectPermissions(id),
    getLocale(),
  ]);

  return (
    <main className="flex-1 space-y-4 p-4 sm:p-6">
      {!links && <ApiDownCard locale={locale} />}
      <SetupLinksManager
        projectId={id}
        links={links ?? []}
        connections={(connections ?? []).map((c) => ({
          id: c.id,
          label: c.displayName || c.externalId,
          channel: c.channel,
        }))}
        defaultLanguage={project?.language ?? null}
        defaultPrimaryColor={
          typeof project?.theme?.primaryColor === "string" ? project.theme.primaryColor : null
        }
        canCreate={perms.canAdmin || perms.role === "DEVELOPER"}
      />
    </main>
  );
}
