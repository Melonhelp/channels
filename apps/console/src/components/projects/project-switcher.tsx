"use client";

import { useRouter } from "next/navigation";
import { ChevronsUpDown, Check, FolderKanban } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";
import type { ProjectAccess } from "@/lib/types";

/**
 * Cambio rápido de proyecto. Navega con `router.push` en el onClick y no con
 * `render={<Link/>}`: el render-prop de Base UI rompe el dropdown (ver
 * `LogoutItem`).
 */
export function ProjectSwitcher({
  current,
  projects,
}: {
  current: { id: string; name: string };
  projects: ProjectAccess[];
}) {
  const locale = useLocale();
  const router = useRouter();
  const others = projects.filter((p) => p.id !== current.id);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t(locale, "Cambiar de proyecto", "Switch project")}
        className="flex max-w-[200px] items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm text-fg-2 outline-none transition-colors hover:bg-muted sm:max-w-[260px]"
      >
        <FolderKanban className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{current.name}</span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[240px]">
        <DropdownMenuItem onClick={() => router.push(`/projects/${current.id}`)}>
          <Check className="size-4 text-melon-active" />
          <span className="truncate">{current.name}</span>
        </DropdownMenuItem>
        {others.length > 0 && <DropdownMenuSeparator />}
        {others.map((p) => (
          <DropdownMenuItem key={p.id} onClick={() => router.push(`/projects/${p.id}`)}>
            <span className="truncate">{p.name}</span>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => router.push("/projects")}>
          <FolderKanban className="size-4" />
          {t(locale, "Ver todos los proyectos", "See all projects")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
