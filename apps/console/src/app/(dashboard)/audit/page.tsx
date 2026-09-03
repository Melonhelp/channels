import { Topbar } from "@/components/layout/topbar";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { ApiDownCard } from "@/components/channels/api-down";
import { api } from "@/lib/api";
import { dateTime, prettyJson } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export default async function AuditPage() {
  const [entries, locale] = await Promise.all([api.audit(200), getLocale()]);
  const rows = entries ?? [];

  return (
    <>
      <Topbar
        title={t(locale, "Auditoría", "Audit log")}
        subtitle={t(
          locale,
          "Acciones de operador sobre conexiones, rutas y suscriptores",
          "Operator actions on connections, routes and subscribers",
        )}
      />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        {!entries && <ApiDownCard locale={locale} />}

        <Card className="p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Fecha", "Date")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Actor", "Actor")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Acción", "Action")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Objetivo", "Target")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Detalle", "Detail")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((e) => (
                  <tr key={e.id} className="align-top transition-colors hover:bg-muted/50">
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                      {dateTime(e.createdAt)}
                    </td>
                    <td className="max-w-[200px] truncate px-4 py-3 text-fg-3">{e.actor}</td>
                    <td className="px-4 py-3">
                      <Chip tone="muted">{e.action}</Chip>
                    </td>
                    <td className="max-w-[220px] px-4 py-3">
                      <span className="block truncate font-mono text-[11px] text-fg-3">
                        {e.target ?? "—"}
                      </span>
                    </td>
                    <td className="max-w-[380px] px-4 py-3">
                      {e.detail ? (
                        <pre className="max-h-[120px] overflow-auto rounded-md bg-muted p-2 text-[11px] leading-relaxed text-fg-3">
                          {prettyJson(e.detail)}
                        </pre>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      {t(locale, "Sin actividad registrada.", "No activity recorded.")}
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
