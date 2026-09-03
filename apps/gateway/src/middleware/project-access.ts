/**
 * Acceso a la consola de UN proyecto (`/admin/projects/:id/*`).
 *
 * Dos caminos: superadmin de plataforma (PLATFORM_ADMIN_EMAILS) o miembro del
 * proyecto (SubscriberMember, identidad del SSO). El rol del miembro se guarda
 * en `req.projectRole` para los endpoints que exigen OWNER/ADMIN.
 */
import type { MemberRole } from '@prisma/client';
import type { NextFunction, Request, Response } from 'express';

import { AppError } from '../shared/errors';
import { prisma } from '../shared/prisma';

import { isPlatformAdmin } from './platform-admin';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Rol en el proyecto de `/admin/projects/:id` (SUPERADMIN si es de plataforma). */
      projectRole?: MemberRole | 'SUPERADMIN';
      projectId?: string;
    }
  }
}

export const WRITE_ROLES: (MemberRole | 'SUPERADMIN')[] = ['SUPERADMIN', 'OWNER', 'ADMIN'];

/** Proyectos donde el usuario logueado es miembro. */
export async function projectsOf(req: Request): Promise<{ id: string; name: string; role: MemberRole }[]> {
  const email = typeof req.auth?.email === 'string' ? req.auth.email.toLowerCase() : null;
  const sub = typeof req.auth?.sub === 'string' ? req.auth.sub : null;
  if (!email && !sub) return [];
  const members = await prisma.subscriberMember.findMany({
    where: { OR: [...(email ? [{ email }] : []), ...(sub ? [{ userId: sub }] : [])] },
    include: { subscriber: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' },
  });
  return members.map((m) => ({ id: m.subscriberId, name: m.subscriber.name, role: m.role }));
}

/** Middleware: exige superadmin o membresía en `:id`. */
export async function requireProjectAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  const id = req.params.id ?? '';
  const exists = await prisma.subscriber.findUnique({ where: { id }, select: { id: true } });
  if (!exists) {
    res.status(404).json({ error: 'project_not_found' });
    return;
  }
  req.projectId = id;

  if (isPlatformAdmin(req)) {
    req.projectRole = 'SUPERADMIN';
    next();
    return;
  }

  const email = typeof req.auth?.email === 'string' ? req.auth.email.toLowerCase() : null;
  const sub = typeof req.auth?.sub === 'string' ? req.auth.sub : null;
  const member =
    email || sub
      ? await prisma.subscriberMember.findFirst({
          where: { subscriberId: id, OR: [...(email ? [{ email }] : []), ...(sub ? [{ userId: sub }] : [])] },
        })
      : null;
  if (!member) {
    // 404 y no 403: no se filtra la existencia de proyectos ajenos.
    res.status(404).json({ error: 'project_not_found' });
    return;
  }
  req.projectRole = member.role;
  next();
}

/** Guard para acciones de escritura (miembros OWNER/ADMIN o superadmin). */
export function requireProjectWrite(req: Request, _res: Response, next: NextFunction): void {
  if (!req.projectRole || !WRITE_ROLES.includes(req.projectRole)) {
    throw new AppError('FORBIDDEN', 'project_admin_required');
  }
  next();
}
