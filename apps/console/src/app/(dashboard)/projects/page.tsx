import Link from "next/link";
import { ArrowRight, FolderKanban, PauseCircle } from "lucide-react";
import { Topbar } from "@/components/layout/topbar";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { ApiDownCard } from "@/components/channels/api-down";
import { RoleChip, UsageStat } from "@/components/projects/project-badges";
import { LanguageSwitcher } from "@/components/i18n";
import { api } from "@/lib/api";
import { getAccess } from "@/lib/access";
import { formatNumber } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import type { MemberRole, ProjectSummary } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function ProjectsPage() {
  const [projects, access, locale] = await Promise.all([api.projects(), getAccess(), getLocale()]);
  const roleOf = (id: string): MemberRole | null =>
    access.projects.find((p) => p.id === id)?.role ?? null;

  const rows: ProjectSummary[] = projects ?? [];

  return (
    <>
      <Topbar
        title={t(locale, "Proyectos", "Projects")}
        actions={<LanguageSwitcher />}
        subtitle={
          access.isPlatformAdmin
            ? t(
                locale,
                "Todos los proyectos de la plataforma",
                "Every project on the platform",
              )
            : t(locale, "Los proyectos donde participás", "The projects you belong to")
        }
      />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        {!projects && <ApiDownCard locale={locale} />}

        {rows.length === 0 && projects !== null && (
          <Card className="items-center gap-2 py-10 text-center">
            <FolderKanban className="mx-auto size-8 text-muted-foreground" />
            <p className="font-medium text-fg-2">
              {t(locale, "Todavía no hay proyectos", "No projects yet")}
            </p>
            <p className="mx-auto max-w-md text-sm text-muted-foreground">
              {access.isPlatformAdmin
                ? t(
                    locale,
                    "Creá el primero desde Suscriptores: cada suscriptor es un proyecto con su API key y su webhook.",
                    "Create the first one from Subscribers: each subscriber is a project with its own API key and webhook.",
                  )
                : t(
                    locale,
                    "Pedile a quien administra la cuenta que te sume como miembro de un proyecto.",
                    "Ask an account admin to add you as a member of a project.",
                  )}
            </p>
          </Card>
        )}

        <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {rows.map((p) => {
            const usage = p.usage;
            const role = p.role ?? roleOf(p.id);
            return (
              <Card key={p.id} className="gap-3">
                <div className="flex items-start justify-between gap-3 px-(--card-spacing)">
                  <div className="min-w-0">
                    <Link
                      href={`/projects/${p.id}`}
                      className="block truncate font-display text-base font-semibold text-fg-2 hover:underline"
                    >
                      {p.name}
                    </Link>
                    <p className="truncate text-xs text-muted-foreground">
                      {p.slug ? `${p.slug} · ` : ""}
                      {p.id}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                    {role && <RoleChip role={role} locale={locale} />}
                    {!p.active && (
                      <Chip tone="muted">{t(locale, "Inactivo", "Inactive")}</Chip>
                    )}
                  </div>
                </div>

                <div className="space-y-2.5 px-(--card-spacing)">
                  <UsageStat
                    label={t(
                      locale,
                      `Mensajes ${usage?.period ?? ""}`.trim(),
                      `Messages ${usage?.period ?? ""}`.trim(),
                    )}
                    value={usage?.messages ?? 0}
                    locale={locale}
                  />
                  <UsageStat
                    label={t(locale, "Conexiones", "Connections")}
                    value={usage?.connections ?? p.counts?.connections ?? 0}
                    locale={locale}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 px-(--card-spacing) text-xs text-muted-foreground">
                  <span className="flex items-center gap-2">
                    <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-fg-3">
                      {p.keyPrefix}…
                    </code>
                    {p.webhookPausedAt && (
                      <span className="inline-flex items-center gap-1 text-warning">
                        <PauseCircle className="size-3.5" />
                        {t(locale, "Webhook pausado", "Webhook paused")}
                      </span>
                    )}
                    {p.counts?.customers != null && (
                      <span>
                        {formatNumber(p.counts.customers, locale)}{" "}
                        {t(locale, "clientes", "customers")}
                      </span>
                    )}
                  </span>
                  <Link
                    href={`/projects/${p.id}`}
                    className="inline-flex items-center gap-1 font-medium text-melon-active hover:underline"
                  >
                    {t(locale, "Abrir", "Open")} <ArrowRight className="size-3.5" />
                  </Link>
                </div>
              </Card>
            );
          })}
        </div>
      </main>
    </>
  );
}
