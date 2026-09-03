"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, MessageCircle, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import type { ProjectDetail } from "@/lib/types";
import { updateProjectAction } from "../actions";

const DEFAULT_PRIMARY = "#e8552f";
const DEFAULT_BG = "#ffffff";
const DEFAULT_TEXT = "#1c1b22";

function colorOf(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-fA-F]{3,8}$/.test(value) ? value : fallback;
}

export function ProjectSettings({
  projectId,
  project,
  canDeactivate,
}: {
  projectId: string;
  project: ProjectDetail | null;
  canDeactivate: boolean;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [, startTransition] = useTransition();

  const [name, setName] = useState(project?.name ?? "");
  const [slug, setSlug] = useState(project?.slug ?? "");
  const [webhookUrl, setWebhookUrl] = useState(project?.webhookUrl ?? "");
  const [language, setLanguage] = useState(project?.language ?? "es");
  const [primary, setPrimary] = useState(colorOf(project?.theme?.primaryColor, DEFAULT_PRIMARY));
  const [background, setBackground] = useState(
    colorOf(project?.theme?.backgroundColor, DEFAULT_BG),
  );
  const [text, setText] = useState(colorOf(project?.theme?.textColor, DEFAULT_TEXT));
  const [saving, setSaving] = useState<string | null>(null);
  const [confirmName, setConfirmName] = useState("");

  const refresh = () => startTransition(() => router.refresh());

  async function save(
    key: string,
    input: Parameters<typeof updateProjectAction>[1],
    okMsg: { es: string; en: string },
  ) {
    setSaving(key);
    const res = await updateProjectAction(projectId, input);
    setSaving(null);
    if (res.ok) {
      toast.success(t(locale, okMsg.es, okMsg.en));
      refresh();
    } else {
      toast.error(res.error ?? t(locale, "No se pudo guardar", "Couldn't save"));
    }
  }

  return (
    <>
      {/* Identidad */}
      <Card>
        <div className="px-(--card-spacing)">
          <h2 className="font-display text-base font-semibold text-fg-2">
            {t(locale, "Identidad", "Identity")}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t(
              locale,
              "El nombre se ve en la consola; el slug se usa en las URLs públicas del proyecto.",
              "The name shows in the console; the slug is used in the project's public URLs.",
            )}
          </p>
        </div>
        <div className="grid gap-3 px-(--card-spacing) sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>{t(locale, "Nombre", "Name")}</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Slug</Label>
            <Input
              value={slug}
              onChange={(e) =>
                setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))
              }
              placeholder="acme"
              className="font-mono text-xs"
            />
          </div>
        </div>
        <div className="px-(--card-spacing)">
          <Button
            disabled={saving !== null || !name.trim()}
            onClick={() =>
              save(
                "identity",
                {
                  name: name.trim(),
                  slug: slug.trim() || null,
                },
                { es: "Proyecto actualizado", en: "Project updated" },
              )
            }
          >
            {saving === "identity" && <Loader2 className="size-4 animate-spin" />}
            {t(locale, "Guardar", "Save")}
          </Button>
        </div>
      </Card>

      {/* Webhook */}
      <Card>
        <div className="px-(--card-spacing)">
          <h2 className="font-display text-base font-semibold text-fg-2">
            {t(locale, "Webhook", "Webhook")}
          </h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {t(
              locale,
              "Destino por defecto de los eventos del proyecto. Se firman con Standard Webhooks (webhook-id, webhook-timestamp, webhook-signature) y se reintentan hasta 3 días.",
              "Default destination for the project's events. Signed with Standard Webhooks (webhook-id, webhook-timestamp, webhook-signature) and retried for up to 3 days.",
            )}
          </p>
        </div>
        <div className="space-y-1.5 px-(--card-spacing)">
          <Label>URL</Label>
          <Input
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder="https://app.ejemplo.com/webhooks/channels"
          />
        </div>
        <div className="px-(--card-spacing)">
          <Button
            disabled={saving !== null}
            onClick={() =>
              save(
                "webhook",
                { webhookUrl: webhookUrl.trim() || null },
                { es: "Webhook actualizado", en: "Webhook updated" },
              )
            }
          >
            {saving === "webhook" && <Loader2 className="size-4 animate-spin" />}
            {t(locale, "Guardar", "Save")}
          </Button>
        </div>
      </Card>

      {/* Marca de las páginas hospedadas */}
      <Card>
        <div className="px-(--card-spacing)">
          <h2 className="font-display text-base font-semibold text-fg-2">
            {t(locale, "Marca de las páginas hospedadas", "Hosted pages branding")}
          </h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {t(
              locale,
              "Colores e idioma por defecto de los links de conexión que ve tu cliente. Cada link puede pisarlos.",
              "Default colors and language of the setup links your customer sees. Each link can override them.",
            )}
          </p>
        </div>

        <div className="grid gap-4 px-(--card-spacing) lg:grid-cols-2">
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>{t(locale, "Idioma", "Language")}</Label>
              <NativeSelect value={language} onChange={(e) => setLanguage(e.target.value)}>
                <option value="es">Español</option>
                <option value="en">English</option>
                <option value="pt">Português</option>
              </NativeSelect>
            </div>
            {(
              [
                {
                  key: "primary",
                  label: { es: "Color principal", en: "Primary color" },
                  value: primary,
                  set: setPrimary,
                },
                {
                  key: "background",
                  label: { es: "Fondo", en: "Background" },
                  value: background,
                  set: setBackground,
                },
                {
                  key: "text",
                  label: { es: "Texto", en: "Text" },
                  value: text,
                  set: setText,
                },
              ] as const
            ).map((f) => (
              <div key={f.key} className="space-y-1.5">
                <Label>{t(locale, f.label.es, f.label.en)}</Label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={f.value}
                    onChange={(e) => f.set(e.target.value)}
                    aria-label={t(locale, f.label.es, f.label.en)}
                    className="size-8 shrink-0 cursor-pointer rounded-lg border border-input bg-card p-0.5"
                  />
                  <Input
                    value={f.value}
                    onChange={(e) => f.set(e.target.value)}
                    className="font-mono text-xs"
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Vista previa (mock, no iframe: no dependemos del gateway) */}
          <div className="space-y-1.5">
            <Label>{t(locale, "Vista previa", "Preview")}</Label>
            <div
              className="rounded-xl border border-border p-5"
              style={{ backgroundColor: background, color: text }}
            >
              <div className="flex items-center gap-2">
                <span
                  className="grid size-8 place-items-center rounded-lg"
                  style={{ backgroundColor: primary, color: background }}
                >
                  <MessageCircle className="size-4" />
                </span>
                <span className="font-semibold" style={{ color: text }}>
                  {name || t(locale, "Tu marca", "Your brand")}
                </span>
              </div>
              <p className="mt-3 text-sm font-semibold" style={{ color: text }}>
                {language === "en"
                  ? "Connect your WhatsApp number"
                  : language === "pt"
                    ? "Conecte seu número de WhatsApp"
                    : "Conectá tu número de WhatsApp"}
              </p>
              <p className="mt-1 text-xs" style={{ color: text, opacity: 0.7 }}>
                {language === "en"
                  ? "Two steps and you're done. We never see your password."
                  : language === "pt"
                    ? "Dois passos e pronto. Nunca vemos sua senha."
                    : "Dos pasos y listo. Nunca vemos tu contraseña."}
              </p>
              <div
                className="mt-4 rounded-lg px-3 py-2 text-center text-sm font-semibold"
                style={{ backgroundColor: primary, color: background }}
              >
                {language === "en" ? "Connect" : language === "pt" ? "Conectar" : "Conectar"}
              </div>
            </div>
          </div>
        </div>

        <div className="px-(--card-spacing)">
          <Button
            disabled={saving !== null}
            onClick={() =>
              save(
                "theme",
                {
                  language,
                  theme: {
                    primaryColor: primary,
                    backgroundColor: background,
                    textColor: text,
                  },
                },
                { es: "Marca actualizada", en: "Branding updated" },
              )
            }
          >
            {saving === "theme" && <Loader2 className="size-4 animate-spin" />}
            {t(locale, "Guardar", "Save")}
          </Button>
        </div>
      </Card>

      {/* Zona de peligro */}
      {canDeactivate && (
        <Card className="border border-destructive/30">
          <div className="flex items-start gap-2 px-(--card-spacing)">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
            <div>
              <h2 className="font-display text-base font-semibold text-fg-2">
                {t(locale, "Zona de peligro", "Danger zone")}
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                {project?.active === false
                  ? t(
                      locale,
                      "El proyecto está desactivado: no recibe eventos ni acepta su API key. Se puede reactivar.",
                      "The project is deactivated: it receives no events and its API key is rejected. It can be reactivated.",
                    )
                  : t(
                      locale,
                      "Desactivar corta las entregas y rechaza la API key del proyecto. Las conexiones y el historial se conservan.",
                      "Deactivating stops deliveries and rejects the project's API key. Connections and history are kept.",
                    )}
              </p>
            </div>
          </div>

          {project?.active === false ? (
            <div className="px-(--card-spacing)">
              <Button
                variant="outline"
                disabled={saving !== null}
                onClick={() =>
                  save("active", { active: true }, {
                    es: "Proyecto reactivado",
                    en: "Project reactivated",
                  })
                }
              >
                {saving === "active" && <Loader2 className="size-4 animate-spin" />}
                {t(locale, "Reactivar proyecto", "Reactivate project")}
              </Button>
            </div>
          ) : (
            <div className="space-y-2 px-(--card-spacing)">
              <Label>
                {t(
                  locale,
                  `Escribí "${project?.name ?? ""}" para confirmar`,
                  `Type "${project?.name ?? ""}" to confirm`,
                )}
              </Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={confirmName}
                  onChange={(e) => setConfirmName(e.target.value)}
                  className="sm:max-w-[280px]"
                />
                <Button
                  variant="destructive"
                  disabled={saving !== null || confirmName !== (project?.name ?? "")}
                  onClick={() =>
                    save("active", { active: false }, {
                      es: "Proyecto desactivado",
                      en: "Project deactivated",
                    })
                  }
                >
                  {saving === "active" && <Loader2 className="size-4 animate-spin" />}
                  {t(locale, "Desactivar proyecto", "Deactivate project")}
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
