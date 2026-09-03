"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ExternalLink, Menu } from "lucide-react";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Logo } from "@/components/brand/logo";
import { cn } from "@/lib/utils";
import { buildNav, navHeading, navLabel } from "@/lib/nav";
import type { ProjectAccess } from "@/lib/types";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";

/**
 * Navegación off-canvas para móvil/tablet. El <Sidebar> de escritorio se oculta
 * bajo `md`; este drawer lo reemplaza, abierto desde el hamburger de la topbar.
 */
export function MobileNav({
  isPlatformAdmin = false,
  projects = [],
}: {
  isPlatformAdmin?: boolean;
  projects?: ProjectAccess[];
}) {
  const pathname = usePathname();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const sections = buildNav({ isPlatformAdmin, projects });

  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(href + "/");

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        aria-label={t(locale, "Abrir menú", "Open menu")}
        className="grid size-9 shrink-0 place-items-center rounded-lg border border-border text-fg-4 transition-colors hover:bg-muted md:hidden"
      >
        <Menu className="size-[18px]" />
      </SheetTrigger>
      <SheetContent
        side="left"
        showCloseButton={false}
        className="w-[280px] max-w-[85vw] gap-0 border-r-0 bg-sidebar p-0 text-sidebar-foreground"
      >
        <SheetTitle className="sr-only">{t(locale, "Navegación", "Navigation")}</SheetTitle>
        <div className="flex h-[68px] items-center px-5">
          <Logo />
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-6">
          {sections.map((section, i) => (
            <div key={i} className="space-y-1">
              {section.heading && (
                <div className="px-3 pb-1 pt-4 text-[11px] font-semibold uppercase tracking-wider text-white/40">
                  {navHeading(locale, section.heading)}
                </div>
              )}
              {section.items.map((item) => {
                const active = isActive(item.href);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    target={item.external ? "_blank" : undefined}
                    onClick={() => setOpen(false)}
                    className={cn(
                      "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
                      active
                        ? "bg-sidebar-primary text-sidebar-primary-foreground"
                        : "text-white/75 hover:bg-white/8 hover:text-white",
                    )}
                  >
                    <Icon className="size-[18px] shrink-0" />
                    <span className="flex-1 truncate">{navLabel(locale, item)}</span>
                    {item.external && (
                      <ExternalLink className="size-3.5 shrink-0 text-white/40" />
                    )}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
      </SheetContent>
    </Sheet>
  );
}
