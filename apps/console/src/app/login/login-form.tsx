"use client";

import { useActionState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import { login, type LoginState } from "./actions";

const initial: LoginState = { error: null };

export function LoginForm({ returnTo }: { returnTo: string }) {
  const locale = useLocale();
  const [state, action, pending] = useActionState(login, initial);

  const message = {
    invalid: t(locale, "Email o contraseña incorrectos.", "Wrong email or password."),
    locked: t(
      locale,
      "Demasiados intentos. Espera unos minutos y vuelve a probar.",
      "Too many attempts. Wait a few minutes and try again.",
    ),
    not_configured: t(
      locale,
      "El login no está configurado: define ADMIN_EMAIL, ADMIN_PASSWORD y SESSION_SECRET en el gateway.",
      "Login is not configured: set ADMIN_EMAIL, ADMIN_PASSWORD and SESSION_SECRET on the gateway.",
    ),
    unreachable: t(locale, "No se pudo contactar al gateway.", "Could not reach the gateway."),
  };

  return (
    <form action={action} className="mt-7 flex w-full flex-col gap-4 text-left">
      <input type="hidden" name="return_to" value={returnTo} />
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="email">Email</Label>
        <Input
          key={state.email ?? ""}
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          defaultValue={state.email ?? ""}
          required
          className="h-10"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="password">{t(locale, "Contraseña", "Password")}</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          className="h-10"
        />
      </div>
      {state.error && (
        <p role="alert" className="text-[13px] text-destructive">
          {message[state.error]}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="mt-1 inline-flex h-11 w-full items-center justify-center rounded-[10px] bg-melon font-display text-[14px] font-semibold text-rind transition hover:-translate-y-px hover:bg-melon-hover disabled:opacity-60"
      >
        {pending ? t(locale, "Entrando…", "Signing in…") : t(locale, "Iniciar sesión", "Sign in")}
      </button>
    </form>
  );
}
