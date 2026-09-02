"use client";

import { Toaster } from "sonner";
import { LocaleProvider } from "@/components/i18n";
import type { Locale } from "@/lib/i18n";

export function Providers({
  locale,
  children,
}: {
  locale: Locale;
  children: React.ReactNode;
}) {
  return (
    <LocaleProvider locale={locale}>
      {children}
      <Toaster position="top-right" richColors />
    </LocaleProvider>
  );
}
