"use client";

import { useActionState } from "react";
import { ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  dismissSecurityUpdates,
  subscribeSecurityUpdates,
  type SecurityUpdatesState,
} from "@/app/security-updates-actions";
import { t, type Locale } from "@/lib/i18n";

/**
 * Registro voluntario para avisos de seguridad. `dismissible` agrega la X que
 * lo oculta del Resumen; en Ajustes se muestra siempre. `hidden` viene de la
 * cookie: el componente queda montado para que, al registrarse, el mensaje de
 * confirmación se vea aunque la página se refresque con la cookie ya puesta.
 */
export function SecurityUpdatesForm({
  locale,
  dismissible = false,
  hidden = false,
}: {
  locale: Locale;
  dismissible?: boolean;
  hidden?: boolean;
}) {
  const [state, action, pending] = useActionState<
    SecurityUpdatesState,
    FormData
  >(subscribeSecurityUpdates, { status: "idle" });

  if (hidden && state.status !== "done") return null;

  return (
    <Card className="p-5">
      <div className="flex gap-3">
        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-fg-3" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h5 className="font-display text-base font-semibold text-fg-2">
              {t(locale, "Avisos de seguridad", "Security updates")}
            </h5>
            {dismissible && state.status !== "done" && (
              <form action={dismissSecurityUpdates}>
                <Button
                  type="submit"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t(
                    locale,
                    "No mostrar de nuevo",
                    "Don't show again",
                  )}
                >
                  <X />
                </Button>
              </form>
            )}
          </div>
          <p className="mb-3 text-[12.5px] text-muted-foreground">
            {t(
              locale,
              "Déjanos un email y te escribimos solo cuando salga una versión que corrige un problema de seguridad. Nada de newsletters.",
              "Leave an email and we'll write only when a release fixes a security issue. No newsletters.",
            )}
          </p>
          {state.status === "done" ? (
            <p className="text-sm text-fg-2">
              {t(
                locale,
                `Listo. Los avisos llegarán a ${state.email}.`,
                `Done. Updates will go to ${state.email}.`,
              )}
            </p>
          ) : (
            <form
              action={action}
              className="flex max-w-md flex-col gap-2 sm:flex-row"
            >
              <Input
                key={state.email ?? ""}
                type="email"
                name="email"
                required
                autoComplete="email"
                defaultValue={state.email ?? ""}
                placeholder="ops@example.com"
                aria-label="Email"
                aria-invalid={state.status === "invalid" || undefined}
              />
              <Button type="submit" disabled={pending}>
                {pending
                  ? t(locale, "Enviando…", "Sending…")
                  : t(locale, "Avisarme", "Notify me")}
              </Button>
            </form>
          )}
          {state.status === "invalid" && (
            <p className="mt-2 text-xs text-destructive">
              {t(locale, "Revisa el email.", "Check the email address.")}
            </p>
          )}
          {state.status === "unreachable" && (
            <p className="mt-2 text-xs text-destructive">
              {t(
                locale,
                "No pudimos contactar al servidor de avisos. Si esta instalación no tiene salida a internet, sigue los releases en GitHub.",
                "We couldn't reach the updates server. If this install has no internet access, watch the releases on GitHub.",
              )}
            </p>
          )}
          <p className="mt-2 text-[11.5px] text-muted-foreground">
            {t(
              locale,
              "Si la telemetría está encendida, el email queda asociado al ID anónimo de esta instalación.",
              "If telemetry is on, the email is linked to this install's anonymous ID.",
            )}
          </p>
        </div>
      </div>
    </Card>
  );
}
