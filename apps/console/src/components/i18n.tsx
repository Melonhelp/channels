"use client";

import { createContext, useContext, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { setLocaleAction } from "@/lib/i18n-actions";
import type { Locale } from "@/lib/i18n";

const LocaleContext = createContext<Locale>("en");

/** Provee el idioma (resuelto en el server) a todos los client components. */
export function LocaleProvider({
  locale,
  children,
}: {
  locale: Locale;
  children: React.ReactNode;
}) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

/** Idioma actual en un client component. */
export function useLocale(): Locale {
  return useContext(LocaleContext);
}

/**
 * Selector de idioma (botones Español / English). Escribe la cookie y refresca
 * para que los server components se re-rendericen en el idioma elegido.
 */
export function LanguageSwitcher() {
  const locale = useLocale();
  const router = useRouter();
  const [pending, start] = useTransition();
  const set = (l: Locale) =>
    start(async () => {
      await setLocaleAction(l);
      router.refresh();
    });
  return (
    <div
      className="inline-flex rounded-full border border-border-2 bg-card p-0.5"
      role="group"
      aria-label={locale === "es" ? "Idioma" : "Language"}
    >
      {(["es", "en"] as const).map((l) => (
        <button
          key={l}
          type="button"
          onClick={() => set(l)}
          disabled={pending}
          aria-pressed={locale === l}
          className={cn(
            "rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold transition-colors disabled:opacity-60",
            locale === l ? "bg-primary text-rind shadow-sm" : "text-fg-5 hover:text-fg-2",
          )}
        >
          {l === "es" ? "Español" : "English"}
        </button>
      ))}
    </div>
  );
}
