"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { History, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { DeliveryStatusChip } from "@/components/channels/channel-badges";
import { getDeliveryAction, replayDeliveriesAction, retryDeliveryAction } from "./actions";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import { dateTime, prettyJson, timeAgo } from "@/lib/format";
import { DELIVERY_STATUSES, type Delivery, type Subscriber } from "@/lib/types";

export function DeliveriesClient({
  deliveries,
  subscribers,
  status,
  subscriberId,
  connectionId,
}: {
  deliveries: Delivery[];
  subscribers: Subscriber[];
  status: string;
  subscriberId: string;
  connectionId: string;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [pending, start] = useTransition();

  const [selected, setSelected] = useState<Delivery | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [replayOpen, setReplayOpen] = useState(false);
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [replaySubscriber, setReplaySubscriber] = useState("");
  const [replayConnection, setReplayConnection] = useState(connectionId);
  const [replaying, setReplaying] = useState(false);

  function push(next: Partial<{ status: string; subscriberId: string; connectionId: string }>) {
    const merged = { status, subscriberId, connectionId, ...next };
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) params.set(k, v);
    const query = params.toString();
    start(() => router.push(query ? `/deliveries?${query}` : "/deliveries"));
  }

  async function open(d: Delivery) {
    setSelected(d);
    setLoadingDetail(true);
    const res = await getDeliveryAction(d.id);
    setLoadingDetail(false);
    if (res.ok && res.delivery) setSelected(res.delivery);
  }

  async function retry(d: Delivery) {
    setBusyId(d.id);
    const res = await retryDeliveryAction(d.id);
    setBusyId(null);
    if (res.ok) {
      toast.success(t(locale, "Entrega reencolada", "Delivery requeued"));
      start(() => router.refresh());
    } else {
      toast.error(res.error ?? t(locale, "No se pudo reintentar", "Couldn't retry"));
    }
  }

  async function replay() {
    if (!since) {
      toast.error(t(locale, "Indicá desde cuándo", "Set a start date"));
      return;
    }
    setReplaying(true);
    const res = await replayDeliveriesAction({
      since: new Date(since).toISOString(),
      until: until ? new Date(until).toISOString() : undefined,
      subscriberId: replaySubscriber || undefined,
      connectionId: replayConnection || undefined,
    });
    setReplaying(false);
    if (res.ok) {
      toast.success(
        t(
          locale,
          `${res.count ?? 0} entregas reencoladas`,
          `${res.count ?? 0} deliveries requeued`,
        ),
      );
      setReplayOpen(false);
      start(() => router.refresh());
    } else {
      toast.error(res.error ?? t(locale, "No se pudo reencolar", "Couldn't replay"));
    }
  }

  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row">
          <NativeSelect
            value={status}
            onChange={(e) => push({ status: e.target.value })}
            className="h-9 sm:w-[170px]"
            aria-label={t(locale, "Estado", "Status")}
          >
            <option value="">{t(locale, "Todos los estados", "All statuses")}</option>
            {DELIVERY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect
            value={subscriberId}
            onChange={(e) => push({ subscriberId: e.target.value })}
            className="h-9 sm:w-[220px]"
            aria-label={t(locale, "Suscriptor", "Subscriber")}
          >
            <option value="">{t(locale, "Todos los suscriptores", "All subscribers")}</option>
            {subscribers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </NativeSelect>
        </div>

        <Dialog open={replayOpen} onOpenChange={setReplayOpen}>
          <DialogTrigger
            render={
              <Button variant="outline" size="lg">
                <History className="size-4" /> Replay
              </Button>
            }
          />
          <DialogContent className="sm:max-w-[460px]">
            <DialogHeader>
              <DialogTitle>{t(locale, "Reencolar entregas", "Replay deliveries")}</DialogTitle>
              <DialogDescription>
                {t(
                  locale,
                  "Vuelve a despachar los eventos de una ventana temporal. Útil tras una caída del suscriptor.",
                  "Re-dispatches events from a time window. Useful after a subscriber outage.",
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
              <div className="space-y-1.5">
                <Label>{t(locale, "Hasta (opcional)", "Until (optional)")}</Label>
                <Input
                  type="datetime-local"
                  value={until}
                  onChange={(e) => setUntil(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t(locale, "Suscriptor (opcional)", "Subscriber (optional)")}</Label>
                <NativeSelect
                  value={replaySubscriber}
                  onChange={(e) => setReplaySubscriber(e.target.value)}
                >
                  <option value="">{t(locale, "Todos", "All")}</option>
                  {subscribers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-1.5">
                <Label>{t(locale, "Conexión (opcional)", "Connection (optional)")}</Label>
                <Input
                  value={replayConnection}
                  onChange={(e) => setReplayConnection(e.target.value)}
                  placeholder="connectionId"
                />
              </div>
              <Button onClick={replay} disabled={replaying} className="w-full">
                {replaying && <Loader2 className="size-4 animate-spin" />}
                {t(locale, "Reencolar", "Replay")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[940px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">{t(locale, "Evento", "Event")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Suscriptor", "Subscriber")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Estado", "Status")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Intentos", "Attempts")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Respuesta", "Response")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Creada", "Created")}</th>
                <th className="px-4 py-2.5 font-medium text-right">
                  {t(locale, "Acciones", "Actions")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {deliveries.map((d) => (
                <tr
                  key={d.id}
                  className="cursor-pointer transition-colors hover:bg-muted/50"
                  onClick={() => open(d)}
                >
                  <td className="max-w-[220px] px-4 py-3">
                    <span className="block truncate font-medium text-fg-2">{d.eventType}</span>
                    {d.connectionId && (
                      <span className="block truncate font-mono text-[11px] text-muted-foreground">
                        {d.connectionId}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-fg-3">{d.subscriberName}</td>
                  <td className="px-4 py-3">
                    <DeliveryStatusChip status={d.status} locale={locale} />
                  </td>
                  <td className="px-4 py-3 text-fg-2">{d.attempts}</td>
                  <td className="max-w-[220px] px-4 py-3">
                    <span className="text-xs text-fg-3">{d.responseStatus ?? "—"}</span>
                    {d.lastError && (
                      <span className="block truncate text-[11px] text-destructive" title={d.lastError}>
                        {d.lastError}
                      </span>
                    )}
                  </td>
                  {/* Tiempo relativo: cambia entre el render del server y el del browser. */}
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground" suppressHydrationWarning>
                    {timeAgo(d.createdAt, locale)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busyId === d.id || pending}
                      onClick={(e) => {
                        e.stopPropagation();
                        retry(d);
                      }}
                    >
                      {busyId === d.id ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="size-3.5" />
                      )}
                      {t(locale, "Reintentar", "Retry")}
                    </Button>
                  </td>
                </tr>
              ))}
              {deliveries.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-muted-foreground">
                    {t(locale, "No hay entregas con estos filtros.", "No deliveries match these filters.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Sheet open={selected !== null} onOpenChange={(o: boolean) => !o && setSelected(null)}>
        <SheetContent side="right" className="w-full sm:max-w-[560px]">
          <SheetHeader>
            <SheetTitle>{selected?.eventType ?? ""}</SheetTitle>
            <SheetDescription>
              {selected ? `${selected.subscriberName} · ${dateTime(selected.createdAt)}` : ""}
            </SheetDescription>
          </SheetHeader>
          {selected && (
            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
              <div className="flex flex-wrap items-center gap-2">
                <DeliveryStatusChip status={selected.status} locale={locale} />
                <span className="text-xs text-muted-foreground">
                  {selected.attempts} {t(locale, "intentos", "attempts")}
                  {selected.responseStatus ? ` · HTTP ${selected.responseStatus}` : ""}
                </span>
              </div>
              <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1 text-[12.5px]">
                <dt className="text-muted-foreground">ID</dt>
                <dd className="truncate font-mono text-[11px] text-fg-2">{selected.id}</dd>
                <dt className="text-muted-foreground">{t(locale, "Conexión", "Connection")}</dt>
                <dd className="truncate font-mono text-[11px] text-fg-2">
                  {selected.connectionId ? (
                    <Link href={`/connections/${selected.connectionId}`} className="hover:underline">
                      {selected.connectionId}
                    </Link>
                  ) : (
                    "—"
                  )}
                </dd>
                <dt className="text-muted-foreground">{t(locale, "Próximo intento", "Next retry")}</dt>
                <dd className="text-fg-2">{dateTime(selected.nextRetryAt)}</dd>
                <dt className="text-muted-foreground">{t(locale, "Entregada", "Delivered")}</dt>
                <dd className="text-fg-2">{dateTime(selected.deliveredAt)}</dd>
              </dl>
              {selected.lastError && (
                <p className="rounded-lg bg-destructive/10 p-2.5 text-[12px] text-destructive">
                  {selected.lastError}
                </p>
              )}
              <div>
                <h6 className="mb-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
                  payload
                </h6>
                {loadingDetail ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" /> {t(locale, "Cargando…", "Loading…")}
                  </div>
                ) : (
                  <pre className="max-h-[340px] overflow-auto rounded-lg bg-muted p-3 text-[11px] leading-relaxed text-fg-3">
                    {prettyJson(selected.payload)}
                  </pre>
                )}
              </div>
              <Button
                onClick={() => retry(selected)}
                disabled={busyId === selected.id}
                className="w-full"
              >
                {busyId === selected.id ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
                {t(locale, "Reintentar entrega", "Retry delivery")}
              </Button>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
