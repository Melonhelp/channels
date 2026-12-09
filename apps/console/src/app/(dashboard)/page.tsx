import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Waypoints, Inbox, Truck, Ban, ArrowRight, CircleCheck, TriangleAlert } from "lucide-react";
import { Topbar } from "@/components/layout/topbar";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { CopyButton } from "@/components/ui/copy-button";
import { StatTile } from "@/components/dashboard/stat-tile";
import { ApiDownCard } from "@/components/channels/api-down";
import { SecurityUpdatesForm } from "@/components/telemetry/security-updates-form";
import { SECURITY_UPDATES_COOKIE } from "@/lib/security-updates";
import {
  ChannelIcon,
  CHANNEL_LABEL,
  DeliveryStatusChip,
} from "@/components/channels/channel-badges";
import { api, CHANNELS } from "@/lib/api";
import { dateTime, timeAgo } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  // El resumen de plataforma es del superadmin; un miembro de proyecto entra
  // directo a su workspace.
  const access = await api.access();
  if (access && !access.isPlatformAdmin) redirect("/projects");

  const showSecurityUpdates = !(await cookies()).get(SECURITY_UPDATES_COOKIE);
  const [metrics, providers, failed, dead, audit, locale] = await Promise.all([
    api.metrics(),
    api.providers(),
    api.deliveries({ status: "FAILED", limit: 6 }),
    api.deliveries({ status: "DEAD", limit: 6 }),
    api.audit(8),
    getLocale(),
  ]);

  const failedDeliveries = [...(failed?.deliveries ?? []), ...(dead?.deliveries ?? [])]
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, 8);

  return (
    <>
      <Topbar
        title={t(locale, "Resumen", "Overview")}
        subtitle={t(
          locale,
          "Estado de los canales compartidos por los proyectos",
          "Status of the channels shared by your projects",
        )}
      />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        {!metrics && <ApiDownCard locale={locale} />}

        {metrics && (
          <SecurityUpdatesForm locale={locale} dismissible hidden={!showSecurityUpdates} />
        )}

        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            icon={Waypoints}
            value={metrics?.connections.byStatus.active ?? 0}
            label={t(
              locale,
              `Conexiones activas · ${metrics?.connections.total ?? 0} totales`,
              `Active connections · ${metrics?.connections.total ?? 0} total`,
            )}
            tone="melon"
          />
          <StatTile
            icon={Inbox}
            value={metrics?.messages.inbound24h ?? 0}
            label={t(
              locale,
              `Mensajes entrantes 24h · ${metrics?.messages.outbound24h ?? 0} salientes`,
              `Inbound messages 24h · ${metrics?.messages.outbound24h ?? 0} outbound`,
            )}
            tone="blue"
          />
          <StatTile
            icon={Truck}
            value={metrics?.deliveries.pending ?? 0}
            label={t(
              locale,
              `Entregas pendientes · ${metrics?.deliveries.delivered24h ?? 0} entregadas 24h`,
              `Pending deliveries · ${metrics?.deliveries.delivered24h ?? 0} delivered 24h`,
            )}
            tone="green"
          />
          <StatTile
            icon={Ban}
            value={metrics?.deliveries.dead ?? 0}
            label={t(
              locale,
              `Entregas DEAD · ${metrics?.deliveries.failed ?? 0} fallidas`,
              `DEAD deliveries · ${metrics?.deliveries.failed ?? 0} failed`,
            )}
            tone="orange"
          />
        </div>

        <div className="grid items-start gap-4 lg:grid-cols-2">
          {/* Conexiones por canal */}
          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <h5 className="font-display text-base font-semibold text-fg-2">
                {t(locale, "Conexiones por canal", "Connections by channel")}
              </h5>
              <Link
                href="/connections"
                className="inline-flex items-center gap-1 text-xs font-medium text-melon-active hover:underline"
              >
                {t(locale, "Ver todas", "See all")} <ArrowRight className="size-3.5" />
              </Link>
            </div>
            <div className="flex flex-col gap-2.5">
              {CHANNELS.map((ch) => (
                <div key={ch} className="flex items-center gap-3">
                  <ChannelIcon channel={ch} />
                  <Link
                    href={`/connections?channel=${ch}`}
                    className="flex-1 text-[13px] font-medium text-fg-2 hover:underline"
                  >
                    {CHANNEL_LABEL[ch]}
                  </Link>
                  <span className="font-display text-base font-semibold text-fg-2">
                    {metrics?.connections.byChannel?.[ch] ?? 0}
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5 border-t border-border pt-3 text-xs">
              <Chip tone="success">
                {metrics?.connections.byStatus.active ?? 0} {t(locale, "activas", "active")}
              </Chip>
              <Chip tone="warning">
                {metrics?.connections.byStatus.pending ?? 0} {t(locale, "pendientes", "pending")}
              </Chip>
              <Chip tone="warning">
                {metrics?.connections.byStatus.expired ?? 0} {t(locale, "expiradas", "expired")}
              </Chip>
              <Chip tone="muted">
                {metrics?.connections.byStatus.disconnected ?? 0}{" "}
                {t(locale, "desconectadas", "disconnected")}
              </Chip>
              <Chip tone="danger">
                {metrics?.connections.byStatus.error ?? 0} {t(locale, "con error", "in error")}
              </Chip>
            </div>
          </Card>

          {/* Providers */}
          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <h5 className="font-display text-base font-semibold text-fg-2">
                {t(locale, "Estado de los providers", "Provider status")}
              </h5>
              <Link
                href="/settings"
                className="inline-flex items-center gap-1 text-xs font-medium text-melon-active hover:underline"
              >
                {t(locale, "Ajustes", "Settings")} <ArrowRight className="size-3.5" />
              </Link>
            </div>
            <div className="flex flex-col divide-y divide-border">
              {(providers ?? []).map((p) => (
                <div key={p.key} className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-center gap-2.5">
                    <ChannelIcon channel={p.channel} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold text-fg-2">{p.key}</div>
                      <div className="text-xs text-muted-foreground">
                        {CHANNEL_LABEL[p.channel] ?? p.channel}
                      </div>
                    </div>
                    {p.enabled ? (
                      <Chip tone="success">
                        <CircleCheck className="size-3" /> {t(locale, "Activo", "Enabled")}
                      </Chip>
                    ) : (
                      <Chip tone="danger">
                        <TriangleAlert className="size-3" />{" "}
                        {t(locale, "Sin configurar", "Not configured")}
                      </Chip>
                    )}
                  </div>
                  {p.webhookUrl && (
                    <div className="flex items-center gap-2 pl-[42px]">
                      <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1 text-[11px] text-fg-3">
                        {p.webhookUrl}
                      </code>
                      <CopyButton value={p.webhookUrl} />
                    </div>
                  )}
                  {p.missingEnv.length > 0 && (
                    <p className="pl-[42px] text-[11px] text-destructive">
                      {t(locale, "Falta configurar:", "Missing env:")} {p.missingEnv.join(", ")}
                    </p>
                  )}
                </div>
              ))}
              {(providers ?? []).length === 0 && (
                <p className="py-2 text-sm text-muted-foreground">
                  {t(locale, "Sin providers registrados.", "No providers registered.")}
                </p>
              )}
            </div>
          </Card>

          {/* Entregas fallidas */}
          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <h5 className="font-display text-base font-semibold text-fg-2">
                {t(locale, "Últimas entregas fallidas", "Latest failed deliveries")}
              </h5>
              <Link
                href="/deliveries?status=FAILED"
                className="inline-flex items-center gap-1 text-xs font-medium text-melon-active hover:underline"
              >
                {t(locale, "Ver entregas", "See deliveries")} <ArrowRight className="size-3.5" />
              </Link>
            </div>
            <div className="flex flex-col divide-y divide-border">
              {failedDeliveries.map((d) => (
                <div key={d.id} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13px] font-medium text-fg-2">
                        {d.eventType}
                      </span>
                      <DeliveryStatusChip status={d.status} locale={locale} />
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {d.subscriberName} · {d.attempts}{" "}
                      {t(locale, "intentos", "attempts")} · {timeAgo(d.createdAt, locale)}
                    </div>
                    {d.lastError && (
                      <div className="truncate text-[11px] text-destructive" title={d.lastError}>
                        {d.lastError}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {failedDeliveries.length === 0 && (
                <p className="py-2 text-sm text-muted-foreground">
                  {t(locale, "Sin entregas fallidas. 🎉", "No failed deliveries. 🎉")}
                </p>
              )}
            </div>
          </Card>

          {/* Auditoría */}
          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <h5 className="font-display text-base font-semibold text-fg-2">
                {t(locale, "Actividad reciente", "Recent activity")}
              </h5>
              <Link
                href="/audit"
                className="inline-flex items-center gap-1 text-xs font-medium text-melon-active hover:underline"
              >
                {t(locale, "Ver auditoría", "See audit log")} <ArrowRight className="size-3.5" />
              </Link>
            </div>
            <div className="flex flex-col divide-y divide-border">
              {(audit ?? []).map((e) => (
                <div key={e.id} className="py-2.5 first:pt-0 last:pb-0">
                  <div className="flex items-center gap-2">
                    <Chip tone="muted">{e.action}</Chip>
                    <span className="truncate text-[13px] text-fg-2">{e.target ?? "—"}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {e.actor} · {dateTime(e.createdAt)}
                  </div>
                </div>
              ))}
              {(audit ?? []).length === 0 && (
                <p className="py-2 text-sm text-muted-foreground">
                  {t(locale, "Sin actividad registrada.", "No activity recorded.")}
                </p>
              )}
            </div>
          </Card>
        </div>
      </main>
    </>
  );
}
