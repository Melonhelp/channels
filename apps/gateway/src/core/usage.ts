/**
 * Contadores de uso por proyecto (métricas, sin cuotas ni límites).
 *
 * El uso se cuenta por período `YYYY-MM` en UsageCounter:
 *   inbound    — eventos de mensaje entregados a este proyecto
 *   outbound   — envíos pedidos por este proyecto (POST /v1/messages)
 *   deliveries — intentos de entrega de webhook (diagnóstico)
 */
import { newId } from '../shared/ids';
import { logger } from '../shared/logger';
import { prisma } from '../shared/prisma';

export type UsageField = 'inbound' | 'outbound' | 'deliveries';

/** Período de uso de una fecha (`YYYY-MM`, UTC). */
export function usagePeriod(date: Date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Suma al contador del mes. Nunca lanza: el uso no debe tumbar la operación. */
export async function incrementUsage(
  subscriberId: string,
  field: UsageField,
  by = 1,
  period = usagePeriod(),
): Promise<void> {
  try {
    await prisma.usageCounter.upsert({
      where: { subscriberId_period: { subscriberId, period } },
      create: {
        id: newId('usg'),
        subscriberId,
        period,
        inbound: field === 'inbound' ? by : 0,
        outbound: field === 'outbound' ? by : 0,
        deliveries: field === 'deliveries' ? by : 0,
      },
      update:
        field === 'inbound'
          ? { inbound: { increment: by } }
          : field === 'outbound'
            ? { outbound: { increment: by } }
            : { deliveries: { increment: by } },
    });
  } catch (err) {
    logger.warn({ err, subscriberId, field, period }, 'usage: no se pudo actualizar el contador de uso');
  }
}

export interface UsageSnapshot {
  period: string;
  inbound: number;
  outbound: number;
  deliveries: number;
  messages: number;
  connections: number;
}

/** Uso del período + conexiones activas ruteadas al proyecto. */
export async function usageFor(subscriberId: string, period = usagePeriod()): Promise<UsageSnapshot> {
  const [counter, connections] = await Promise.all([
    prisma.usageCounter.findUnique({ where: { subscriberId_period: { subscriberId, period } } }),
    countConnections(subscriberId),
  ]);
  const inbound = counter?.inbound ?? 0;
  const outbound = counter?.outbound ?? 0;
  return {
    period,
    inbound,
    outbound,
    deliveries: counter?.deliveries ?? 0,
    messages: inbound + outbound,
    connections,
  };
}

/** Conexiones con Route activa hacia el proyecto. */
export async function countConnections(subscriberId: string): Promise<number> {
  return prisma.connection.count({ where: { routes: { some: { subscriberId, active: true } } } });
}
