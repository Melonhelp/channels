import type { NextFunction, Request, Response } from 'express';
import type { Subscriber } from '@prisma/client';

import { sha256 } from '../shared/crypto';
import { prisma } from '../shared/prisma';

/**
 * Auth de suscriptores (rutas /v1): `Authorization: Bearer chk_<prefix>_<secret>`.
 * Solo se guarda el hash de la key. Adjunta `req.subscriber`.
 */
export async function requireSubscriber(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  const key = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined;
  if (!key || !key.startsWith('chk_')) {
    res.status(401).json({ error: 'unauthenticated' });
    return;
  }
  const sub = await prisma.subscriber.findUnique({ where: { keyHash: sha256(key) } });
  if (!sub || !sub.active) {
    res.status(401).json({ error: 'invalid_api_key' });
    return;
  }
  req.subscriber = sub;
  next();
}

export function subscriberOf(req: Request): Subscriber {
  if (!req.subscriber) throw new Error('subscriber_context_missing');
  return req.subscriber;
}
