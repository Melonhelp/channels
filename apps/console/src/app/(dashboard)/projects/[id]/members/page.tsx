import { notFound } from "next/navigation";
import { ApiDownCard } from "@/components/channels/api-down";
import { api } from "@/lib/api";
import { getProjectPermissions } from "@/lib/access";
import { getLocale } from "@/lib/i18n-server";
import { MembersManager } from "./members-client";

export const dynamic = "force-dynamic";

export default async function ProjectMembersPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [perms, members, locale] = await Promise.all([
    getProjectPermissions(id),
    api.projectMembers(id),
    getLocale(),
  ]);
  // Miembros es de administración: DEVELOPER/VIEWER no ven la sección.
  if (!perms.canAdmin) notFound();

  return (
    <main className="flex-1 space-y-4 p-4 sm:p-6">
      {!members && <ApiDownCard locale={locale} />}
      <MembersManager
        projectId={id}
        members={members ?? []}
        currentEmail={perms.email}
      />
    </main>
  );
}
