/**
 * Direcciones de intake (`local@EMAIL_INBOUND_DOMAIN`) y sub-addressing.
 *
 *   entrada nueva      → dirección fija del tenant   acme@dom
 *   respuesta del hilo → dirección con token         acme+abc123@dom
 *
 * Resend entrega TODO `@dom` a la misma casilla, así que el `+token` no necesita
 * configuración extra: solo hay que parsearlo. Es el ancla robusta del hilo —
 * sobrevive forwards y clientes que rompen el Message-ID.
 *
 * Salvo `generateAddress` (chequea unicidad en la base) todo acá es puro.
 */
import type { ProviderKey } from '@prisma/client';

import { loadEnv } from '../../config/env';
import { prisma } from '../../shared/prisma';

const RESEND: ProviderKey = 'RESEND';

/** Local-parts que ningún tenant puede tomar (RFC 2142 + operativos). */
export const RESERVED_LOCAL_PARTS = new Set([
  'postmaster',
  'abuse',
  'hostmaster',
  'webmaster',
  'mailer-daemon',
  'admin',
  'administrator',
  'root',
  'noreply',
  'no-reply',
  'support',
  'help',
  'info',
  'billing',
  'security',
  'bounce',
  'bounces',
  'sales',
  'contact',
]);

/** Normaliza un texto a un local-part válido y legible ([a-z0-9-]). */
export function sanitizeLocalPart(input: string): string {
  const cleaned = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return cleaned || 'client';
}

/** Local-part sugerido para un tenant (los reservados van con sufijo `-inbox`). */
export function suggestLocalPart(name: string): string {
  const local = sanitizeLocalPart(name);
  return RESERVED_LOCAL_PARTS.has(local) ? `${local}-inbox` : local;
}

/**
 * Descompone una dirección entrante: `acme+AB12@dom` →
 * `{ base: 'acme@dom', token: 'AB12' }`; `acme@dom` → `{ base: 'acme@dom' }`.
 * La base resuelve la conexión; el token ancla el hilo.
 */
export function parseInboundAddress(addr: string): { base: string; token?: string } {
  const trimmed = (addr ?? '').trim();
  const at = trimmed.lastIndexOf('@');
  if (at < 0) return { base: trimmed.toLowerCase() };
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1).toLowerCase();
  const plus = local.indexOf('+');
  if (plus < 0) return { base: `${local.toLowerCase()}@${domain}` };
  const base = `${local.slice(0, plus).toLowerCase()}@${domain}`;
  const token = local.slice(plus + 1);
  return token ? { base, token } : { base };
}

/** Dirección de respuesta con token: `acme@dom` + `AB12` → `acme+AB12@dom`. */
export function replyAddress(base: string, token: string): string {
  const at = base.lastIndexOf('@');
  if (at < 0 || !token) return base;
  const local = base.slice(0, at);
  const domain = base.slice(at + 1);
  // Si ya viniera con un +tag (no debería), lo limpiamos antes de reetiquetar.
  const clean = local.split('+')[0] ?? local;
  return `${clean}+${token}@${domain}`;
}

/** Extrae `email@dom` de `"Nombre" <email@dom>` o de `email@dom`. */
export function extractAddress(raw: string): string {
  const m = raw.match(/<([^>]+)>/);
  const candidate = (m?.[1] ?? raw).trim().toLowerCase();
  const em = candidate.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  return em?.[0] ? em[0].toLowerCase() : '';
}

/** Nombre visible de `"Nombre" <email@dom>` (vacío si no lo trae). */
export function displayNameOf(raw: string): string {
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*</);
  return (m?.[1] ?? '').trim();
}

/** Lista de direcciones desde un header "a, b, c" (To/Cc). */
export function parseAddressList(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((p) => extractAddress(p))
    .filter((e) => e.length > 0);
}

/**
 * Dirección de intake única para un tenant. Unicidad global: una dirección ⇄ una
 * conexión (`Connection(provider=RESEND).externalId`), con sufijos `-1`, `-2`…
 */
export async function generateAddress(tenantName: string, localPart?: string): Promise<string> {
  const domain = loadEnv().EMAIL_INBOUND_DOMAIN.toLowerCase();
  let local = localPart ? sanitizeLocalPart(localPart) : suggestLocalPart(tenantName);
  if (RESERVED_LOCAL_PARTS.has(local)) local = `${local}-inbox`;

  let address = `${local}@${domain}`;
  let attempt = 0;
  // eslint-disable-next-line no-await-in-loop
  while (
    await prisma.connection.findUnique({
      where: { provider_externalId: { provider: RESEND, externalId: address } },
      select: { id: true },
    })
  ) {
    attempt += 1;
    address = `${local}-${attempt}@${domain}`;
  }
  return address;
}
