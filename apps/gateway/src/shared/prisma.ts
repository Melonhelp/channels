import path from 'node:path';

import { PrismaClient } from '@prisma/client';

/**
 * Cliente de Prisma. En producción es MySQL. Con un DATABASE_URL `file:` (lo
 * usa `pnpm demo`) carga el cliente generado para SQLite desde
 * `node_modules/.channels-sqlite-client`, que `scripts/demo.ts` genera a partir
 * del mismo schema. Los dos clientes comparten tipos y runtime.
 */
export const SQLITE_CLIENT_DIR = path.resolve(__dirname, '../../node_modules/.channels-sqlite-client');

function createClient(): PrismaClient {
  if ((process.env.DATABASE_URL ?? '').startsWith('file:')) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sqlite = require(SQLITE_CLIENT_DIR) as { PrismaClient: typeof PrismaClient };
    return new sqlite.PrismaClient();
  }
  return new PrismaClient();
}

export const prisma = createClient();
