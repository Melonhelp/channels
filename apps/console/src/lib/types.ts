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

export type MemberRole = "OWNER" | "ADMIN" | "DEVELOPER" | "VIEWER";

export const MEMBER_ROLES: MemberRole[] = ["OWNER", "ADMIN", "DEVELOPER", "VIEWER"];

/** Roles que pueden administrar un proyecto (miembros, ajustes). */
export function canAdminProject(role: MemberRole | null | undefined): boolean {
  return role === "OWNER" || role === "ADMIN";
}

/** Proyecto al que el usuario logueado pertenece (GET /admin/access). */
export type ProjectAccess = { id: string; name: string; role: MemberRole };

export type AdminAccess = {
  isPlatformAdmin: boolean;
  email: string | null;
  /** Proyectos del usuario. Ausente en apis viejas → se trata como []. */
  projects?: ProjectAccess[];
};

/** GET /admin/telemetry: si está encendida y el reporte exacto que se envía. */
export type TelemetryStatus = {
  enabled: boolean;
  endpoint: string;
  report: Record<string, unknown> | null;
};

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
  name: string;
  keyPrefix: string;
  webhookUrl: string | null;
  active: boolean;
  createdAt: string;
  counts: { routes: number; deliveriesPending: number; deliveriesDead: number };
  /** Opcionales: la api vieja no los manda. */
  slug?: string | null;
  usage?: ProjectUsage;
  webhookPausedAt?: string | null;
};

export type TenantRef = {
  subscriberId: string;
  subscriberName: string;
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

// ---- Proyectos y uso -------------------------------------------------------

export type ProjectUsage = {
  /** `YYYY-MM`. */
  period: string;
  inbound: number;
  outbound: number;
  deliveries: number;
  messages: number;
  connections: number;
  routes?: number;
};

/** Fila de la lista de proyectos (`GET /admin/projects`). */
export type ProjectSummary = {
  id: string;
  name: string;
  slug: string | null;
  usage?: ProjectUsage;
  /** Rol del usuario logueado; ausente para el superadmin de plataforma. */
  role?: MemberRole | null;
  active: boolean;
  keyPrefix: string;
  webhookUrl: string | null;
  webhookPausedAt?: string | null;
  createdAt: string;
  counts?: {
    connections?: number;
    customers?: number;
    members?: number;
    routes?: number;
    deliveriesPending?: number;
    deliveriesDead?: number;
  };
};

export type ProjectDetail = ProjectSummary & {
  theme?: ProjectTheme | null;
  language?: string | null;
};

/** `theme_config` de las páginas hospedadas (estilo Kapso). */
export type ProjectTheme = {
  primaryColor?: string;
  backgroundColor?: string;
  textColor?: string;
  logoUrl?: string;
  [key: string]: unknown;
};

export type ProjectMember = {
  id: string;
  userId: string | null;
  email: string;
  name: string | null;
  role: MemberRole;
  createdAt: string;
};

/** Tenant referenciado por el proyecto ("customer" en el contrato público). */
export type ProjectCustomer = {
  id: string;
  name: string;
  slug: string;
  /** `external_customer_id`: el id del cliente EN el producto del suscriptor. */
  externalRef: string | null;
  createdAt?: string;
  counts?: { connections?: number };
};

export type SetupLinkStatus = "active" | "used" | "expired" | "revoked";
export type SetupProgress = "pending" | "processing" | "completed" | "failed";

export type SetupLink = {
  id: string;
  url: string;
  channel: ChannelKey;
  status: SetupLinkStatus | string;
  setupStatus: SetupProgress | string;
  setupError?: string | null;
  customer?: { id: string; name: string; ref: string | null } | null;
  tenantId?: string;
  tenantName?: string | null;
  connectionId?: string | null;
  returnUrl?: string | null;
  failureUrl?: string | null;
  language?: string | null;
  theme?: ProjectTheme | null;
  reconnectConnectionId?: string | null;
  expiresAt: string;
  createdAt: string;
};
