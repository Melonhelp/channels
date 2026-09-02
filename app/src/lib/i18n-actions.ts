"use server";

import { cookies } from "next/headers";
import { LOCALE_COOKIE, type Locale } from "./i18n";

/**
 * Guarda el idioma elegido en la cookie `mh_lang` (1 año). El caller hace
 * `router.refresh()` para re-renderizar los server components en el nuevo idioma.
 */
export async function setLocaleAction(locale: Locale): Promise<void> {
  (await cookies()).set(LOCALE_COOKIE, locale, {
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    sameSite: "lax",
  });
}
