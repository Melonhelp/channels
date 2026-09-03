"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2, PlayCircle, RotateCw, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import {
  resumeProjectWebhookAction,
  rotateProjectKeyAction,
  rotateProjectSecretAction,
  testProjectWebhookAction,
} from "./actions";

/**
 * Acciones del proyecto: probar/reanudar el webhook y rotar credenciales. El
 * secreto se muestra UNA sola vez, igual que en la pantalla de suscriptores.
 */
export function ProjectOverviewActions({
  projectId,
  canAdmin,
  hasWebhook,
  paused,
  keyPrefix,
  projectName,
}: {
  projectId: string;
  canAdmin: boolean;
  hasWebhook: boolean;
  paused: boolean;
  keyPrefix: string | null;
  projectName: string;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ title: string; label: string; value: string } | null>(
    null,
  );

  const refresh = () => startTransition(() => router.refresh());

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div className="flex flex-wrap gap-2 px-(--card-spacing)">
        <Button
          variant="outline"
          size="sm"
          disabled={!hasWebhook || busy !== null}
          onClick={() =>
            run("test", async () => {
              const res = await testProjectWebhookAction(projectId);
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
            })
          }
        >
          {busy === "test" ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Zap className="size-3.5" />
          )}
          {t(locale, "Probar", "Test")}
        </Button>

        {paused && canAdmin && (
          <Button
            size="sm"
            disabled={busy !== null}
            onClick={() =>
              run("resume", async () => {
                const res = await resumeProjectWebhookAction(projectId);
                if (res.ok) {
                  toast.success(t(locale, "Entregas reanudadas", "Deliveries resumed"));
                  refresh();
                } else {
                  toast.error(
                    res.error ?? t(locale, "No se pudo reanudar", "Couldn't resume"),
                  );
                }
              })
            }
          >
            {busy === "resume" ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <PlayCircle className="size-3.5" />
            )}
            {t(locale, "Reanudar", "Resume")}
          </Button>
        )}

        {canAdmin && (
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() =>
                run("key", async () => {
                  const res = await rotateProjectKeyAction(projectId);
                  if (res.ok && res.apiKey) {
                    setSecret({
                      title: t(
                        locale,
                        `Nueva API key · ${projectName}`,
                        `New API key · ${projectName}`,
                      ),
                      label: "API key",
                      value: res.apiKey,
                    });
                    refresh();
                  } else {
                    toast.error(res.error ?? t(locale, "No se pudo rotar", "Couldn't rotate"));
                  }
                })
              }
            >
              {busy === "key" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <KeyRound className="size-3.5" />
              )}
              {t(locale, "Rotar API key", "Rotate API key")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() =>
                run("secret", async () => {
                  const res = await rotateProjectSecretAction(projectId);
                  if (res.ok && res.webhookSecret) {
                    setSecret({
                      title: t(
                        locale,
                        `Nuevo webhook secret · ${projectName}`,
                        `New webhook secret · ${projectName}`,
                      ),
                      label: "Webhook secret",
                      value: res.webhookSecret,
                    });
                    refresh();
                  } else {
                    toast.error(res.error ?? t(locale, "No se pudo rotar", "Couldn't rotate"));
                  }
                })
              }
            >
              {busy === "secret" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RotateCw className="size-3.5" />
              )}
              {t(locale, "Rotar secret", "Rotate secret")}
            </Button>
          </>
        )}
      </div>

      {keyPrefix && (
        <p className="px-(--card-spacing) text-xs text-muted-foreground">
          API key:{" "}
          <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-fg-3">
            {keyPrefix}…
          </code>
        </p>
      )}

      <Dialog open={secret !== null} onOpenChange={(o: boolean) => !o && setSecret(null)}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>{secret?.title}</DialogTitle>
            <DialogDescription>
              {t(
                locale,
                "Guardalo ahora: no se vuelve a mostrar. Si lo perdés, rotá la credencial otra vez.",
                "Save it now: it won't be shown again. If you lose it, rotate the credential again.",
              )}
            </DialogDescription>
          </DialogHeader>
          {secret && (
            <div className="space-y-1.5">
              <Label>{secret.label}</Label>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1.5 text-[12px] text-fg-2">
                  {secret.value}
                </code>
                <CopyButton value={secret.value} label={t(locale, "Copiar", "Copy")} />
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
