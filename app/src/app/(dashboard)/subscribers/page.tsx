import { Topbar } from "@/components/layout/topbar";
import { ApiDownCard } from "@/components/channels/api-down";
import { api } from "@/lib/api";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import { SubscribersManager } from "./subscribers-client";

export const dynamic = "force-dynamic";

export default async function SubscribersPage() {
  const [subscribers, locale] = await Promise.all([api.subscribers(), getLocale()]);

  return (
    <>
      <Topbar
        title={t(locale, "Suscriptores", "Subscribers")}
        subtitle={t(
          locale,
          "Productos que consumen los eventos de los canales",
          "Products that consume channel events",
        )}
      />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        {!subscribers && <ApiDownCard locale={locale} />}
        <SubscribersManager subscribers={subscribers ?? []} />
      </main>
    </>
  );
}
