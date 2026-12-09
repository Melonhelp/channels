/**
 * Telemetría anónima. Una vez al día (y una vez al arrancar el worker) se
 * manda a TELEMETRY_URL un reporte con la versión, el entorno y conteos.
 * Nunca incluye contenido de mensajes, contactos, nombres, emails, URLs,
 * tokens ni IDs de providers. El reporte completo se puede ver en la consola
 * (Ajustes) o en GET /admin/telemetry. Se apaga con CHANNELS_TELEMETRY=0 o
 * DO_NOT_TRACK=1. Ver docs/TELEMETRY.md.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { resolve } from 'node:path';

import { loadEnv } from '../../config/env';
import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

const TIMEOUT_MS = 5_000;
const CHANNELS = ['whatsapp', 'instagram', 'slack', 'email'] as const;

export interface TelemetryReport {
  schema: 1;
  instance_id: string;
  version: string;
  runtime: { node: string; platform: string; arch: string; docker: boolean };
  config: {
    database: 'mysql' | 'sqlite';
    queue: 'bullmq' | 'memory';
    auth_mode: 'password' | 'sso' | 'dev';
    fake_providers: boolean;
  };
  usage: {
    projects: number;
    tenants: number;
    active_connections: Record<(typeof CHANNELS)[number], number>;
    inbound_messages_24h: number;
    outbound_messages_24h: number;
  };
}

let version: string | undefined;

/** Versión del gateway (package.json). */
export function gatewayVersion(): string {
  if (version) return version;
  try {
    // src/modules/telemetry y dist/modules/telemetry quedan a la misma altura.
    const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../../package.json'), 'utf8')) as { version?: string };
    version = pkg.version ?? 'unknown';
  } catch {
    version = 'unknown';
  }
  return version;
}

/**
 * ID estable y anónimo de la instalación: hash del ID del primer proyecto
 * (aleatorio, generado al crearlo). No se puede revertir ni dice nada del
 * proyecto. Sin proyectos no hay ID y no se manda nada.
 */
export function instanceIdFrom(firstProjectId: string): string {
  return createHash('sha256').update(`melonhelp-channels:${firstProjectId}`).digest('hex').slice(0, 32);
}

export async function instanceId(): Promise<string | null> {
  const first = await prisma.subscriber.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true } });
  return first ? instanceIdFrom(first.id) : null;
}

/** Arma el reporte que se enviaría. `null` si todavía no hay proyectos. */
export async function buildReport(now = Date.now()): Promise<TelemetryReport | null> {
  const id = await instanceId();
  if (!id) return null;
  const env = loadEnv();
  const d24 = new Date(now - 24 * 60 * 60 * 1000);

  const [projects, tenants, connectionRows, inbound24h, outbound24h] = await Promise.all([
    prisma.subscriber.count(),
    prisma.tenant.count(),
    prisma.connection.groupBy({ by: ['channel'], where: { status: 'ACTIVE' }, _count: { _all: true } }),
    prisma.inboundMessage.count({ where: { direction: 'INBOUND', receivedAt: { gte: d24 } } }),
    prisma.outboundMessage.count({ where: { createdAt: { gte: d24 } } }),
  ]);

  const active = Object.fromEntries(CHANNELS.map((c) => [c, 0])) as TelemetryReport['usage']['active_connections'];
  for (const r of connectionRows) {
    const key = r.channel.toLowerCase() as keyof typeof active;
    if (key in active) active[key] = r._count._all;
  }

  return {
    schema: 1,
    instance_id: id,
    version: gatewayVersion(),
    runtime: { node: process.versions.node, platform: platform(), arch: arch(), docker: existsSync('/.dockerenv') },
    config: {
      database: env.DATABASE_URL.startsWith('file:') ? 'sqlite' : 'mysql',
      queue: env.QUEUE_DRIVER,
      auth_mode: env.AUTH_MODE,
      fake_providers: env.FAKE_PROVIDERS,
    },
    usage: {
      projects,
      tenants,
      active_connections: active,
      inbound_messages_24h: inbound24h,
      outbound_messages_24h: outbound24h,
    },
  };
}

async function post(path: string, body: unknown): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${loadEnv().TELEMETRY_URL}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': `melonhelp-channels/${gatewayVersion()}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Manda el reporte diario. Nunca lanza ni reintenta: si el servidor no
 * contesta (red cerrada, sin internet) se pierde ese día y listo.
 */
export async function sendReport(): Promise<'sent' | 'disabled' | 'no_projects' | 'failed'> {
  if (!loadEnv().telemetry) return 'disabled';
  try {
    const report = await buildReport();
    if (!report) return 'no_projects';
    const ok = await post('/v1/ping', report);
    logger.debug({ ok }, 'telemetry: report sent');
    return ok ? 'sent' : 'failed';
  } catch (err) {
    logger.debug({ err }, 'telemetry: report failed');
    return 'failed';
  }
}

/**
 * Registro voluntario para avisos de seguridad. Solo con el email que el
 * operador escribió; el ID de instalación va solo si la telemetría está
 * encendida (si la apagó, no se cruza su email con nada).
 */
export async function subscribeToSecurityUpdates(email: string): Promise<boolean> {
  const env = loadEnv();
  const id = env.telemetry ? await instanceId().catch(() => null) : null;
  return post('/v1/subscribe', { email, version: gatewayVersion(), ...(id ? { instance_id: id } : {}) });
}

export const TELEMETRY_NOTICE =
  'Anonymous telemetry is on: once a day this install sends its version and usage counts (no message content, ' +
  'contacts or credentials). Set CHANNELS_TELEMETRY=0 to turn it off. Details: docs/TELEMETRY.md';
