"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Chip } from "@/components/ui/chip";
import { saveRoutesAction } from "../actions";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import type { Connection, Subscriber } from "@/lib/types";

type RouteState = {
  subscriberId: string;
  active: boolean;
  debounceSeconds: string;
  webhookUrl: string;
};

/**
 * Editor de ruteo: lista TODOS los suscriptores; los que estén activos reciben
 * los eventos de esta conexión. Se guarda con un PUT idempotente del set completo.
 */
export function RoutesEditor({
  connection,
  subscribers,
}: {
  connection: Connection;
  subscribers: Subscriber[];
}) {
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

  const [rows, setRows] = useState<RouteState[]>(() =>
    subscribers.map((s) => {
      const existing = connection.routes?.find((r) => r.subscriberId === s.id);
      return {
        subscriberId: s.id,
        active: existing?.active ?? false,
        debounceSeconds:
          existing?.config?.debounceSeconds != null
            ? String(existing.config.debounceSeconds)
            : "",
        webhookUrl: existing?.config?.webhookUrl ?? "",
      };
    }),
  );

  function update(id: string, patch: Partial<RouteState>) {
    setRows((prev) => prev.map((r) => (r.subscriberId === id ? { ...r, ...patch } : r)));
  }

  async function save() {
    setBusy(true);
    const payload = rows.map((r) => ({
      subscriberId: r.subscriberId,
      active: r.active,
      ...(r.debounceSeconds !== "" && !Number.isNaN(Number(r.debounceSeconds))
        ? { debounceSeconds: Number(r.debounceSeconds) }
        : {}),
      ...(r.webhookUrl ? { webhookUrl: r.webhookUrl } : {}),
    }));
    const res = await saveRoutesAction(connection.id, payload);
    setBusy(false);
    if (res.ok) {
      toast.success(t(locale, "Rutas guardadas", "Routes saved"));
      startTransition(() => router.refresh());
    } else {
      toast.error(res.error ?? t(locale, "No se pudieron guardar", "Couldn't save"));
    }
  }

  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h5 className="font-display text-base font-semibold text-fg-2">
            {t(locale, "Ruteo", "Routing")}
          </h5>
          <p className="text-xs text-muted-foreground">
            {t(
              locale,
              "Qué productos reciben los mensajes de esta conexión.",
              "Which products receive this connection's messages.",
            )}
          </p>
        </div>
        <Button size="lg" onClick={save} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          {t(locale, "Guardar", "Save")}
        </Button>
      </div>

      <div className="flex flex-col divide-y divide-border">
        {subscribers.map((s) => {
          const row = rows.find((r) => r.subscriberId === s.id);
          if (!row) return null;
          return (
            <div key={s.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
              <div className="flex items-center gap-3">
                <Switch
                  checked={row.active}
                  onCheckedChange={(checked: boolean) => update(s.id, { active: checked })}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13px] font-semibold text-fg-2">{s.name}</span>
                    <Chip tone="muted">{s.kind}</Chip>
                    {!s.active && (
                      <Chip tone="warning">{t(locale, "inactivo", "inactive")}</Chip>
                    )}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {s.webhookUrl ?? t(locale, "sin webhook por defecto", "no default webhook")}
                  </div>
                </div>
              </div>
              {row.active && (
                <div className="grid gap-2 pl-11 sm:grid-cols-[140px_1fr]">
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground">
                      {t(locale, "Debounce (seg)", "Debounce (sec)")}
                    </label>
                    <Input
                      value={row.debounceSeconds}
                      onChange={(e) => update(s.id, { debounceSeconds: e.target.value })}
                      inputMode="numeric"
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground">
                      {t(locale, "Webhook override (opcional)", "Webhook override (optional)")}
                    </label>
                    <Input
                      value={row.webhookUrl}
                      onChange={(e) => update(s.id, { webhookUrl: e.target.value })}
                      placeholder={s.webhookUrl ?? "https://…"}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })}
        {subscribers.length === 0 && (
          <p className="py-2 text-sm text-muted-foreground">
            {t(
              locale,
              "No hay suscriptores registrados todavía.",
              "No subscribers registered yet.",
            )}
          </p>
        )}
      </div>
    </Card>
  );
}
