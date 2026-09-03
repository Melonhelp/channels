"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";

/** Buscador de /tenants (escribe ?q= y deja que el server component refetchee). */
export function TenantSearch({ q }: { q: string }) {
  const router = useRouter();
  const locale = useLocale();
  const [value, setValue] = useState(q);
  const [pending, start] = useTransition();

  function submit() {
    const query = value.trim() ? `?q=${encodeURIComponent(value.trim())}` : "";
    start(() => router.push(`/tenants${query}`));
  }

  return (
    <div className="flex items-center gap-2">
      <div className="relative flex-1 sm:max-w-[320px]">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder={t(locale, "Nombre o slug del tenant…", "Tenant name or slug…")}
          className="h-9 pl-9"
        />
      </div>
      <Button variant="outline" size="lg" disabled={pending} onClick={submit}>
        {t(locale, "Buscar", "Search")}
      </Button>
    </div>
  );
}
