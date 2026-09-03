"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  RotateCw,
  Webhook,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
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
import {
  createSubscriberAction,
  rotateKeyAction,
  rotateSecretAction,
  testWebhookAction,
  updateSubscriberAction,
} from "./actions";
import { UsageStat } from "@/components/projects/project-badges";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import { dateTime } from "@/lib/format";
import type { Subscriber, SubscriberKind } from "@/lib/types";

const KINDS: SubscriberKind[] = ["TICKETS", "AGENTS", "CUSTOM"];

/** Secreto mostrado una sola vez (apiKey o webhookSecret). */
type Secret = { title: string; values: { label: string; value: string }[] };

export function SubscribersManager({ subscribers }: { subscribers: Subscriber[] }) {
  const locale = useLocale();
  const router = useRouter();
  const [, startTransition] = useTransition();

  // Alta
  const [createOpen, setCreateOpen] = useState(false);
  const [kind, setKind] = useState<SubscriberKind>("TICKETS");
  const [name, setName] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [creating, setCreating] = useState(false);

  // Edición inline
  const [editing, setEditing] = useState<Subscriber | null>(null);
  const [editName, setEditName] = useState("");
  const [editWebhook, setEditWebhook] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  const [secret, setSecret] = useState<Secret | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = () => startTransition(() => router.refresh());

  async function create() {
    if (!name.trim()) {
      toast.error(t(locale, "Poné un nombre", "Give it a name"));
      return;
    }
    setCreating(true);
    const res = await createSubscriberAction({
      kind,
      name: name.trim(),
      webhookUrl: webhookUrl.trim() || undefined,
    });
    setCreating(false);
    if (!res.ok) {
      toast.error(res.error ?? t(locale, "No se pudo crear", "Couldn't create it"));
      return;
    }
    setCreateOpen(false);
    setName("");
    setWebhookUrl("");
    setSecret({
      title: t(locale, "Credenciales del suscriptor", "Subscriber credentials"),
      values: [
        { label: "API key", value: res.apiKey ?? "" },
        { label: "Webhook secret", value: res.webhookSecret ?? "" },
      ],
    });
    refresh();
  }

  async function saveEdit() {
    if (!editing) return;
    setSavingEdit(true);
    const res = await updateSubscriberAction(editing.id, {
      name: editName.trim(),
      webhookUrl: editWebhook.trim(),
    });
    setSavingEdit(false);
    if (res.ok) {
      toast.success(t(locale, "Suscriptor actualizado", "Subscriber updated"));
      setEditing(null);
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo guardar", "Couldn't save"));
    }
  }

  async function toggleActive(s: Subscriber, active: boolean) {
    setBusyId(s.id);
    const res = await updateSubscriberAction(s.id, { active });
    setBusyId(null);
    if (res.ok) {
      toast.success(
        active
          ? t(locale, "Suscriptor activado", "Subscriber activated")
          : t(locale, "Suscriptor desactivado", "Subscriber deactivated"),
      );
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo cambiar", "Couldn't change it"));
    }
  }

  async function rotateKey(s: Subscriber) {
    setBusyId(s.id);
    const res = await rotateKeyAction(s.id);
    setBusyId(null);
    if (res.ok && res.apiKey) {
      setSecret({
        title: t(locale, `Nueva API key · ${s.name}`, `New API key · ${s.name}`),
        values: [{ label: "API key", value: res.apiKey }],
      });
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo rotar", "Couldn't rotate"));
    }
  }

  async function rotateSecret(s: Subscriber) {
    setBusyId(s.id);
    const res = await rotateSecretAction(s.id);
    setBusyId(null);
    if (res.ok && res.webhookSecret) {
      setSecret({
        title: t(locale, `Nuevo webhook secret · ${s.name}`, `New webhook secret · ${s.name}`),
        values: [{ label: "Webhook secret", value: res.webhookSecret }],
      });
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo rotar", "Couldn't rotate"));
    }
  }

  async function testWebhook(s: Subscriber) {
    setBusyId(s.id);
    const res = await testWebhookAction(s.id);
    setBusyId(null);
    if (res.ok) {
      toast.success(
        t(locale, `Webhook OK (${res.status ?? 200})`, `Webhook OK (${res.status ?? 200})`),
      );
    } else {
      toast.error(
        res.error ??
          t(
            locale,
            `El webhook respondió ${res.status ?? "error"}`,
            `Webhook responded ${res.status ?? "error"}`,
          ),
      );
    }
  }

  return (
    <>
      <div className="flex justify-end">
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogTrigger
            render={
              <Button>
                <Plus className="size-4" /> {t(locale, "Nuevo suscriptor", "New subscriber")}
              </Button>
            }
          />
          <DialogContent className="sm:max-w-[460px]">
            <DialogHeader>
              <DialogTitle>{t(locale, "Nuevo suscriptor", "New subscriber")}</DialogTitle>
              <DialogDescription>
                {t(
                  locale,
                  "Un producto que consume los eventos de los canales (Tickets, Agents o uno propio).",
                  "A product that consumes channel events (Tickets, Agents or a custom one).",
                )}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>{t(locale, "Tipo", "Kind")}</Label>
                <NativeSelect
                  value={kind}
                  onChange={(e) => setKind(e.target.value as SubscriberKind)}
                >
                  {KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-1.5">
                <Label>{t(locale, "Nombre", "Name")}</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Melonhelp Tickets"
                  autoFocus
                />
              </div>
              <div className="space-y-1.5">
                <Label>Webhook URL</Label>
                <Input
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://app.example.com/webhooks/channels"
                />
              </div>
              <Button onClick={create} disabled={creating} className="w-full">
                {creating && <Loader2 className="size-4 animate-spin" />}
                {t(locale, "Crear suscriptor", "Create subscriber")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      <Card className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1200px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2.5 font-medium">{t(locale, "Suscriptor", "Subscriber")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Uso del mes", "Usage")}</th>
                <th className="px-4 py-2.5 font-medium">API key</th>
                <th className="px-4 py-2.5 font-medium">Webhook</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Rutas", "Routes")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Entregas", "Deliveries")}</th>
                <th className="px-4 py-2.5 font-medium">{t(locale, "Activo", "Active")}</th>
                <th className="px-4 py-2.5 font-medium text-right">
                  {t(locale, "Acciones", "Actions")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {subscribers.map((s) => (
                <tr key={s.id} className="transition-colors hover:bg-muted/50">
                  <td className="max-w-[220px] px-4 py-3">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium text-fg-2">{s.name}</span>
                      <Chip tone="muted">{s.kind}</Chip>
                    </div>
                    {/* Fecha local: puede diferir entre server y browser (TZ) → no romper la hidratación. */}
                    <span className="text-xs text-muted-foreground" suppressHydrationWarning>
                      {dateTime(s.createdAt)}
                    </span>
                  </td>
                  <td className="w-[190px] px-4 py-3">
                    <UsageStat
                      label={t(locale, "Mensajes", "Messages")}
                      value={s.usage?.messages ?? 0}
                      locale={locale}
                    />
                  </td>
                  <td className="px-4 py-3">
                    <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-fg-3">
                      {s.keyPrefix}…
                    </code>
                  </td>
                  <td className="max-w-[240px] px-4 py-3">
                    <span className="block truncate text-xs text-fg-3" title={s.webhookUrl ?? ""}>
                      {s.webhookUrl ?? "—"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-fg-2">{s.counts.routes}</td>
                  <td className="px-4 py-3">
                    <div className="flex gap-1">
                      <Chip tone={s.counts.deliveriesPending ? "warning" : "muted"}>
                        {s.counts.deliveriesPending} pend.
                      </Chip>
                      <Chip tone={s.counts.deliveriesDead ? "danger" : "muted"}>
                        {s.counts.deliveriesDead} dead
                      </Chip>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <Switch
                      checked={s.active}
                      disabled={busyId === s.id}
                      onCheckedChange={(checked: boolean) => toggleActive(s, checked)}
                    />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap justify-end gap-1.5">
                      <Link
                        href={`/projects/${s.id}`}
                        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-melon-active hover:underline"
                      >
                        {t(locale, "Abrir proyecto", "Open project")}
                        <ArrowRight className="size-3.5" />
                      </Link>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busyId === s.id}
                        onClick={() => {
                          setEditing(s);
                          setEditName(s.name);
                          setEditWebhook(s.webhookUrl ?? "");
                        }}
                      >
                        <Pencil className="size-3.5" /> {t(locale, "Editar", "Edit")}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busyId === s.id}
                        onClick={() => rotateKey(s)}
                      >
                        <KeyRound className="size-3.5" /> {t(locale, "Rotar key", "Rotate key")}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busyId === s.id}
                        onClick={() => rotateSecret(s)}
                      >
                        <RotateCw className="size-3.5" />{" "}
                        {t(locale, "Rotar secret", "Rotate secret")}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busyId === s.id || !s.webhookUrl}
                        onClick={() => testWebhook(s)}
                      >
                        {busyId === s.id ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Zap className="size-3.5" />
                        )}
                        {t(locale, "Probar", "Test")}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
              {subscribers.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-sm text-muted-foreground">
                    {t(locale, "No hay suscriptores todavía.", "No subscribers yet.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Editar */}
      <Dialog open={editing !== null} onOpenChange={(o: boolean) => !o && setEditing(null)}>
        <DialogContent className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>{t(locale, "Editar suscriptor", "Edit subscriber")}</DialogTitle>
            <DialogDescription>
              {t(
                locale,
                "El nombre es solo para la consola; la webhook URL es el destino por defecto de sus entregas.",
                "The name is console-only; the webhook URL is the default destination for its deliveries.",
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>{t(locale, "Nombre", "Name")}</Label>
              <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Webhook URL</Label>
              <Input value={editWebhook} onChange={(e) => setEditWebhook(e.target.value)} />
            </div>
            <Button onClick={saveEdit} disabled={savingEdit} className="w-full">
              {savingEdit && <Loader2 className="size-4 animate-spin" />}
              {t(locale, "Guardar", "Save")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Secreto (una sola vez) */}
      <Dialog open={secret !== null} onOpenChange={(o: boolean) => !o && setSecret(null)}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{secret?.title}</DialogTitle>
            <DialogDescription>
              {t(
                locale,
                "Guardalo ahora: no se vuelve a mostrar. Si lo perdés, rotá la credencial.",
                "Save it now: it won't be shown again. If you lose it, rotate the credential.",
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {(secret?.values ?? []).map((v) => (
              <div key={v.label} className="space-y-1.5">
                <Label className="flex items-center gap-1.5">
                  <Webhook className="size-3.5" /> {v.label}
                </Label>
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 text-[12px] text-fg-2">
                    {v.value}
                  </code>
                  <CopyButton value={v.value} label={t(locale, "Copiar", "Copy")} />
                </div>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
