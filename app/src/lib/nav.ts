import {
  LayoutDashboard,
  Waypoints,
  Building2,
  Boxes,
  Truck,
  ScrollText,
  Settings,
  type LucideIcon,
} from "lucide-react";
import type { Locale } from "./i18n";

export type NavItem = {
  label: string;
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
      headings: { Platform: "Plataforma" },
      labels: {
        "/": "Resumen",
        "/connections": "Conexiones",
        "/tenants": "Tenants",
        "/subscribers": "Suscriptores",
        "/deliveries": "Entregas",
        "/audit": "Auditoría",
        "/settings": "Ajustes",
      },
    },
    en: {
      headings: { Platform: "Platform" },
      labels: {
        "/": "Overview",
        "/connections": "Connections",
        "/tenants": "Tenants",
        "/subscribers": "Subscribers",
        "/deliveries": "Deliveries",
        "/audit": "Audit",
        "/settings": "Settings",
      },
    },
  };

export function navLabel(locale: Locale, item: NavItem): string {
  return NAV_T[locale].labels[item.href] ?? item.label;
}

export function navHeading(locale: Locale, heading?: string): string | undefined {
  if (!heading) return undefined;
  return NAV_T[locale].headings[heading] ?? heading;
}

export const nav: NavSection[] = [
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
