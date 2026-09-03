"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { PROJECT_TABS } from "@/lib/nav";
import { useLocale } from "@/components/i18n";

/**
 * Navegación del workspace de un proyecto. Scrollea en horizontal en móvil en
 * vez de romper el layout. Las pestañas de administración (miembros y
 * ajustes) solo se muestran a OWNER/ADMIN y al superadmin.
 */
export function ProjectTabs({
  projectId,
  canAdmin,
}: {
  projectId: string;
  canAdmin: boolean;
}) {
  const pathname = usePathname();
  const locale = useLocale();
  const base = `/projects/${projectId}`;

  return (
    <nav className="sticky top-[68px] z-20 border-b border-border bg-card/80 backdrop-blur">
      <div className="flex gap-1 overflow-x-auto px-4 sm:px-6">
        {PROJECT_TABS.filter((tab) => canAdmin || !tab.adminOnly).map((tab) => {
          const href = tab.href(projectId);
          const active = href === base ? pathname === base : pathname.startsWith(href);
          return (
            <Link
              key={tab.key}
              href={href}
              className={cn(
                "-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors",
                active
                  ? "border-primary text-fg-2"
                  : "border-transparent text-muted-foreground hover:text-fg-2",
              )}
            >
              {tab.label[locale]}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
