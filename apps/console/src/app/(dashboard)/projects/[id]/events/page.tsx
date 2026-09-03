import Link from "next/link";
import { Card } from "@/components/ui/card";
import { ApiDownCard } from "@/components/channels/api-down";
import { api } from "@/lib/api";
import { getProjectPermissions } from "@/lib/access";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import { DELIVERY_STATUSES } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ProjectEvents } from "./events-client";

export const dynamic = "force-dynamic";

export default async function ProjectEventsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ status?: string }>;
}) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const status = sp.status ?? "";
  const [res, perms, locale] = await Promise.all([
    api.projectDeliveries(id, { ...(status ? { status } : {}), limit: 100 }),
    getProjectPermissions(id),
    getLocale(),
  ]);

  const filters: { value: string; label: string }[] = [
    { value: "", label: t(locale, "Todas", "All") },
    ...DELIVERY_STATUSES.map((s) => ({ value: s, label: s })),
  ];

  return (
    <main className="flex-1 space-y-4 p-4 sm:p-6">
      {!res && <ApiDownCard locale={locale} />}

      <div className="flex flex-wrap items-center gap-1.5">
        {filters.map((f) => (
          <Link
            key={f.value || "all"}
            href={f.value ? `/projects/${id}/events?status=${f.value}` : `/projects/${id}/events`}
            className={cn(
              "rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
              status === f.value
                ? "bg-primary text-rind"
                : "bg-card text-fg-4 ring-1 ring-foreground/10 hover:bg-muted",
            )}
          >
            {f.label}
          </Link>
        ))}
      </div>

      <Card className="p-0">
        <ProjectEvents
          projectId={id}
          deliveries={res?.deliveries ?? []}
          canReplay={perms.canAdmin}
        />
      </Card>
    </main>
  );
}
