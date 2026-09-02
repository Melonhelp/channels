import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Topbar } from "@/components/layout/topbar";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { ApiDownCard } from "@/components/channels/api-down";
import { api } from "@/lib/api";
import { dateTime } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import { TenantSearch } from "./search";

export const dynamic = "force-dynamic";

export default async function TenantsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const [tenants, locale] = await Promise.all([api.tenants(q), getLocale()]);
  const rows = tenants ?? [];

  return (
    <>
      <Topbar
        title="Tenants"
        subtitle={t(
          locale,
          "Clientes de la plataforma y sus referencias por producto",
          "Platform customers and their per-product references",
        )}
      />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        {!tenants && <ApiDownCard locale={locale} />}
        <TenantSearch q={q ?? ""} />

        <Card className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Tenant", "Tenant")}</th>
                  <th className="px-4 py-2.5 font-medium">Slug</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Referencias", "References")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Conexiones", "Connections")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Alta", "Created")}</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((tn) => (
                  <tr key={tn.id} className="transition-colors hover:bg-muted/50">
                    <td className="max-w-[240px] px-4 py-3">
                      <Link
                        href={`/tenants/${tn.id}`}
                        className="block truncate font-medium text-fg-2 hover:underline"
                      >
                        {tn.name}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-fg-3">
                        {tn.slug}
                      </code>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {tn.refs.map((r) => (
                          <Chip key={`${r.subscriberId}-${r.externalRef}`} tone="muted">
                            {r.subscriberName}: {r.externalRef}
                          </Chip>
                        ))}
                        {tn.refs.length === 0 && (
                          <span className="text-xs text-muted-foreground">
                            {t(locale, "sin referencias", "no references")}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-display font-semibold text-fg-2">
                      {tn.counts.connections}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                      {dateTime(tn.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/tenants/${tn.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-melon-active hover:underline"
                      >
                        {t(locale, "Ver", "View")} <ChevronRight className="size-3.5" />
                      </Link>
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      {t(locale, "No hay tenants.", "No tenants.")}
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
