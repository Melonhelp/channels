/**
 * Filtro de eventos por ruta (`Route.config.events`). Sin la clave (o con lista
 * vacía) la ruta recibe TODO. Se admite el comodín de sufijo `message.*` y `*`.
 *
 * Módulo puro: se testea sin DB.
 */
export interface RouteConfig {
  debounceSeconds?: number;
  events?: string[];
  [k: string]: unknown;
}

/** Lee `config.events` de una Route (JSON de Prisma) de forma tolerante. */
export function eventsOf(config: unknown): string[] | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const raw = (config as RouteConfig).events;
  if (!Array.isArray(raw)) return null;
  const list = raw.filter((e): e is string => typeof e === 'string' && e.length > 0);
  return list.length > 0 ? list : null;
}

/** ¿El patrón (`message.received`, `message.*`, `*`) matchea el tipo? */
export function matchesEventPattern(pattern: string, type: string): boolean {
  if (pattern === '*' || pattern === type) return true;
  if (pattern.endsWith('.*')) return type.startsWith(`${pattern.slice(0, -1)}`);
  if (pattern.endsWith('*')) return type.startsWith(pattern.slice(0, -1));
  return false;
}

/** ¿Esta ruta acepta este tipo de evento? Sin filtro configurado, siempre sí. */
export function routeAccepts(config: unknown, type: string): boolean {
  const events = eventsOf(config);
  if (!events) return true;
  return events.some((p) => matchesEventPattern(p, type));
}
