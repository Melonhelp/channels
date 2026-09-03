import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Clock, TriangleAlert } from "lucide-react";
import { Topbar } from "@/components/layout/topbar";
import { Card } from "@/components/ui/card";
import { Chip } from "@/components/ui/chip";
import { CopyButton } from "@/components/ui/copy-button";
import { ChannelIcon, CHANNEL_LABEL, StatusChip } from "@/components/channels/channel-badges";
import { api } from "@/lib/api";
import { dateTime, prettyJson, timeAgo, timeOnly } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ConnectionActions } from "./connection-actions";
import { RoutesEditor } from "./routes-editor";
import { SendTestForm } from "./send-test";

export const dynamic = "force-dynamic";

function KeyValues({ obj }: { obj: Record<string, unknown> | null | undefined }) {
  const entries = Object.entries(obj ?? {});
  if (entries.length === 0) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <dl className="flex flex-col gap-1.5">
      {entries.map(([k, v]) => (
        <div key={k} className="flex items-start gap-2 text-[12.5px]">
          <dt className="w-[130px] shrink-0 truncate text-muted-foreground">{k}</dt>
          <dd className="min-w-0 flex-1 break-words font-mono text-[11.5px] text-fg-2">
            {typeof v === "object" && v !== null ? prettyJson(v) : String(v)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default async function ConnectionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [detail, subscribers, locale] = await Promise.all([
    api.connection(id),
    api.subscribers(),
    getLocale(),
  ]);

  if (!detail) {
    // La api no respondió o la conexión no existe: 404 es la lectura correcta
    // para el operador (no hay nada que mostrar de esta conexión).
    notFound();
  }

  const { connection, contacts, messages, health } = detail;

  return (
    <>
      <Topbar
        title={connection.displayName || connection.externalId}
        subtitle={`${CHANNEL_LABEL[connection.channel] ?? connection.channel} · ${connection.provider}`}
      />
      <main className="flex-1 space-y-4 p-4 sm:p-6">
        <Link
          href="/connections"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-fg-2"
        >
          <ArrowLeft className="size-3.5" /> {t(locale, "Conexiones", "Connections")}
        </Link>

        {/* Header */}
        <Card className="p-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex min-w-0 items-center gap-3">
              <ChannelIcon channel={connection.channel} className="size-11 rounded-xl" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate font-display text-lg font-semibold text-fg-2">
                    {connection.displayName || connection.externalId}
                  </h2>
                  <StatusChip status={connection.status} locale={locale} />
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {connection.externalId} ·{" "}
                  <Link
                    href={`/tenants/${connection.tenantId}`}
                    className="hover:underline"
                  >
                    {connection.tenant?.name ?? connection.tenantName ?? connection.tenantId}
                  </Link>
                </p>
              </div>
            </div>
            <ConnectionActions connection={connection} />
          </div>

          {connection.lastError && (
            <div className="mt-4 flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-[12.5px] text-destructive">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{connection.lastError}</span>
            </div>
          )}
        </Card>

        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-4">
            {/* Info */}
            <Card className="p-5">
              <h5 className="mb-3 font-display text-base font-semibold text-fg-2">
                {t(locale, "Información", "Details")}
              </h5>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <h6 className="mb-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
                    meta
                  </h6>
                  <KeyValues obj={connection.meta} />
                </div>
                <div>
                  <h6 className="mb-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
                    settings
                  </h6>
                  <KeyValues obj={connection.settings} />
                </div>
              </div>
              <div className="mt-4 grid gap-2 border-t border-border pt-3 text-[12.5px] sm:grid-cols-2">
                <div className="flex gap-2">
                  <span className="text-muted-foreground">
                    {t(locale, "Token expira", "Token expires")}
                  </span>
                  <span className="text-fg-2">{dateTime(connection.tokenExpiresAt)}</span>
                </div>
                <div className="flex gap-2">
                  <span className="text-muted-foreground">
                    {t(locale, "Último entrante", "Last inbound")}
                  </span>
                  <span className="text-fg-2">{timeAgo(connection.lastInboundAt, locale)}</span>
                </div>
                <div className="flex gap-2">
                  <span className="text-muted-foreground">{t(locale, "Creada", "Created")}</span>
                  <span className="text-fg-2">{dateTime(connection.createdAt)}</span>
                </div>
                <div className="flex gap-2">
                  <span className="text-muted-foreground">
                    {t(locale, "Actualizada", "Updated")}
                  </span>
                  <span className="text-fg-2">{dateTime(connection.updatedAt)}</span>
                </div>
                <div className="flex items-center gap-2 sm:col-span-2">
                  <span className="text-muted-foreground">ID</span>
                  <code className="truncate font-mono text-[11px] text-fg-3">{connection.id}</code>
                  <CopyButton value={connection.id} />
                </div>
              </div>
              {health && Object.keys(health).length > 0 && (
                <div className="mt-4 border-t border-border pt-3">
                  <h6 className="mb-1.5 text-[11px] uppercase tracking-wide text-muted-foreground">
                    health
                  </h6>
                  <pre className="max-h-[220px] overflow-auto rounded-lg bg-muted p-3 text-[11px] leading-relaxed text-fg-3">
                    {prettyJson(health)}
                  </pre>
                </div>
              )}
            </Card>

            {/* Rutas */}
            <RoutesEditor connection={connection} subscribers={subscribers ?? []} />

            {/* Mensajes */}
            <Card className="p-5">
              <h5 className="mb-3 font-display text-base font-semibold text-fg-2">
                {t(locale, "Mensajes recientes", "Recent messages")}
              </h5>
              <div className="flex max-h-[520px] flex-col gap-2.5 overflow-y-auto">
                {messages.map((m) => {
                  const outgoing = m.direction !== "inbound";
                  return (
                    <div
                      key={m.id}
                      className={cn("flex", outgoing ? "justify-end" : "justify-start")}
                    >
                      <div
                        className={cn(
                          "max-w-[80%] rounded-xl px-3 py-2 text-[13px]",
                          outgoing
                            ? "bg-melon-soft text-fg-1"
                            : "bg-muted text-fg-2",
                        )}
                      >
                        <div className="mb-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-muted-foreground">
                          <span className="font-mono">{m.peerId}</span>
                          {m.direction === "echo" && (
                            <Chip tone="info" className="px-1 py-0 text-[10px]">
                              echo
                            </Chip>
                          )}
                          {m.kind && <span>{m.kind}</span>}
                          {m.status && <span>· {m.status}</span>}
                          <span>· {timeOnly(m.createdAt)}</span>
                        </div>
                        <p className="whitespace-pre-wrap break-words">
                          {m.text ?? <em className="text-muted-foreground">[media]</em>}
                        </p>
                        {m.error && (
                          <p className="mt-1 text-[11px] text-destructive">{m.error}</p>
                        )}
                      </div>
                    </div>
                  );
                })}
                {messages.length === 0 && (
                  <p className="py-2 text-sm text-muted-foreground">
                    {t(locale, "Sin mensajes todavía.", "No messages yet.")}
                  </p>
                )}
              </div>
            </Card>
          </div>

          {/* Columna derecha */}
          <div className="space-y-4">
            <Card className="p-5">
              <h5 className="mb-3 font-display text-base font-semibold text-fg-2">
                {t(locale, "Enviar mensaje de prueba", "Send test message")}
              </h5>
              <SendTestForm
                connectionId={connection.id}
                defaultTo={contacts[0]?.peerId ?? ""}
              />
            </Card>

            <Card className="p-5">
              <h5 className="mb-3 font-display text-base font-semibold text-fg-2">
                {t(locale, "Contactos", "Contacts")}
              </h5>
              <div className="flex max-h-[420px] flex-col divide-y divide-border overflow-y-auto">
                {contacts.map((c) => (
                  <div key={c.id} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg-2">
                        {c.name || c.handle || c.peerId}
                      </span>
                      {c.window?.open ? (
                        <Chip tone="success">
                          <Clock className="size-3" /> {t(locale, "ventana abierta", "window open")}
                        </Chip>
                      ) : (
                        <Chip tone="muted">{t(locale, "cerrada", "closed")}</Chip>
                      )}
                    </div>
                    <div className="truncate font-mono text-[11px] text-muted-foreground">
                      {c.peerId}
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {t(locale, "entrante", "inbound")} {timeAgo(c.lastInboundAt, locale)} ·{" "}
                      {t(locale, "saliente", "outbound")} {timeAgo(c.lastOutboundAt, locale)}
                      {c.window?.expiresAt
                        ? ` · ${t(locale, "expira", "expires")} ${dateTime(c.window.expiresAt)}`
                        : ""}
                    </div>
                  </div>
                ))}
                {contacts.length === 0 && (
                  <p className="py-2 text-sm text-muted-foreground">
                    {t(locale, "Sin contactos todavía.", "No contacts yet.")}
                  </p>
                )}
              </div>
            </Card>
          </div>
        </div>
      </main>
    </>
  );
}
