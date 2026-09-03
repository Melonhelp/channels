"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { History, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { DeliveryStatusChip } from "@/components/channels/channel-badges";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import { dateTime, timeAgo } from "@/lib/format";
import type { Delivery } from "@/lib/types";
import { replayProjectDeliveriesAction, retryProjectDeliveryAction } from "../actions";

/** ISO local (YYYY-MM-DDTHH:mm) de hace N horas, para el input datetime-local. */
function hoursAgoLocal(hours: number): string {
  const d = new Date(Date.now() - hours * 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}`;
}

export function ProjectEvents({
  projectId,
  deliveries,
  canReplay,
}: {
  projectId: string;
  deliveries: Delivery[];
  canReplay: boolean;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [replayOpen, setReplayOpen] = useState(false);
  const [since, setSince] = useState(hoursAgoLocal(24));
  const [replaying, setReplaying] = useState(false);

  const refresh = () => startTransition(() => router.refresh());

  async function retry(d: Delivery) {
    setBusy(d.id);
    const res = await retryProjectDeliveryAction(projectId, d.id);
    setBusy(null);
    if (res.ok) {
      toast.success(t(locale, "Entrega reencolada", "Delivery re-queued"));
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo reintentar", "Couldn't retry"));
    }
  }

  async function replay() {
    if (!since) return;
    setReplaying(true);
    const res = await replayProjectDeliveriesAction(projectId, {
      since: new Date(since).toISOString(),
    });
    setReplaying(false);
    if (res.ok) {
      toast.success(
        t(
          locale,
          `${res.count ?? 0} entregas reencoladas`,
          `${res.count ?? 0} deliveries re-queued`,
        ),
      );
      setReplayOpen(false);
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo reencolar", "Couldn't replay"));
    }
  }

  return (
    <>
      {canReplay && (
        <div className="flex justify-end px-4 pt-1">
          <Dialog open={replayOpen} onOpenChange={setReplayOpen}>
            <DialogTrigger
              render={
                <Button variant="outline" size="sm">
                  <History className="size-3.5" />
                  {t(locale, "Reenviar por ventana", "Replay by window")}
                </Button>
              }
            />
            <DialogContent className="sm:max-w-[440px]">
              <DialogHeader>
                <DialogTitle>{t(locale, "Reenviar eventos", "Replay events")}</DialogTitle>
                <DialogDescription>
                  {t(
                    locale,
                    "Reencola todas las entregas de este proyecto desde el momento elegido. Tu endpoint las va a recibir con el mismo webhook-id: procesalas una sola vez.",
                    "Re-queues every delivery for this project since the chosen moment. Your endpoint receives them with the same webhook-id: process each one once.",
                  )}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label>{t(locale, "Desde", "Since")}</Label>
                  <Input
                    type="datetime-local"
                    value={since}
                    onChange={(e) => setSince(e.target.value)}
                  />
                </div>
                <Button onClick={replay} disabled={replaying || !since} className="w-full">
                  {replaying && <Loader2 className="size-4 animate-spin" />}
                  {t(locale, "Reenviar", "Replay")}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[880px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
              <th className="px-4 py-2.5 font-medium">{t(locale, "Evento", "Event")}</th>
              <th className="px-4 py-2.5 font-medium">{t(locale, "Estado", "Status")}</th>
              <th className="px-4 py-2.5 font-medium">{t(locale, "Intentos", "Attempts")}</th>
              <th className="px-4 py-2.5 font-medium">HTTP</th>
              <th className="px-4 py-2.5 font-medium">{t(locale, "Creada", "Created")}</th>
              <th className="px-4 py-2.5 font-medium">{t(locale, "Error", "Error")}</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {deliveries.map((d) => (
              <tr key={d.id} className="transition-colors hover:bg-muted/50">
                <td className="max-w-[220px] px-4 py-3">
                  <span className="block truncate font-medium text-fg-2">{d.eventType}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">{d.id}</span>
                </td>
                <td className="px-4 py-3">
                  <DeliveryStatusChip status={d.status} locale={locale} />
                </td>
                <td className="px-4 py-3 tabular-nums text-fg-2">{d.attempts}</td>
                <td className="px-4 py-3 text-xs text-muted-foreground">
                  {d.responseStatus ?? "—"}
                </td>
                <td
                  className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground"
                  suppressHydrationWarning
                  title={dateTime(d.createdAt)}
                >
                  {timeAgo(d.createdAt, locale)}
                </td>
                <td className="max-w-[220px] px-4 py-3">
                  <span
                    className="block truncate text-xs text-destructive"
                    title={d.lastError ?? ""}
                  >
                    {d.lastError ?? ""}
                  </span>
                </td>
                <td className="px-4 py-3 text-right">
                  {d.status !== "DELIVERED" && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy === d.id}
                      onClick={() => retry(d)}
                    >
                      {busy === d.id ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="size-3.5" />
                      )}
                      {t(locale, "Reintentar", "Retry")}
                    </Button>
                  )}
                </td>
              </tr>
            ))}
            {deliveries.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-sm text-muted-foreground">
                  {t(
                    locale,
                    "No hay entregas con este filtro.",
                    "No deliveries match this filter.",
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
