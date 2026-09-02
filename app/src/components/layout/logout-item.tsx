"use client";

import { LogOut } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useLocale } from "@/components/i18n";
import { t } from "@/lib/i18n";

/**
 * Logout menu item. Navigates via onClick instead of the Base UI `render={<a/>}`
 * prop, which crashed the dropdown (see topbar). Client component so onClick works
 * inside the server-rendered Topbar.
 */
export function LogoutItem({ href }: { href: string }) {
  const locale = useLocale();
  return (
    <DropdownMenuItem
      onClick={() => {
        window.location.href = href;
      }}
    >
      <LogOut className="size-4" /> {t(locale, "Cerrar sesión", "Sign out")}
    </DropdownMenuItem>
  );
}
