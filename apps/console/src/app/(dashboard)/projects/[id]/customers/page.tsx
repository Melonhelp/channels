import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-button";
import { ApiDownCard } from "@/components/channels/api-down";
import { api } from "@/lib/api";
import { getProjectPermissions } from "@/lib/access";
import { dateTime } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

/**
 * "Clientes" (customers) del proyecto: los tenants que este proyecto
 * referencia con su propio `external_customer_id`.
 */
export default async function ProjectCustomersPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [customers, perms, locale] = await Promise.all([
    api.projectCustomers(id),
    getProjectPermissions(id),
    getLocale(),
  ]);
  const rows = customers ?? [];

  return (
    <main className="flex-1 space-y-4 p-4 sm:p-6">
      {!customers && <ApiDownCard locale={locale} />}

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">{t(locale, "Cliente", "Customer")}</th>
                <th className="px-4 py-2.5 font-medium">external_customer_id</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Conexiones", "Connections")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Alta", "Created")}</th>
                {perms.isPlatformAdmin && <th className="px-4 py-2.5" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((c) => (
                <tr key={c.id} className="transition-colors hover:bg-muted/50">
                  <td className="max-w-[260px] px-4 py-3">
                    <span className="block truncate font-medium text-fg-2">{c.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{c.slug}</span>
                  </td>
                  <td className="px-4 py-3">
                    {c.externalRef ? (
                      <span className="flex items-center gap-1.5">
                        <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-fg-3">
                          {c.externalRef}
                        </code>
                        <CopyButton
                          value={c.externalRef}
                          label={t(locale, "Copiar", "Copy")}
                        />
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-fg-2">{c.counts?.connections ?? 0}</td>
                  <td
                    className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground"
                    suppressHydrationWarning
                  >
                    {dateTime(c.createdAt)}
                  </td>
                  {perms.isPlatformAdmin && (
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/tenants/${c.id}`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-melon-active hover:underline"
                      >
                        {t(locale, "Ver tenant", "View tenant")}{" "}
                        <ChevronRight className="size-3.5" />
                      </Link>
                    </td>
                  )}
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td
                    colSpan={perms.isPlatformAdmin ? 5 : 4}
                    className="px-4 py-8 text-center text-sm text-muted-foreground"
                  >
                    {t(
                      locale,
                      "Todavía no hay clientes. Se crean solos al generar un link de conexión con su external_customer_id.",
                      "No customers yet. They are created when you generate a setup link with their external_customer_id.",
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </main>
  );
}
