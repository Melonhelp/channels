import Link from "next/link";
import {
  CircleCheck,
  Link2,
  PauseCircle,
  Users,
  Waypoints,
  Webhook,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { CopyButton } from "@/components/ui/copy-button";
import { ApiDownCard } from "@/components/channels/api-down";
import { UsageStat } from "@/components/projects/project-badges";
import { api } from "@/lib/api";
import { getProjectPermissions } from "@/lib/access";
import { dateTime } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import type { ProjectUsage } from "@/lib/types";
import { ProjectOverviewActions } from "./overview-client";

export const dynamic = "force-dynamic";

export default async function ProjectOverviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [project, usageRes, connections, perms, locale] = await Promise.all([
    api.project(id),
    api.projectUsage(id),
    api.projectConnections(id),
    getProjectPermissions(id),
    getLocale(),
  ]);

  const usage: ProjectUsage | null = usageRes?.usage ?? project?.usage ?? null;
  const messages = usage?.messages ?? 0;
  const connCount = usage?.connections ?? connections?.length ?? 0;
  const paused = project?.webhookPausedAt ?? null;

  return (
    <main className="flex-1 space-y-4 p-4 sm:p-6">
      {!project && <ApiDownCard locale={locale} />}

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Uso */}
        <Card className="lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3 px-(--card-spacing)">
            <div>
              <h2 className="font-display text-base font-semibold text-fg-2">
                {t(locale, "Uso", "Usage")}
              </h2>
              <p className="text-xs text-muted-foreground">
                {usage?.period
                  ? t(locale, `Período ${usage.period}`, `Period ${usage.period}`)
                  : t(locale, "Sin datos de uso", "No usage data")}
              </p>
            </div>
          </div>

          <div className="grid gap-3 px-(--card-spacing) sm:grid-cols-2">
            <UsageStat
              label={t(locale, "Mensajes (in + out)", "Messages (in + out)")}
              value={messages}
              locale={locale}
            />
            <UsageStat
              label={t(locale, "Conexiones activas", "Active connections")}
              value={connCount}
              locale={locale}
            />
            <UsageStat
              label={t(locale, "Entregas del período", "Deliveries this period")}
              value={usage?.deliveries ?? 0}
              locale={locale}
            />
          </div>
        </Card>

        {/* Webhook */}
        <Card>
          <div className="flex items-start justify-between gap-3 px-(--card-spacing)">
            <h2 className="font-display text-base font-semibold text-fg-2">
              {t(locale, "Webhook", "Webhook")}
            </h2>
            {paused ? (
              <Chip tone="warning">
                <PauseCircle className="size-3.5" /> {t(locale, "Pausado", "Paused")}
              </Chip>
            ) : (
              <Chip tone={project?.webhookUrl ? "success" : "muted"}>
                {project?.webhookUrl ? (
                  <>
                    <CircleCheck className="size-3.5" /> {t(locale, "Activo", "Active")}
                  </>
                ) : (
                  t(locale, "Sin URL", "No URL")
                )}
              </Chip>
            )}
          </div>
          <div className="space-y-2 px-(--card-spacing)">
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 text-[12px] text-fg-3">
                {project?.webhookUrl ?? "—"}
              </code>
              {project?.webhookUrl && (
                <CopyButton value={project.webhookUrl} label={t(locale, "Copiar", "Copy")} />
              )}
            </div>
            {paused && (
              <p className="text-xs leading-relaxed text-warning">
                {t(
                  locale,
                  `Auto-pausado el ${dateTime(paused)} por fallos consecutivos. Las entregas quedan pendientes hasta reanudar.`,
                  `Auto-paused on ${dateTime(paused)} after consecutive failures. Deliveries stay pending until you resume.`,
                )}
              </p>
            )}
          </div>
          <ProjectOverviewActions
            projectId={id}
            canAdmin={perms.canAdmin}
            hasWebhook={Boolean(project?.webhookUrl)}
            paused={Boolean(paused)}
            keyPrefix={project?.keyPrefix ?? null}
            projectName={project?.name ?? id}
          />
        </Card>
      </div>

      {/* Accesos rápidos */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          {
            href: `/projects/${id}/connections`,
            icon: Waypoints,
            title: t(locale, "Conexiones", "Connections"),
            desc: t(
              locale,
              "Cuentas de canal ruteadas a este proyecto",
              "Channel accounts routed to this project",
            ),
          },
          {
            href: `/projects/${id}/setup-links`,
            icon: Link2,
            title: t(locale, "Links de conexión", "Setup links"),
            desc: t(
              locale,
              "Onboarding hospedado para tus clientes",
              "Hosted onboarding for your customers",
            ),
          },
          {
            href: `/projects/${id}/events`,
            icon: Webhook,
            title: t(locale, "Eventos", "Events"),
            desc: t(locale, "Entregas, reintentos y replay", "Deliveries, retries and replay"),
          },
          {
            href: `/projects/${id}/members`,
            icon: Users,
            title: t(locale, "Miembros", "Members"),
            desc: t(locale, "Quién accede a este proyecto", "Who can access this project"),
            adminOnly: true,
          },
        ]
          .filter((q) => perms.canAdmin || !q.adminOnly)
          .map((q) => (
            <Link key={q.href} href={q.href} className="group">
              <Card className="h-full gap-2 transition-colors group-hover:bg-muted/40">
                <div className="flex items-center gap-2 px-(--card-spacing)">
                  <q.icon className="size-4 text-melon-active" />
                  <span className="font-medium text-fg-2">{q.title}</span>
                </div>
                <p className="px-(--card-spacing) text-xs leading-relaxed text-muted-foreground">
                  {q.desc}
                </p>
              </Card>
            </Link>
          ))}
      </div>
    </main>
  );
}
