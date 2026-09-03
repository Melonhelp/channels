"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Ban, Link2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { CHANNEL_LABEL, ChannelIcon } from "@/components/channels/channel-badges";
import { SetupStatusChip } from "@/components/projects/project-badges";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import { dateTime } from "@/lib/format";
import type { ChannelKey, SetupLink } from "@/lib/types";
import { createProjectSetupLinkAction, revokeSetupLinkAction } from "../actions";

/** Canales con onboarding hospedado (email se provisiona por DNS). */
const SETUP_CHANNELS: Exclude<ChannelKey, "email">[] = ["whatsapp", "instagram", "slack"];

export function SetupLinksManager({
  projectId,
  links,
  connections,
  defaultLanguage,
  defaultPrimaryColor,
  canCreate,
}: {
  projectId: string;
  links: SetupLink[];
  connections: { id: string; label: string; channel: ChannelKey }[];
  defaultLanguage: string | null;
  defaultPrimaryColor: string | null;
  canCreate: boolean;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [, startTransition] = useTransition();

  const [open, setOpen] = useState(false);
  const [channel, setChannel] = useState<Exclude<ChannelKey, "email">>("whatsapp");
  const [customerRef, setCustomerRef] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [returnUrl, setReturnUrl] = useState("");
  const [language, setLanguage] = useState(defaultLanguage ?? "es");
  const [primaryColor, setPrimaryColor] = useState(defaultPrimaryColor ?? "#e8552f");
  const [reconnect, setReconnect] = useState("");
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [created, setCreated] = useState<SetupLink | null>(null);

  const refresh = () => startTransition(() => router.refresh());

  async function create() {
    if (!customerRef.trim() || !customerName.trim()) {
      toast.error(
        t(
          locale,
          "Completá el id y el nombre del cliente",
          "Fill in the customer id and name",
        ),
      );
      return;
    }
    setBusy(true);
    const res = await createProjectSetupLinkAction(projectId, {
      channel,
      customer: { ref: customerRef.trim(), name: customerName.trim() },
      ...(returnUrl.trim() ? { returnUrl: returnUrl.trim() } : {}),
      ...(language ? { language } : {}),
      ...(primaryColor ? { theme: { primaryColor } } : {}),
      ...(reconnect ? { reconnectConnectionId: reconnect } : {}),
    });
    setBusy(false);
    if (!res.ok) {
      toast.error(res.error ?? t(locale, "No se pudo generar el link", "Couldn't create the link"));
      return;
    }
    setCreated(res.setupLink ?? null);
    refresh();
  }

  async function revoke(link: SetupLink) {
    setRevoking(link.id);
    const res = await revokeSetupLinkAction(projectId, link.id);
    setRevoking(null);
    if (res.ok) {
      toast.success(t(locale, "Link revocado", "Link revoked"));
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo revocar", "Couldn't revoke"));
    }
  }

  function close(next: boolean) {
    setOpen(next);
    if (!next) setCreated(null);
  }

  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          {t(
            locale,
            "Links hospedados para que tu cliente conecte su canal. Vigencia 30 días; solo uno activo por cliente y canal.",
            "Hosted links so your customer can connect their channel. Valid for 30 days; only one active per customer and channel.",
          )}
        </p>
        {canCreate && (
          <Dialog open={open} onOpenChange={close}>
            <DialogTrigger
              render={
                <Button className="shrink-0">
                  <Link2 className="size-4" />
                  {t(locale, "Nuevo link", "New link")}
                </Button>
              }
            />
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[520px]">
              <DialogHeader>
                <DialogTitle>{t(locale, "Link de conexión", "Setup link")}</DialogTitle>
                <DialogDescription>
                  {t(
                    locale,
                    "La página hospedada usa tu marca (color e idioma) y vuelve a tu returnUrl con el resultado.",
                    "The hosted page uses your branding (color and language) and returns to your returnUrl with the result.",
                  )}
                </DialogDescription>
              </DialogHeader>

              {created ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label>URL</Label>
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 text-[12px] text-fg-3">
                        {created.url}
                      </code>
                      <CopyButton value={created.url} label={t(locale, "Copiar", "Copy")} />
                    </div>
                  </div>
                  {created.expiresAt && (
                    <p className="text-xs text-muted-foreground">
                      {t(locale, "Expira", "Expires")}: {dateTime(created.expiresAt)}
                    </p>
                  )}
                  <Button variant="outline" onClick={() => setCreated(null)}>
                    {t(locale, "Generar otro", "Create another")}
                  </Button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label>{t(locale, "Canal", "Channel")}</Label>
                    <NativeSelect
                      value={channel}
                      onChange={(e) =>
                        setChannel(e.target.value as Exclude<ChannelKey, "email">)
                      }
                    >
                      {SETUP_CHANNELS.map((c) => (
                        <option key={c} value={c}>
                          {CHANNEL_LABEL[c]}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label>external_customer_id</Label>
                      <Input
                        value={customerRef}
                        onChange={(e) => setCustomerRef(e.target.value)}
                        placeholder="acme-123"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label>{t(locale, "Nombre del cliente", "Customer name")}</Label>
                      <Input
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Acme SA"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label>{t(locale, "URL de retorno (opcional)", "Return URL (optional)")}</Label>
                    <Input
                      value={returnUrl}
                      onChange={(e) => setReturnUrl(e.target.value)}
                      placeholder="https://app.ejemplo.com/canales"
                    />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label>{t(locale, "Idioma", "Language")}</Label>
                      <NativeSelect
                        value={language}
                        onChange={(e) => setLanguage(e.target.value)}
                      >
                        <option value="es">Español</option>
                        <option value="en">English</option>
                        <option value="pt">Português</option>
                      </NativeSelect>
                    </div>
                    <div className="space-y-1.5">
                      <Label>{t(locale, "Color principal", "Primary color")}</Label>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={primaryColor}
                          onChange={(e) => setPrimaryColor(e.target.value)}
                          aria-label={t(locale, "Color principal", "Primary color")}
                          className="size-8 shrink-0 cursor-pointer rounded-lg border border-input bg-card p-0.5"
                        />
                        <Input
                          value={primaryColor}
                          onChange={(e) => setPrimaryColor(e.target.value)}
                          className="font-mono text-xs"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label>
                      {t(locale, "Reconectar una conexión", "Reconnect a connection")}
                    </Label>
                    <NativeSelect
                      value={reconnect}
                      onChange={(e) => setReconnect(e.target.value)}
                    >
                      <option value="">{t(locale, "No (conexión nueva)", "No (new connection)")}</option>
                      {connections
                        .filter((c) => c.channel === channel)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                    </NativeSelect>
                    <p className="text-[11px] leading-relaxed text-muted-foreground">
                      {t(
                        locale,
                        "Con reconnect el link solo sirve para esa cuenta: si el cliente entra con otra, falla.",
                        "With reconnect the link only works for that account: if the customer signs in with another one, it fails.",
                      )}
                    </p>
                  </div>
                  <Button onClick={create} disabled={busy} className="w-full">
                    {busy && <Loader2 className="size-4 animate-spin" />}
                    {t(locale, "Generar link", "Create link")}
                  </Button>
                </div>
              )}
            </DialogContent>
          </Dialog>
        )}
      </div>

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">{t(locale, "Canal", "Channel")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Cliente", "Customer")}</th>
                <th className="px-4 py-2.5 font-medium">URL</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Link", "Link")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Conexión", "Setup")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Expira", "Expires")}</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {links.map((l) => (
                <tr key={l.id} className="transition-colors hover:bg-muted/50">
                  <td className="px-4 py-3">
                    <ChannelIcon channel={l.channel} />
                  </td>
                  <td className="max-w-[200px] px-4 py-3">
                    <span className="block truncate text-fg-2">
                      {l.customer?.name ?? l.tenantName ?? "—"}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {l.customer?.ref ?? ""}
                    </span>
                  </td>
                  <td className="max-w-[260px] px-4 py-3">
                    <div className="flex items-center gap-1.5">
                      <code className="min-w-0 flex-1 truncate rounded bg-muted px-1.5 py-0.5 text-[11px] text-fg-3">
                        {l.url}
                      </code>
                      <CopyButton value={l.url} label={t(locale, "Copiar", "Copy")} />
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <SetupStatusChip value={l.status} locale={locale} />
                  </td>
                  <td className="px-4 py-3">
                    <SetupStatusChip value={l.setupStatus} locale={locale} />
                    {l.setupError && (
                      <span className="mt-0.5 block max-w-[180px] truncate text-[11px] text-destructive">
                        {l.setupError}
                      </span>
                    )}
                  </td>
                  <td
                    className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground"
                    suppressHydrationWarning
                  >
                    {dateTime(l.expiresAt)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canCreate && l.status === "active" && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={revoking === l.id}
                        onClick={() => revoke(l)}
                      >
                        {revoking === l.id ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Ban className="size-3.5" />
                        )}
                        {t(locale, "Revocar", "Revoke")}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
              {links.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-muted-foreground">
                    {t(locale, "No hay links de conexión todavía.", "No setup links yet.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
