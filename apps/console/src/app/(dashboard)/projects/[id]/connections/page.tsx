import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { ApiDownCard } from "@/components/channels/api-down";
import { ChannelIcon, StatusChip } from "@/components/channels/channel-badges";
import { api } from "@/lib/api";
import { getProjectPermissions } from "@/lib/access";
import { timeAgo } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export default async function ProjectConnectionsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [connections, perms, locale] = await Promise.all([
    api.projectConnections(id),
    getProjectPermissions(id),
    getLocale(),
  ]);
  const rows = connections ?? [];

  return (
    <main className="flex-1 space-y-4 p-4 sm:p-6">
      {!connections && <ApiDownCard locale={locale} />}

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[840px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">{t(locale, "Canal", "Channel")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Conexión", "Connection")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Cliente", "Customer")}</th>
                <th className="px-4 py-2.5 font-medium">Provider</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Estado", "Status")}</th>
                <th className="px-4 py-2.5 font-medium">
                  {t(locale, "Último entrante", "Last inbound")}
                </th>
                {perms.isPlatformAdmin && <th className="px-4 py-2.5" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((c) => (
                <tr key={c.id} className="transition-colors hover:bg-muted/50">
                  <td className="px-4 py-3">
                    <ChannelIcon channel={c.channel} />
                  </td>
                  <td className="max-w-[260px] px-4 py-3">
                    <span className="block truncate font-medium text-fg-2">
                      {c.displayName || c.externalId}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {c.externalId}
                    </span>
                  </td>
                  <td className="max-w-[180px] px-4 py-3">
                    <span className="block truncate text-fg-3">
                      {c.tenant?.name ?? c.tenantName ?? c.tenantId}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-muted-foreground">{c.provider}</td>
                  <td className="px-4 py-3">
                    <StatusChip status={c.status} locale={locale} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                    {timeAgo(c.lastInboundAt, locale)}
                  </td>
                  {perms.isPlatformAdmin && (
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/connections/${c.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-melon-active hover:underline"
                      >
                        {t(locale, "Ver", "View")} <ChevronRight className="size-3.5" />
                      </Link>
                    </td>
                  )}
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td
                    colSpan={perms.isPlatformAdmin ? 7 : 6}
                    className="px-4 py-8 text-center text-sm text-muted-foreground"
                  >
                    {t(
                      locale,
                      "Este proyecto todavía no tiene conexiones. Generá un link de conexión para que tu cliente conecte su canal.",
                      "This project has no connections yet. Create a setup link so your customer can connect their channel.",
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <p className="text-xs text-muted-foreground">
        {t(
          locale,
          "Se listan las conexiones con una ruta activa hacia este proyecto.",
          "These are the connections with an active route to this project.",
        )}
      </p>
    </main>
  );
}
