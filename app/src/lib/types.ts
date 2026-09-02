/**
 * Tipos y constantes del contrato /admin de channels/api.
 *
 * Client-safe a propósito: este módulo NO importa nada de server (next/headers),
 * así que lo pueden importar tanto los server components como los client
 * components (filtros, diálogos). El cliente HTTP vive en .
 */
// ---- Tipos del contrato /admin --------------------------------------------

export type ChannelKey = "whatsapp" | "instagram" | "slack" | "email";
export type ConnectionStatus =
  | "PENDING"
  | "ACTIVE"
  | "EXPIRED"
  | "DISCONNECTED"
  | "ERROR";
export type SubscriberKind = "TICKETS" | "AGENTS" | "CUSTOM";
export type DeliveryStatus = "PENDING" | "DELIVERED" | "FAILED" | "DEAD";
export type ProviderKey = "KAPSO" | "EVOLUTION" | "INSTAGRAM" | "SLACK" | "RESEND";
export type MessageDirection = "inbound" | "echo" | "outbound";

export const CHANNELS: ChannelKey[] = ["whatsapp", "instagram", "slack", "email"];
export const CONNECTION_STATUSES: ConnectionStatus[] = [
  "PENDING",
  "ACTIVE",
  "EXPIRED",
  "DISCONNECTED",
  "ERROR",
];
export const DELIVERY_STATUSES: DeliveryStatus[] = [
  "PENDING",
  "DELIVERED",
  "FAILED",
  "DEAD",
];

export type AdminAccess = { isPlatformAdmin: boolean; email: string | null };

export type AdminMetrics = {
  connections: {
    total: number;
    byChannel: Record<ChannelKey, number>;
    byStatus: {
      pending: number;
      active: number;
      expired: number;
      disconnected: number;
      error: number;
    };
  };
  messages: {
    inbound24h: number;
    inbound7d: number;
    outbound24h: number;
    outboundFailed24h: number;
  };
  deliveries: {
    pending: number;
    failed: number;
    dead: number;
    delivered24h: number;
  };
  subscribers: number;
  tenants: number;
};

export type Provider = {
  key: ProviderKey;
  channel: ChannelKey;
  enabled: boolean;
  webhookUrl: string | null;
  missingEnv: string[];
};

export type Subscriber = {
  id: string;
  kind: SubscriberKind;
  name: string;
  keyPrefix: string;
  webhookUrl: string | null;
  active: boolean;
  createdAt: string;
  counts: { routes: number; deliveriesPending: number; deliveriesDead: number };
};

export type TenantRef = {
  subscriberId: string;
  subscriberName: string;
  subscriberKind: SubscriberKind;
  externalRef: string;
};

export type Tenant = {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  refs: TenantRef[];
  counts: { connections: number };
};

export type ConnectionRoute = {
  id: string;
  subscriberId: string;
  subscriberName: string;
  subscriberKind: SubscriberKind;
  active: boolean;
  config: { debounceSeconds?: number; webhookUrl?: string } | null;
};

export type Connection = {
  id: string;
  tenantId: string;
  channel: ChannelKey;
  provider: string;
  externalId: string;
  displayName: string;
  status: ConnectionStatus;
  meta: Record<string, unknown>;
  settings: Record<string, unknown>;
  tokenExpiresAt: string | null;
  lastInboundAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  tenantName?: string;
  tenant?: { id: string; name: string; slug: string } | null;
  routes: ConnectionRoute[];
};

export type Contact = {
  id: string;
  peerId: string;
  name: string | null;
  handle: string | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  window: { open: boolean; expiresAt: string | null; lastInboundAt: string | null } | null;
};

export type ChannelMessage = {
  id: string;
  direction: MessageDirection;
  peerId: string;
  text: string | null;
  media?: unknown;
  kind?: string | null;
  status?: string | null;
  providerMessageId: string | null;
  error?: string | null;
  createdAt: string;
};

export type ConnectionDetail = {
  connection: Connection;
  contacts: Contact[];
  messages: ChannelMessage[];
  health: Record<string, unknown> | null;
};

export type Delivery = {
  id: string;
  eventType: string;
  status: DeliveryStatus;
  attempts: number;
  subscriberId: string;
  subscriberName: string;
  connectionId: string | null;
  lastError: string | null;
  responseStatus: number | null;
  nextRetryAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  /** Solo en el detalle (GET /admin/deliveries/:id). */
  payload?: unknown;
};

export type AuditEntry = {
  id: string;
  actor: string;
  action: string;
  target: string | null;
  detail: unknown;
  createdAt: string;
};
