/**
 * i18n liviano propio (sin dependencias): el idioma se detecta del navegador
 * (Accept-Language) y se persiste en la cookie `mh_lang`, modificable con el
 * selector de idioma de Ajustes. Este archivo es client-safe (no importa
 * `next/headers`) — la resolución server está en `i18n-server.ts` y la acción
 * de cambio en `i18n-actions.ts`.
 *
 * Patrón de uso por pantalla (igual que el onboarding): cada archivo define su
 * `COPY = { es, en }` y elige `COPY[locale]`; el locale viene de `useLocale()`
 * en client components y de `await getLocale()` en server components.
 */
export type Locale = "es" | "en";

export const LOCALE_COOKIE = "mh_lang";

/** Detecta el idioma desde un header Accept-Language: `es-*` → es, resto → en. */
export function localeFromAcceptLanguage(al: string | null | undefined): Locale {
  return (al ?? "").trim().toLowerCase().startsWith("es") ? "es" : "en";
}

/** Azúcar para strings sueltos: `t(locale, "Hola", "Hi")`. */
export function t<T>(locale: Locale, es: T, en: T): T {
  return locale === "es" ? es : en;
}
