"use client";

import { useState } from "react";
import { Link2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { CopyButton } from "@/components/ui/copy-button";
import { CHANNEL_LABEL } from "@/components/channels/channel-badges";
import { createSetupLinkAction } from "./actions";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import { dateTime } from "@/lib/format";
import type { ChannelKey, Subscriber, Tenant } from "@/lib/types";

/** Canales con flujo de conexión asistido (email se provisiona por DNS). */
const SETUP_CHANNELS: Exclude<ChannelKey, "email">[] = ["whatsapp", "instagram", "slack"];

export function SetupLinkDialog({
  tenants,
  subscribers,
}: {
  tenants: Tenant[];
  subscribers: Subscriber[];
}) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [tenantId, setTenantId] = useState(tenants[0]?.id ?? "");
  const [channel, setChannel] = useState<Exclude<ChannelKey, "email">>("whatsapp");
  const [subscriberId, setSubscriberId] = useState(subscribers[0]?.id ?? "");
  const [returnUrl, setReturnUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ url: string; expiresAt: string } | null>(null);

  async function submit() {
    if (!tenantId || !subscriberId) {
      toast.error(t(locale, "Elegí tenant y suscriptor", "Pick a tenant and a subscriber"));
      return;
    }
    setBusy(true);
    const res = await createSetupLinkAction({
      tenantId,
      channel,
      subscriberId,
      returnUrl: returnUrl || undefined,
    });
    setBusy(false);
    if (!res.ok || !res.url) {
      toast.error(res.error ?? t(locale, "No se pudo generar el link", "Couldn't create the link"));
      return;
    }
    setResult({ url: res.url, expiresAt: res.expiresAt ?? "" });
  }

  function close(next: boolean) {
    setOpen(next);
    if (!next) setResult(null);
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger
        render={
          <Button>
            <Link2 className="size-4" />
            {t(locale, "Generar link de conexión", "Create setup link")}
          </Button>
        }
      />
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>{t(locale, "Link de conexión", "Setup link")}</DialogTitle>
          <DialogDescription>
            {t(
              locale,
              "Generá un link de un solo uso para que el cliente conecte su canal. La ruta al suscriptor queda creada automáticamente.",
              "Create a one-time link so the customer can connect their channel. The route to the subscriber is created automatically.",
            )}
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>{t(locale, "URL", "URL")}</Label>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 text-[12px] text-fg-3">
                  {result.url}
                </code>
                <CopyButton value={result.url} label={t(locale, "Copiar", "Copy")} />
              </div>
            </div>
            {result.expiresAt && (
              <p className="text-xs text-muted-foreground">
                {t(locale, "Expira", "Expires")}: {dateTime(result.expiresAt)}
              </p>
            )}
            <Button variant="outline" onClick={() => setResult(null)}>
              {t(locale, "Generar otro", "Create another")}
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Tenant</Label>
              <NativeSelect value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
                {tenants.length === 0 && (
                  <option value="">{t(locale, "Sin tenants", "No tenants")}</option>
                )}
                {tenants.map((tn) => (
                  <option key={tn.id} value={tn.id}>
                    {tn.name} ({tn.slug})
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label>{t(locale, "Canal", "Channel")}</Label>
              <NativeSelect
                value={channel}
                onChange={(e) => setChannel(e.target.value as Exclude<ChannelKey, "email">)}
              >
                {SETUP_CHANNELS.map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_LABEL[c]}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label>{t(locale, "Suscriptor", "Subscriber")}</Label>
              <NativeSelect
                value={subscriberId}
                onChange={(e) => setSubscriberId(e.target.value)}
              >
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
              <Label>{t(locale, "URL de retorno (opcional)", "Return URL (optional)")}</Label>
              <Input
                value={returnUrl}
                onChange={(e) => setReturnUrl(e.target.value)}
                placeholder="https://app.example.com/channels"
              />
            </div>
            <Button onClick={submit} disabled={busy} className="w-full">
              {busy && <Loader2 className="size-4 animate-spin" />}
              {t(locale, "Generar link", "Create link")}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
