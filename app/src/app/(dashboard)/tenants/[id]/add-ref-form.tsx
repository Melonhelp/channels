"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { addTenantRefAction } from "../actions";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import type { Subscriber } from "@/lib/api";

/** Alta de una referencia externa (id del tenant en Tickets/Agents). */
export function AddRefForm({
  tenantId,
  subscribers,
}: {
  tenantId: string;
  subscribers: Subscriber[];
}) {
  const locale = useLocale();
  const router = useRouter();
  const [subscriberId, setSubscriberId] = useState(subscribers[0]?.id ?? "");
  const [externalRef, setExternalRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

  async function submit() {
    if (!subscriberId || !externalRef.trim()) {
      toast.error(t(locale, "Completá los dos campos", "Fill in both fields"));
      return;
    }
    setBusy(true);
    const res = await addTenantRefAction(tenantId, {
      subscriberId,
      externalRef: externalRef.trim(),
    });
    setBusy(false);
    if (res.ok) {
      toast.success(t(locale, "Referencia agregada", "Reference added"));
      setExternalRef("");
      startTransition(() => router.refresh());
    } else {
      toast.error(res.error ?? t(locale, "No se pudo agregar", "Couldn't add it"));
    }
  }

  return (
    <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
      <div className="space-y-1.5">
        <Label>{t(locale, "Suscriptor", "Subscriber")}</Label>
        <NativeSelect value={subscriberId} onChange={(e) => setSubscriberId(e.target.value)}>
          {subscribers.length === 0 && (
            <option value="">{t(locale, "Sin suscriptores", "No subscribers")}</option>
          )}
          {subscribers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} · {s.kind}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label>{t(locale, "ID externo", "External ref")}</Label>
        <Input
          value={externalRef}
          onChange={(e) => setExternalRef(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
          placeholder={t(locale, "workspaceId / tenantId…", "workspaceId / tenantId…")}
        />
      </div>
      <Button onClick={submit} disabled={busy} size="lg">
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
        {t(locale, "Agregar", "Add")}
      </Button>
    </div>
  );
}
