import { Topbar } from "@/components/layout/topbar";
import { ApiDownCard } from "@/components/channels/api-down";
import { api } from "@/lib/api";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import { DeliveriesClient } from "./deliveries-client";

export const dynamic = "force-dynamic";

export default async function DeliveriesPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; subscriberId?: string; connectionId?: string }>;
}) {
  const sp = await searchParams;
  const filters = {
    status: sp.status ?? "",
    subscriberId: sp.subscriberId ?? "",
    connectionId: sp.connectionId ?? "",
  };

  const [result, subscribers, locale] = await Promise.all([
    api.deliveries({ ...filters, limit: 100 }),
    api.subscribers(),
    getLocale(),
  ]);

  return (
    <>
      <Topbar
        title={t(locale, "Entregas", "Deliveries")}
        subtitle={t(
          locale,
          "Webhooks despachados a los suscriptores",
          "Webhooks dispatched to subscribers",
        )}
      />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        {!result && <ApiDownCard locale={locale} />}
        <DeliveriesClient
          deliveries={result?.deliveries ?? []}
          subscribers={subscribers ?? []}
          {...filters}
        />
      </main>
    </>
  );
}
