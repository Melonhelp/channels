import { User } from "lucide-react";
import { MobileNav } from "@/components/layout/mobile-nav";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { LogoutItem } from "@/components/layout/logout-item";
import { getSession, accountsUrl, appUrl, authMode } from "@/lib/session";
import { api } from "@/lib/api";
import { getLocale } from "@/lib/i18n-server";
import { t } from "@/lib/i18n";

function initials(name: string): string {
  const parts = name.split(/[\s@.]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export async function Topbar({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  /** Botones/controles a la derecha del título (server o client components). */
  actions?: React.ReactNode;
}) {
  const [session, locale, access] = await Promise.all([
    getSession(),
    getLocale(),
    api.access(),
  ]);
  const label = session ? initials(session.name) : null;
  // password: our own /logout clears the cookie. sso: the identity provider
  // clears it and comes back to its login with a return_to to this app.
  const back = appUrl();
  const loginUrl = back
    ? `${accountsUrl()}/login?return_to=${encodeURIComponent(back)}`
    : `${accountsUrl()}/login`;
  const logoutHref =
    authMode() === "sso"
      ? `${accountsUrl()}/auth/logout?return_to=${encodeURIComponent(loginUrl)}`
      : "/logout";

  return (
    <header className="sticky top-0 z-30 flex h-[68px] items-center justify-between gap-3 border-b border-border bg-card/80 px-4 backdrop-blur sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <MobileNav
          isPlatformAdmin={access?.isPlatformAdmin ?? false}
          projects={access?.projects ?? []}
        />
        <div className="min-w-0">
          <h1 className="truncate font-display text-lg font-semibold text-fg-2">{title}</h1>
          {subtitle && (
            <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3">
        {actions}
        {session ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={t(locale, "Cuenta", "Account")}
              className="rounded-full outline-none"
            >
              <Avatar className="size-9">
                <AvatarFallback className="bg-melon-soft text-xs font-semibold text-melon-active">
                  {label}
                </AvatarFallback>
              </Avatar>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {/* div plano, no DropdownMenuLabel: el GroupLabel de Base UI debe
                  vivir dentro de un Group o rompe el menú (error #31). */}
              <div className="px-1.5 py-1">
                <span className="block text-[13px] font-semibold">{session.name}</span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {session.email}
                </span>
              </div>
              <DropdownMenuSeparator />
              <LogoutItem href={logoutHref} />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <Avatar className="size-9">
            <AvatarFallback className="bg-melon-soft text-melon-active">
              <User className="size-4" />
            </AvatarFallback>
          </Avatar>
        )}
      </div>
    </header>
  );
}
