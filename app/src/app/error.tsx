"use client";

import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";

/**
 * Dashboard error boundary. Contains render errors within a route so a component
 * crash (e.g. a menu) shows a recoverable message instead of a black page.
 */
export default function DashboardError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = useLocale();
  return (
    <div className="flex h-svh flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="font-display text-lg font-semibold text-fg-2">
        {t(locale, "Algo salió mal", "Something went wrong")}
      </h1>
      <p className="text-sm text-muted-foreground">
        {t(
          locale,
          "Ocurrió un error al cargar esta sección. Probá de nuevo.",
          "An error occurred while loading this section. Try again.",
        )}
      </p>
      <button
        onClick={reset}
        className="rounded-lg bg-melon px-4 py-2 text-sm font-semibold text-rind hover:bg-melon-hover"
      >
        {t(locale, "Reintentar", "Try again")}
      </button>
    </div>
  );
}
