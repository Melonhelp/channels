"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";

/**
 * Botón de copiar al portapapeles. Muestra un check por 1.5s y un toast.
 * `label` opcional: si viene, se renderiza como botón con texto.
 */
export function CopyButton({
  value,
  label,
  className,
  title,
}: {
  value: string;
  label?: string;
  className?: string;
  title?: string;
}) {
  const locale = useLocale();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(t(locale, "Copiado", "Copied"));
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t(locale, "No se pudo copiar", "Couldn't copy"));
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      title={title ?? t(locale, "Copiar", "Copy")}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border-2 bg-card px-2 py-1 text-xs font-medium text-fg-3 transition-colors hover:bg-muted",
        className,
      )}
    >
      {copied ? (
        <Check className="size-3.5 text-success" />
      ) : (
        <Copy className="size-3.5" />
      )}
      {label}
    </button>
  );
}
