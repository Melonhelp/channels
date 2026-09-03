import type { Subscriber } from '@prisma/client';

declare global {
  namespace Express {
    interface Request {
      /** Sesión SSO (consola): payload del JWT de accounts. */
      auth?: { sub?: string; email?: string; name?: string; [k: string]: unknown };
      /** Suscriptor autenticado por API key (rutas /v1). */
      subscriber?: Subscriber;
      rawBody?: Buffer;
    }
  }
}

export {};
