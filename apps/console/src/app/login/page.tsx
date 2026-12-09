import Image from "next/image";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { ACCOUNTS_URL, APP_PUBLIC_URL, AUTH_MODE, safeReturnPath } from "@/lib/auth-config";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";
import { LoginForm } from "./login-form";

/**
 * Public login page (/login, excluded from the gate in middleware.ts).
 * AUTH_MODE=password shows an email and password form; sso shows a button
 * into your identity provider; dev has nothing to log into.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ return_to?: string }>;
}) {
  if (AUTH_MODE === "dev") redirect("/");
  const session = await getSession();
  if (session) redirect("/");

  const locale = await getLocale();
  const { return_to } = await searchParams;

  // sso: only a return_to inside this app is accepted (avoids an open redirect).
  const base = (APP_PUBLIC_URL || "http://localhost:3200").replace(/\/$/, "");
  const dest = return_to && return_to.startsWith(base) ? return_to : `${base}/`;
  const signInHref = `${ACCOUNTS_URL.replace(/\/$/, "")}/login?return_to=${encodeURIComponent(dest)}`;

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f7f8f4] px-6">
      <div className="flex w-full max-w-[400px] flex-col items-center text-center">
        <div className="relative flex h-[120px] w-[120px] items-center justify-center overflow-hidden rounded-full bg-rind shadow-[0_20px_44px_rgba(0,44,43,0.28)]">
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-[length:140px] opacity-[0.14]"
            style={{ backgroundImage: "url('/brand/Trama.svg')" }}
          />
          <Image
            src="/brand/melonbot.png"
            alt="Melonbot"
            width={64}
            height={64}
            className="relative h-16 w-16 object-contain"
            priority
          />
        </div>

        <h1 className="mt-7 font-display text-[26px] font-bold tracking-[-0.02em] text-ink">
          Melonhelp <span className="text-melon-active">Channels</span>
        </h1>
        <p className="mt-2 text-[15px] leading-[1.6] text-[#6e6e6e]">
          {AUTH_MODE === "password"
            ? t(
                locale,
                "Consola de operador de los canales de mensajería.",
                "Operator console for the messaging channels.",
              )
            : t(
                locale,
                "Consola de operador de los canales de mensajería. Inicia sesión con tu cuenta.",
                "Operator console for the messaging channels. Sign in with your account.",
              )}
        </p>

        {AUTH_MODE === "password" ? (
          <LoginForm returnTo={safeReturnPath(return_to)} />
        ) : (
          <a
            href={signInHref}
            className="mt-7 inline-flex h-11 w-full items-center justify-center rounded-[10px] bg-melon font-display text-[14px] font-semibold text-rind transition hover:-translate-y-px hover:bg-melon-hover"
          >
            {t(locale, "Iniciar sesión", "Sign in")}
          </a>
        )}

        <p className="mt-4 text-[12.5px] text-[#89879f]">
          {t(
            locale,
            "Solo para administradores",
            "Administrators only",
          )}
        </p>
      </div>
    </main>
  );
}
