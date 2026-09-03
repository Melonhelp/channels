"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { ExternalLink, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { buildNav, navHeading, navLabel } from "@/lib/nav";
import type { ProjectAccess } from "@/lib/types";
import { Logo } from "@/components/brand/logo";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";

const COLLAPSE_KEY = "mh-channels-sidebar-collapsed";

export function Sidebar({
  deliveriesPending = null,
  connections = null,
  email = null,
  isPlatformAdmin = false,
  projects = [],
}: {
  /** Badge en "Entregas": entregas pendientes de despachar. */
  deliveriesPending?: number | null;
  /** Total de conexiones, para el pie del sidebar. */
  connections?: number | null;
  /** Email del usuario autenticado (dev: null). */
  email?: string | null;
  /** Superadmin de plataforma: ve la consola de operador completa. */
  isPlatformAdmin?: boolean;
  /** Proyectos del usuario (GET /admin/access). */
  projects?: ProjectAccess[];
}) {
  const pathname = usePathname();
  const locale = useLocale();
  const [collapsed, setCollapsed] = useState(false);
  const sections = buildNav({ isPlatformAdmin, projects });

  useEffect(() => {
    // Se lee después del montaje a propósito: localStorage no existe en el SSR y
    // leerlo durante el render rompería la hidratación.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCollapsed(localStorage.getItem(COLLAPSE_KEY) === "1");
  }, []);

  function toggle() {
    setCollapsed((prev) => {
      localStorage.setItem(COLLAPSE_KEY, prev ? "0" : "1");
      return !prev;
    });
  }

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(href + "/");

  return (
    <aside
      className={cn(
        "sticky top-0 hidden h-svh shrink-0 flex-col bg-sidebar text-sidebar-foreground transition-[width] duration-200 md:flex",
        collapsed ? "w-[68px]" : "w-[260px]",
      )}
    >
      <div
        className={cn(
          "flex h-[68px] items-center",
          collapsed ? "justify-center" : "justify-between px-5",
        )}
      >
        {collapsed ? (
          <Image
            src="/brand/melonbot.png"
            alt="Melonhelp"
            width={34}
            height={34}
            className="size-[34px] object-contain"
          />
        ) : (
          <Logo />
        )}
        {!collapsed && (
          <button
            onClick={toggle}
            aria-label={t(locale, "Colapsar menú", "Collapse sidebar")}
            className="rounded-md p-1.5 text-white/50 hover:bg-white/8 hover:text-white"
          >
            <PanelLeftClose className="size-4" />
          </button>
        )}
      </div>
      {collapsed && (
        <button
          onClick={toggle}
          aria-label={t(locale, "Expandir menú", "Expand sidebar")}
          className="mx-auto mb-1 rounded-md p-1.5 text-white/50 hover:bg-white/8 hover:text-white"
        >
          <PanelLeftOpen className="size-4" />
        </button>
      )}

      <nav className={cn("flex-1 space-y-1 overflow-y-auto pb-4", collapsed ? "px-2.5" : "px-3")}>
        {sections.map((section, i) => (
          <div key={i} className="space-y-1">
            {section.heading &&
              (collapsed ? (
                <div className="mx-2 mt-4 border-t border-white/10" />
              ) : (
                <div className="px-3 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-white/40">
                  {navHeading(locale, section.heading)}
                </div>
              ))}
            {section.items.map((item) => {
              const active = isActive(item.href);
              const Icon = item.icon;
              const count =
                item.countKey === "deliveriesPending" && deliveriesPending
                  ? deliveriesPending
                  : null;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  target={item.external ? "_blank" : undefined}
                  title={collapsed ? navLabel(locale, item) : undefined}
                  className={cn(
                    "flex items-center gap-3 rounded-lg py-2 text-sm font-medium transition-colors",
                    collapsed ? "justify-center px-0" : "px-3",
                    active
                      ? "bg-sidebar-primary text-sidebar-primary-foreground"
                      : "text-white/75 hover:bg-white/8 hover:text-white",
                  )}
                >
                  <Icon className="size-[18px] shrink-0" />
                  {!collapsed && <span className="flex-1 truncate">{navLabel(locale, item)}</span>}
                  {!collapsed && count != null && (
                    <span
                      className={cn(
                        "rounded-full px-1.5 py-0.5 text-[11px] font-semibold",
                        active ? "bg-rind/20 text-rind" : "bg-white/10 text-white/70",
                      )}
                    >
                      {count}
                    </span>
                  )}
                  {!collapsed && item.external && (
                    <ExternalLink className="size-3.5 shrink-0 text-white/40" />
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      {!collapsed && (
        <div className="m-3 rounded-xl bg-white/5 p-4">
          <div className="flex items-center justify-between">
            <h6 className="font-display text-sm font-semibold text-white">
              {isPlatformAdmin
                ? t(locale, "Consola de operador", "Operator console")
                : t(locale, "Tus proyectos", "Your projects")}
            </h6>
            <span className="rounded-full bg-melon/20 px-2 py-0.5 text-[10px] font-semibold text-melon">
              {isPlatformAdmin ? t(locale, "Superadmin", "Superadmin") : t(locale, "Proyectos", "Projects")}
            </span>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-white/45">
            {!isPlatformAdmin
              ? t(
                  locale,
                  `${projects.length} proyecto${projects.length === 1 ? "" : "s"} a tu nombre`,
                  `${projects.length} project${projects.length === 1 ? "" : "s"} you belong to`,
                )
              : connections != null
              ? t(
                  locale,
                  `${connections} conexión${connections === 1 ? "" : "es"} en la plataforma`,
                  `${connections} connection${connections === 1 ? "" : "s"} on the platform`,
                )
              : t(locale, "Sin datos de la API", "No data from the API")}
          </p>
          {email && (
            <p className="mt-1 truncate text-[11px] text-white/35" title={email}>
              {email}
            </p>
          )}
        </div>
      )}
    </aside>
  );
}
