import { Camera, Hash, Mail, MessageCircle, type LucideIcon } from "lucide-react";
import { Chip } from "@/components/ui/chip";
import { cn } from "@/lib/utils";
import type { ChannelKey, ConnectionStatus, DeliveryStatus, SubscriberKind } from "@/lib/types";
import type { Locale } from "@/lib/i18n";

/** Lucide dejó de traer íconos de marca: usamos equivalentes genéricos. */
const CHANNEL_ICON: Record<ChannelKey, LucideIcon> = {
  whatsapp: MessageCircle,
  instagram: Camera,
  slack: Hash,
  email: Mail,
};

export const CHANNEL_LABEL: Record<ChannelKey, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  slack: "Slack",
  email: "Email",
};

const CHANNEL_TONE: Record<ChannelKey, string> = {
  whatsapp: "bg-success/10 text-success",
  instagram: "bg-destructive/10 text-destructive",
  slack: "bg-info/10 text-info",
  email: "bg-warning/12 text-warning",
};

export function ChannelIcon({
  channel,
  className,
}: {
  channel: ChannelKey;
  className?: string;
}) {
  const Icon = CHANNEL_ICON[channel] ?? MessageCircle;
  return (
    <span
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-lg",
        CHANNEL_TONE[channel] ?? "bg-muted text-muted-foreground",
        className,
      )}
      title={CHANNEL_LABEL[channel] ?? channel}
    >
      <Icon className="size-4" />
    </span>
  );
}

const STATUS_TONE: Record<
  ConnectionStatus,
  "default" | "muted" | "success" | "warning" | "danger" | "info"
> = {
  ACTIVE: "success",
  PENDING: "warning",
  EXPIRED: "warning",
  DISCONNECTED: "muted",
  ERROR: "danger",
};

const STATUS_LABEL: Record<Locale, Record<ConnectionStatus, string>> = {
  es: {
    ACTIVE: "Activa",
    PENDING: "Pendiente",
    EXPIRED: "Expirada",
    DISCONNECTED: "Desconectada",
    ERROR: "Error",
  },
  en: {
    ACTIVE: "Active",
    PENDING: "Pending",
    EXPIRED: "Expired",
    DISCONNECTED: "Disconnected",
    ERROR: "Error",
  },
};

export function statusLabel(status: ConnectionStatus, locale: Locale): string {
  return STATUS_LABEL[locale][status] ?? status;
}

export function StatusChip({
  status,
  locale,
}: {
  status: ConnectionStatus;
  locale: Locale;
}) {
  return <Chip tone={STATUS_TONE[status] ?? "muted"}>{statusLabel(status, locale)}</Chip>;
}

const DELIVERY_TONE: Record<
  DeliveryStatus,
  "default" | "muted" | "success" | "warning" | "danger" | "info"
> = {
  PENDING: "warning",
  DELIVERED: "success",
  FAILED: "danger",
  DEAD: "danger",
};

const DELIVERY_LABEL: Record<Locale, Record<DeliveryStatus, string>> = {
  es: { PENDING: "Pendiente", DELIVERED: "Entregada", FAILED: "Fallida", DEAD: "Muerta" },
  en: { PENDING: "Pending", DELIVERED: "Delivered", FAILED: "Failed", DEAD: "Dead" },
};

export function deliveryStatusLabel(status: DeliveryStatus, locale: Locale): string {
  return DELIVERY_LABEL[locale][status] ?? status;
}

export function DeliveryStatusChip({
  status,
  locale,
}: {
  status: DeliveryStatus;
  locale: Locale;
}) {
  return (
    <Chip tone={DELIVERY_TONE[status] ?? "muted"}>
      {deliveryStatusLabel(status, locale)}
    </Chip>
  );
}

const KIND_TONE: Record<SubscriberKind, "default" | "info" | "muted"> = {
  TICKETS: "info",
  AGENTS: "default",
  CUSTOM: "muted",
};

export function SubscriberChip({
  name,
  kind,
  active = true,
}: {
  name: string;
  kind: SubscriberKind;
  active?: boolean;
}) {
  return (
    <Chip tone={active ? KIND_TONE[kind] ?? "muted" : "muted"} className={active ? "" : "opacity-60"}>
      {name}
    </Chip>
  );
}
