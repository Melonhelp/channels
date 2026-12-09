import { CircleCheck, TriangleAlert } from "lucide-react";
import { Topbar } from "@/components/layout/topbar";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { CopyButton } from "@/components/ui/copy-button";
import { ApiDownCard } from "@/components/channels/api-down";
import { SecurityUpdatesForm } from "@/components/telemetry/security-updates-form";
import { ChannelIcon, CHANNEL_LABEL } from "@/components/channels/channel-badges";
import { api } from "@/lib/api";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";

export const dynamic = "force-dynamic";

/** Variables de entorno de channels/api, agrupadas por provider. */
const ENV_DOCS: { key: string; es: string; en: string }[] = [
  {
    key: "KAPSO_API_KEY / KAPSO_WEBHOOK_SECRET",
    es: "Credenciales de Kapso (WhatsApp Cloud API gestionada). Sin ellas el provider queda deshabilitado y no se pueden crear conexiones de WhatsApp.",
    en: "Kapso credentials (managed WhatsApp Cloud API). Without them the provider is disabled and no WhatsApp connections can be created.",
  },
  {
    key: "EVOLUTION_URL / EVOLUTION_API_KEY",
    es: "Instancia de Evolution (WhatsApp por Baileys). Alternativa self-hosted a Kapso.",
    en: "Evolution instance (WhatsApp via Baileys). Self-hosted alternative to Kapso.",
  },
  {
    key: "INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET / INSTAGRAM_VERIFY_TOKEN",
    es: "App de Meta para Instagram Direct. El verify token es el que se pega en el panel de Meta al dar de alta el webhook.",
    en: "Meta app for Instagram Direct. The verify token is the one pasted into Meta's panel when registering the webhook.",
  },
  {
    key: "SLACK_CLIENT_ID / SLACK_CLIENT_SECRET / SLACK_SIGNING_SECRET",
    es: "App de Slack. El signing secret valida las requests entrantes de Slack.",
    en: "Slack app. The signing secret validates Slack's incoming requests.",
  },
  {
    key: "RESEND_API_KEY / RESEND_WEBHOOK_SECRET",
    es: "Resend para el canal de email entrante ({tenant}@EMAIL_INBOUND_DOMAIN) con firma Svix.",
    en: "Resend for the inbound email channel ({tenant}@EMAIL_INBOUND_DOMAIN) with Svix signatures.",
  },
  {
    key: "PUBLIC_URL",
    es: "URL pública de channels/api: con ella se arman las webhook URLs que se pegan en cada provider.",
    en: "Public URL of channels/api: the webhook URLs pasted into each provider are built from it.",
  },
  {
    key: "AUTH_MODE",
    es: "Login de esta consola: dev (sin login, nunca en producción), password (ADMIN_EMAIL y ADMIN_PASSWORD) o sso (tu proveedor de identidad).",
    en: "Login for this console: dev (no login, never in production), password (ADMIN_EMAIL and ADMIN_PASSWORD) or sso (your identity provider).",
  },
  {
    key: "SESSION_SECRET",
    es: "Firma las sesiones en modo password. La api y la consola usan el mismo valor.",
    en: "Signs sessions in password mode. The api and the console share the same value.",
  },
  {
    key: "CHANNELS_TELEMETRY",
    es: "Telemetría anónima (un reporte diario con versión y conteos). 0 la apaga; DO_NOT_TRACK=1 también.",
    en: "Anonymous telemetry (one daily report with version and counts). 0 turns it off; so does DO_NOT_TRACK=1.",
  },
  {
    key: "PLATFORM_ADMIN_EMAILS",
    es: "Emails con acceso a esta consola (GET /admin/access), además de ADMIN_EMAIL. Separados por coma.",
    en: "Emails allowed into this console (GET /admin/access), besides ADMIN_EMAIL. Comma-separated.",
  },
];

export default async function SettingsPage() {
  const [providers, access, telemetry, locale] = await Promise.all([
    api.providers(),
    api.access(),
    api.telemetry(),
    getLocale(),
  ]);

  return (
    <>
      <Topbar
        title={t(locale, "Ajustes", "Settings")}
        subtitle={t(
          locale,
          "Providers, webhooks y variables de entorno del servicio",
          "Providers, webhooks and service environment variables",
        )}
      />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        {!providers && <ApiDownCard locale={locale} />}

        <Card className="p-0">
          <div className="px-5 py-4">
            <h5 className="font-display text-base font-semibold text-fg-2">
              {t(locale, "Providers", "Providers")}
            </h5>
            <p className="text-xs text-muted-foreground">
              {t(
                locale,
                "Pegá la webhook URL de cada provider en su propio panel (Meta, Slack, Kapso, Resend).",
                "Paste each provider's webhook URL into its own panel (Meta, Slack, Kapso, Resend).",
              )}
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-sm">
              <thead>
                <tr className="border-y border-border text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5 font-medium">Provider</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Canal", "Channel")}</th>
                  <th className="px-4 py-2.5 font-medium">{t(locale, "Estado", "Status")}</th>
                  <th className="px-4 py-2.5 font-medium">Webhook URL</th>
                  <th className="px-4 py-2.5 font-medium">
                    {t(locale, "Variables faltantes", "Missing env")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(providers ?? []).map((p) => (
                  <tr key={p.key} className="transition-colors hover:bg-muted/50">
                    <td className="px-4 py-3 font-medium text-fg-2">{p.key}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <ChannelIcon channel={p.channel} />
                        <span className="text-fg-3">
                          {CHANNEL_LABEL[p.channel] ?? p.channel}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {p.enabled ? (
                        <Chip tone="success">
                          <CircleCheck className="size-3" /> {t(locale, "Activo", "Enabled")}
                        </Chip>
                      ) : (
                        <Chip tone="danger">
                          <TriangleAlert className="size-3" />{" "}
                          {t(locale, "Sin configurar", "Not configured")}
                        </Chip>
                      )}
                    </td>
                    <td className="max-w-[320px] px-4 py-3">
                      {p.webhookUrl ? (
                        <div className="flex items-center gap-2">
                          <code className="min-w-0 flex-1 truncate rounded bg-muted px-1.5 py-0.5 text-[11px] text-fg-3">
                            {p.webhookUrl}
                          </code>
                          <CopyButton value={p.webhookUrl} />
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="max-w-[240px] px-4 py-3">
                      {p.missingEnv.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {p.missingEnv.map((e) => (
                            <Chip key={e} tone="danger">
                              {e}
                            </Chip>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
                {(providers ?? []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-sm text-muted-foreground">
                      {t(locale, "Sin providers registrados.", "No providers registered.")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="p-5">
          <h5 className="mb-1 font-display text-base font-semibold text-fg-2">
            {t(locale, "Variables de entorno", "Environment variables")}
          </h5>
          <p className="mb-3 text-xs text-muted-foreground">
            {t(
              locale,
              "Se configuran en channels/api (.env o el compose de producción); esta consola solo las lee.",
              "Configured in channels/api (.env or the production compose); this console only reads them.",
            )}
          </p>
          <dl className="flex flex-col divide-y divide-border">
            {ENV_DOCS.map((e) => (
              <div key={e.key} className="py-2.5 first:pt-0 last:pb-0">
                <dt>
                  <code className="rounded bg-muted px-1.5 py-0.5 text-[11.5px] font-semibold text-fg-2">
                    {e.key}
                  </code>
                </dt>
                <dd className="mt-1 text-[12.5px] text-muted-foreground">
                  {t(locale, e.es, e.en)}
                </dd>
              </div>
            ))}
          </dl>
        </Card>

        {telemetry && (
          <Card className="p-5">
            <div className="mb-1 flex items-center gap-2">
              <h5 className="font-display text-base font-semibold text-fg-2">
                {t(locale, "Telemetría anónima", "Anonymous telemetry")}
              </h5>
              {telemetry.enabled ? (
                <Chip tone="success">{t(locale, "Encendida", "On")}</Chip>
              ) : (
                <Chip>{t(locale, "Apagada", "Off")}</Chip>
              )}
            </div>
            <p className="mb-3 text-[12.5px] text-muted-foreground">
              {telemetry.enabled
                ? t(
                    locale,
                    "Una vez al día esta instalación envía el reporte de abajo, tal cual, a ",
                    "Once a day this install sends the report below, as is, to ",
                  )
                : t(
                    locale,
                    "No se envía nada. Si la enciendes, este es el reporte diario que se mandaría a ",
                    "Nothing is sent. If you turn it on, this is the daily report that would go to ",
                  )}
              <code className="rounded bg-muted px-1 py-0.5 text-[11.5px]">{telemetry.endpoint}</code>
              {t(
                locale,
                ". Sin contenido de mensajes, contactos, nombres ni credenciales. Se apaga con CHANNELS_TELEMETRY=0.",
                ". No message content, contacts, names or credentials. Turn it off with CHANNELS_TELEMETRY=0.",
              )}
            </p>
            {telemetry.report ? (
              <pre className="max-h-80 overflow-auto rounded-lg bg-muted p-3 text-[11.5px] leading-relaxed text-fg-3">
                {JSON.stringify(telemetry.report, null, 2)}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t(
                  locale,
                  "Todavía no hay proyectos, así que no hay reporte.",
                  "There are no projects yet, so there is no report.",
                )}
              </p>
            )}
          </Card>
        )}

        <SecurityUpdatesForm locale={locale} />

        <Card className="p-5">
          <h5 className="mb-1 font-display text-base font-semibold text-fg-2">
            {t(locale, "Esta consola", "This console")}
          </h5>
          <dl className="grid grid-cols-[180px_1fr] gap-x-3 gap-y-1.5 text-[12.5px]">
            <dt className="text-muted-foreground">{t(locale, "Operador", "Operator")}</dt>
            <dd className="text-fg-2">
              {access?.email ?? t(locale, "modo dev (sin sesión)", "dev mode (no session)")}
            </dd>
            <dt className="text-muted-foreground">AUTH_MODE</dt>
            <dd className="text-fg-2">{process.env.AUTH_MODE ?? "dev"}</dd>
            <dt className="text-muted-foreground">API_INTERNAL_URL</dt>
            <dd className="truncate text-fg-2">
              {process.env.API_INTERNAL_URL ?? "http://localhost:4200"}
            </dd>
          </dl>
        </Card>
      </main>
    </>
  );
}
