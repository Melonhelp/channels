import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, localeFromAcceptLanguage, type Locale } from "./i18n";

/**
 * Idioma efectivo (server components): la cookie `mh_lang` si la persona eligió
 * en Ajustes; si no, se detecta del `Accept-Language` del navegador. Se llama
 * con `await` (Next 16: `cookies()`/`headers()` son async).
 */
export async function getLocale(): Promise<Locale> {
  const c = (await cookies()).get(LOCALE_COOKIE)?.value;
  if (c === "es" || c === "en") return c;
  return localeFromAcceptLanguage((await headers()).get("accept-language"));
}
