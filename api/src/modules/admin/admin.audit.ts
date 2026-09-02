/** Toda mutación de la consola deja rastro (actor = email del SSO). */
import type { Prisma } from '@prisma/client';
import type { Request } from 'express';

import { logger } from '../../shared/logger';
import { prisma } from '../../shared/prisma';

export function actorOf(req: Request): string {
  return typeof req.auth?.email === 'string' ? req.auth.email : 'unknown';
}

export async function writeAudit(
  req: Request,
  action: string,
  target?: string | null,
  detail?: unknown,
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actor: actorOf(req),
        action,
        target: target ?? null,
        ...(detail !== undefined ? { detail: detail as Prisma.InputJsonValue } : {}),
      },
    });
  } catch (err) {
    // La auditoría nunca debe tumbar la operación que la generó.
    logger.error({ err, action, target }, 'admin: no se pudo escribir el AuditLog');
  }
}
