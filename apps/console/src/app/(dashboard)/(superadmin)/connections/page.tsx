import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Topbar } from "@/components/layout/topbar";
import { Card } from "@/components/ui/card";
import { ApiDownCard } from "@/components/channels/api-down";
import {
  ChannelIcon,
  StatusChip,
  SubscriberChip,
} from "@/components/channels/channel-badges";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import { ConnectionFilters } from "./filters";
import { SetupLinkDialog } from "./setup-link-dialog";

export const dynamic = "force-dynamic";

export default async function ConnectionsPage({
  searchParams,
}: {
  searchParams: Promise<{ channel?: string; status?: string; q?: string; tenantId?: string }>;
}) {
  const sp = await searchParams;
  const filters = {
    channel: sp.channel ?? "",
    status: sp.status ?? "",
    q: sp.q ?? "",
    tenantId: sp.tenantId ?? "",
  };

  const [connections, tenants, subscribers, locale] = await Promise.all([
    api.connections(filters),
    api.tenants(),
    api.subscribers(),
    getLocale(),
  ]);

  const rows = connections ?? [];

  return (
    <>
      <Topbar
        title={t(locale, "Conexiones", "Connections")}
        subtitle={t(
          locale,
          "Cuentas de canal conectadas por los tenants",
          "Channel accounts connected by tenants",
        )}
      />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        {!connections && <ApiDownCard locale={locale} />}

        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <ConnectionFilters {...filters} />
          <SetupLinkDialog tenants={tenants ?? []} subscribers={subscribers ?? []} />
        </div>

        <Card className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Canal", "Channel")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Conexión", "Connection")}</th>
                  <th className="px-4 py-2.5 font-medium">Tenant</th>
                  <th className="px-4 py-2.5 font-medium">Provider</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Estado", "Status")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Rutas", "Routes")}</th>
                  <th className="px-4 py-2.5 font-medium">
                    {t(locale, "Último entrante", "Last inbound")}
                  </th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((c) => (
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
                    <td className="max-w-[160px] px-4 py-3">
                      <Link
                        href={`/tenants/${c.tenantId}`}
                        className="block truncate text-fg-3 hover:underline"
                      >
                        {c.tenant?.name ?? c.tenantName ?? c.tenantId}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-xs text-muted-foreground">{c.provider}</td>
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
                        {(c.routes ?? []).length === 0 && (
                          <span className="text-xs text-muted-foreground">
                            {t(locale, "sin rutas", "no routes")}
                          </span>
                        )}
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
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      {t(
                        locale,
                        "No hay conexiones con estos filtros.",
                        "No connections match these filters.",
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
