import { Chip } from "@/components/ui/chip";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import type { Locale } from "@/lib/i18n";
import type { MemberRole, SetupLinkStatus, SetupProgress } from "@/lib/types";

const ROLE_LABEL: Record<Locale, Record<MemberRole, string>> = {
  es: { OWNER: "Dueño", ADMIN: "Admin", DEVELOPER: "Developer", VIEWER: "Lectura" },
  en: { OWNER: "Owner", ADMIN: "Admin", DEVELOPER: "Developer", VIEWER: "Viewer" },
};

export function roleLabel(role: MemberRole | null | undefined, locale: Locale): string {
  return role ? (ROLE_LABEL[locale][role] ?? role) : "—";
}

export function RoleChip({ role, locale }: { role: MemberRole; locale: Locale }) {
  return (
    <Chip tone={role === "OWNER" ? "default" : role === "ADMIN" ? "info" : "muted"}>
      {roleLabel(role, locale)}
    </Chip>
  );
}

/** Métrica de uso del período (etiqueta + número). */
export function UsageStat({
  label,
  value,
  locale,
  className,
}: {
  label: string;
  value: number;
  locale: Locale;
  className?: string;
}) {
  return (
    <div className={cn("flex items-baseline justify-between gap-2 text-xs", className)}>
      <span className="truncate text-muted-foreground">{label}</span>
      <span className="shrink-0 font-medium tabular-nums text-fg-2">
        {formatNumber(value, locale)}
      </span>
    </div>
  );
}

const SETUP_STATUS_LABEL: Record<Locale, Record<string, string>> = {
  es: {
    active: "Activo",
    used: "Usado",
    expired: "Expirado",
    revoked: "Revocado",
    pending: "Pendiente",
    processing: "Procesando",
    completed: "Completado",
    failed: "Falló",
  },
  en: {
    active: "Active",
    used: "Used",
    expired: "Expired",
    revoked: "Revoked",
    pending: "Pending",
    processing: "Processing",
    completed: "Completed",
    failed: "Failed",
  },
};

const SETUP_TONE: Record<string, "default" | "muted" | "success" | "warning" | "danger" | "info"> =
  {
    active: "info",
    used: "muted",
    expired: "muted",
    revoked: "muted",
    pending: "warning",
    processing: "info",
    completed: "success",
    failed: "danger",
  };

export function SetupStatusChip({
  value,
  locale,
}: {
  value: SetupLinkStatus | SetupProgress | string;
  locale: Locale;
}) {
  return (
    <Chip tone={SETUP_TONE[value] ?? "muted"}>
      {SETUP_STATUS_LABEL[locale][value] ?? value}
    </Chip>
  );
}
