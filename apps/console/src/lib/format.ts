import { formatDistanceToNowStrict, format, parseISO } from "date-fns";
import { es, enUS } from "date-fns/locale";
import type { Locale } from "./i18n";

function parse(value: string | null | undefined): Date | null {
  if (!value) return null;
  try {
    const d = parseISO(value);
    return Number.isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

/** "hace 3 min" / "3 min ago". Devuelve "—" si no hay fecha. */
export function timeAgo(value: string | null | undefined, locale: Locale = "es"): string {
  const d = parse(value);
  if (!d) return "—";
  return formatDistanceToNowStrict(d, {
    addSuffix: true,
    locale: locale === "es" ? es : enUS,
  });
}

/** Fecha + hora corta, para tablas y detalles. */
export function dateTime(value: string | null | undefined): string {
  const d = parse(value);
  if (!d) return "—";
  return format(d, "dd/MM/yyyy HH:mm");
}

/** Solo hora (timeline de mensajes). */
export function timeOnly(value: string | null | undefined): string {
  const d = parse(value);
  if (!d) return "";
  return format(d, "HH:mm");
}

/** JSON legible; tolera undefined/null y valores no serializables. */
export function prettyJson(value: unknown): string {
  if (value === undefined || value === null) return "—";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** Número con separador de miles según el idioma. */
export function formatNumber(value: number, locale: Locale): string {
  return value.toLocaleString(locale === "es" ? "es-AR" : "en-US");
}
