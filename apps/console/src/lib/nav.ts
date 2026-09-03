import {
  LayoutDashboard,
  Waypoints,
  Building2,
  Boxes,
  Truck,
  ScrollText,
  Settings,
  FolderKanban,
  type LucideIcon,
} from "lucide-react";
import type { Locale } from "./i18n";
import type { ProjectAccess } from "./types";

export type NavItem = {
  label: string;
  /** Etiqueta en español cuando no alcanza con la tabla por href (proyectos). */
  labelEs?: string;
  href: string;
  icon: LucideIcon;
  /** Badge dinámico resuelto por el sidebar con datos vivos. */
  countKey?: "deliveriesPending";
  external?: boolean;
};

export type NavSection = {
  heading?: string;
  items: NavItem[];
};

const NAV_T: Record<Locale, { headings: Record<string, string>; labels: Record<string, string> }> =
  {
    es: {
      headings: { Platform: "Plataforma", Projects: "Proyectos" },
      labels: {
        "/": "Resumen",
        "/connections": "Conexiones",
        "/tenants": "Tenants",
        "/subscribers": "Suscriptores",
        "/deliveries": "Entregas",
        "/audit": "Auditoría",
        "/settings": "Ajustes",
        "/projects": "Proyectos",
      },
    },
    en: {
      headings: { Platform: "Platform", Projects: "Projects" },
      labels: {
        "/": "Overview",
        "/connections": "Connections",
        "/tenants": "Tenants",
        "/subscribers": "Subscribers",
        "/deliveries": "Deliveries",
        "/audit": "Audit",
        "/settings": "Settings",
        "/projects": "Projects",
      },
    },
  };

export function navLabel(locale: Locale, item: NavItem): string {
  if (locale === "es" && item.labelEs) return item.labelEs;
  return NAV_T[locale].labels[item.href] ?? item.label;
}

export function navHeading(locale: Locale, heading?: string): string | undefined {
  if (!heading) return undefined;
  return NAV_T[locale].headings[heading] ?? heading;
}

/** Secciones de superadmin de plataforma (la consola de operador de siempre). */
const platformSections: NavSection[] = [
  {
    items: [
      { label: "Overview", href: "/", icon: LayoutDashboard },
      { label: "Connections", href: "/connections", icon: Waypoints },
      { label: "Tenants", href: "/tenants", icon: Building2 },
      { label: "Subscribers", href: "/subscribers", icon: Boxes },
      {
        label: "Deliveries",
        href: "/deliveries",
        icon: Truck,
        countKey: "deliveriesPending",
      },
    ],
  },
  {
    heading: "Platform",
    items: [
      { label: "Audit", href: "/audit", icon: ScrollText },
      { label: "Settings", href: "/settings", icon: Settings },
    ],
  },
];

/** Cuántos proyectos se listan sueltos en el sidebar antes de cortar. */
const MAX_PINNED_PROJECTS = 6;

/**
 * Navegación efectiva según quién mira:
 *
 * - superadmin de plataforma → todo lo de siempre + sus proyectos;
 * - miembro de un proyecto → solo "Proyectos" y su workspace.
 *
 * Se construye en el cliente (los iconos son funciones y no cruzan el límite
 * server → client component).
 */
export function buildNav(opts: {
  isPlatformAdmin: boolean;
  projects: ProjectAccess[];
}): NavSection[] {
  const projectItems: NavItem[] = [
    { label: "Projects", href: "/projects", icon: FolderKanban },
    ...opts.projects.slice(0, MAX_PINNED_PROJECTS).map((p) => ({
      label: p.name,
      labelEs: p.name,
      href: `/projects/${p.id}`,
      icon: Boxes,
    })),
  ];

  if (!opts.isPlatformAdmin) return [{ items: projectItems }];

  return [
    platformSections[0]!,
    { heading: "Projects", items: projectItems },
    platformSections[1]!,
  ];
}

/** Compat: navegación superadmin sin proyectos. */
export const nav: NavSection[] = platformSections;

// ---- Workspace de un proyecto ---------------------------------------------

export type ProjectTab = {
  key: string;
  href: (id: string) => string;
  label: { es: string; en: string };
  /** Solo OWNER/ADMIN (y superadmin). */
  adminOnly?: boolean;
};

export const PROJECT_TABS: ProjectTab[] = [
  { key: "overview", href: (id) => `/projects/${id}`, label: { es: "Resumen", en: "Overview" } },
  {
    key: "connections",
    href: (id) => `/projects/${id}/connections`,
    label: { es: "Conexiones", en: "Connections" },
  },
  {
    key: "customers",
    href: (id) => `/projects/${id}/customers`,
    label: { es: "Clientes", en: "Customers" },
  },
  {
    key: "setup-links",
    href: (id) => `/projects/${id}/setup-links`,
    label: { es: "Links de conexión", en: "Setup links" },
  },
  {
    key: "events",
    href: (id) => `/projects/${id}/events`,
    label: { es: "Eventos", en: "Events" },
  },
  {
    key: "members",
    href: (id) => `/projects/${id}/members`,
    label: { es: "Miembros", en: "Members" },
    adminOnly: true,
  },
  {
    key: "settings",
    href: (id) => `/projects/${id}/settings`,
    label: { es: "Ajustes", en: "Settings" },
    adminOnly: true,
  },
];
