"use client";

import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";

/**
 * Root error boundary. Catches errors thrown in the root layout / anywhere the
 * route-level error.tsx doesn't. Without this, an unhandled render error shows a
 * blank/black browser error page. Must render its own <html>/<body>.
 */
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = useLocale();
  return (
    <html lang="en">
      <body
        style={{
          minHeight: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
          fontFamily: "system-ui, sans-serif",
          background: "#fff",
          color: "#111",
          padding: 24,
          textAlign: "center",
        }}
      >
        <h1 style={{ fontSize: 20, fontWeight: 600, margin: 0 }}>
          {t(locale, "Algo salió mal", "Something went wrong")}
        </h1>
        <p style={{ color: "#666", margin: 0 }}>
          {t(
            locale,
            "Ocurrió un error inesperado. Probá de nuevo.",
            "An unexpected error occurred. Try again.",
          )}
        </p>
        <button
          onClick={reset}
          style={{
            padding: "8px 16px",
            borderRadius: 8,
            border: "none",
            background: "#a0c64f",
            color: "#002c2b",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {t(locale, "Reintentar", "Try again")}
        </button>
      </body>
    </html>
  );
}
