import type { NextFunction, Request, RequestHandler, Response } from 'express';

export type AsyncHandler = (req: Request, res: Response) => Promise<void> | void;

/** Envuelve un handler async para que sus errores caigan al error middleware. */
export function wrap(fn: AsyncHandler): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

/** Body crudo (Buffer) capturado por el verify de express.json — HMAC de webhooks. */
export function rawBodyOf(req: Request): Buffer | undefined {
  return (req as Request & { rawBody?: Buffer }).rawBody;
}

export function queryString(req: Request, name: string): string | undefined {
  const v = req.query[name];
  return typeof v === 'string' ? v : undefined;
}

/** Paginación simple ?limit=&cursor= (cursor = id del último item). */
export function pagination(req: Request, defaultLimit = 50, max = 200): { limit: number; cursor?: string } {
  const raw = Number(queryString(req, 'limit'));
  const limit = Number.isFinite(raw) && raw > 0 ? Math.min(raw, max) : defaultLimit;
  return { limit, cursor: queryString(req, 'cursor') };
}
