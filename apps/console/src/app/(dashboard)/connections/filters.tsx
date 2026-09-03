"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { CHANNELS, CONNECTION_STATUSES } from "@/lib/types";
import { CHANNEL_LABEL, statusLabel } from "@/components/channels/channel-badges";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";

/** Filtros de /connections. Escriben la query string (server component refetch). */
export function ConnectionFilters({
  channel,
  status,
  q,
  tenantId,
}: {
  channel: string;
  status: string;
  q: string;
  tenantId: string;
}) {
  const router = useRouter();
  const locale = useLocale();
  const [pending, start] = useTransition();
  const [search, setSearch] = useState(q);

  function push(next: Partial<{ channel: string; status: string; q: string; tenantId: string }>) {
    const params = new URLSearchParams();
    const merged = { channel, status, q: search, tenantId, ...next };
    for (const [k, v] of Object.entries(merged)) if (v) params.set(k, v);
    const query = params.toString();
    start(() => router.push(query ? `/connections?${query}` : "/connections"));
  }

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <div className="relative flex-1 sm:max-w-[280px]">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && push({})}
          placeholder={t(locale, "Nombre, externalId, tenant…", "Name, externalId, tenant…")}
          className="h-9 pl-9"
        />
      </div>
      <NativeSelect
        value={channel}
        onChange={(e) => push({ channel: e.target.value })}
        className="h-9 sm:w-[160px]"
        aria-label={t(locale, "Canal", "Channel")}
      >
        <option value="">{t(locale, "Todos los canales", "All channels")}</option>
        {CHANNELS.map((c) => (
          <option key={c} value={c}>
            {CHANNEL_LABEL[c]}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect
        value={status}
        onChange={(e) => push({ status: e.target.value })}
        className="h-9 sm:w-[170px]"
        aria-label={t(locale, "Estado", "Status")}
      >
        <option value="">{t(locale, "Todos los estados", "All statuses")}</option>
        {CONNECTION_STATUSES.map((s) => (
          <option key={s} value={s}>
            {statusLabel(s, locale)}
          </option>
        ))}
      </NativeSelect>
      <Button variant="outline" size="lg" disabled={pending} onClick={() => push({})}>
        {t(locale, "Filtrar", "Filter")}
      </Button>
    </div>
  );
}
