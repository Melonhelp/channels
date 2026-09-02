import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { Topbar } from "@/components/layout/topbar";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { CopyButton } from "@/components/ui/copy-button";
import { ChannelIcon, StatusChip, SubscriberChip } from "@/components/channels/channel-badges";
import { api } from "@/lib/api";
import { dateTime, timeAgo } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import { AddRefForm } from "./add-ref-form";

export const dynamic = "force-dynamic";

export default async function TenantDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [detail, subscribers, locale] = await Promise.all([
    api.tenant(id),
    api.subscribers(),
    getLocale(),
  ]);

  if (!detail) notFound();
  const { tenant, connections } = detail;

  return (
    <>
      <Topbar title={tenant.name} subtitle={tenant.slug} />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        <Link
          href="/tenants"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-fg-2"
        >
          <ArrowLeft className="size-3.5" /> Tenants
        </Link>

        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-semibold text-fg-2">{tenant.name}</h2>
              <p className="text-xs text-muted-foreground">
                {t(locale, "Alta", "Created")} {dateTime(tenant.createdAt)} ·{" "}
                {tenant.counts.connections} {t(locale, "conexiones", "connections")}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <code className="rounded-md bg-muted px-2 py-1 text-[11px] text-fg-3">
                {tenant.id}
              </code>
              <CopyButton value={tenant.id} />
            </div>
          </div>
        </Card>

        <Card className="p-5">
          <h5 className="mb-1 font-display text-base font-semibold text-fg-2">
            {t(locale, "Referencias por producto", "Per-product references")}
          </h5>
          <p className="mb-3 text-xs text-muted-foreground">
            {t(
              locale,
              "Cómo identifica cada producto a este tenant (workspaceId de Agents, tenantId de Tickets…).",
              "How each product identifies this tenant (Agents workspaceId, Tickets tenantId…).",
            )}
          </p>
          <div className="mb-4 flex flex-wrap gap-1.5">
            {tenant.refs.map((r) => (
              <Chip key={`${r.subscriberId}-${r.externalRef}`} tone="muted">
                {r.subscriberName} · {r.externalRef}
              </Chip>
            ))}
            {tenant.refs.length === 0 && (
              <span className="text-sm text-muted-foreground">
                {t(locale, "Sin referencias todavía.", "No references yet.")}
              </span>
            )}
          </div>
          <AddRefForm tenantId={tenant.id} subscribers={subscribers ?? []} />
        </Card>

        <Card className="p-0">
          <div className="px-5 py-4">
            <h5 className="font-display text-base font-semibold text-fg-2">
              {t(locale, "Conexiones", "Connections")}
            </h5>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-sm">
              <thead>
                <tr className="border-y border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Canal", "Channel")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Conexión", "Connection")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Estado", "Status")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Rutas", "Routes")}</th>
                  <th className="px-4 py-2.5 font-medium">
                    {t(locale, "Último entrante", "Last inbound")}
                  </th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(connections ?? []).map((c) => (
                  <tr key={c.id} className="transition-colors hover:bg-muted/50">
                    <td className="px-4 py-3">
                      <ChannelIcon channel={c.channel} />
                    </td>
                    <td className="max-w-[240px] px-4 py-3">
                      <Link
                        href={`/connections/${c.id}`}
                        className="block truncate font-medium text-fg-2 hover:underline"
                      >
                        {c.displayName || c.externalId}
                      </Link>
                      <span className="block truncate text-xs text-muted-foreground">
                        {c.externalId}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <StatusChip status={c.status} locale={locale} />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {(c.routes ?? []).map((r) => (
                          <SubscriberChip
                            key={r.id}
                            name={r.subscriberName}
                            kind={r.subscriberKind}
                            active={r.active}
                          />
                        ))}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                      {timeAgo(c.lastInboundAt, locale)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/connections/${c.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-melon-active hover:underline"
                      >
                        {t(locale, "Ver", "View")} <ChevronRight className="size-3.5" />
                      </Link>
                    </td>
                  </tr>
                ))}
                {(connections ?? []).length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      {t(
                        locale,
                        "Este tenant todavía no conectó ningún canal.",
                        "This tenant hasn't connected any channel yet.",
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      </main>
    </>
  );
}
