/**
 * Seed: crea un proyecto con su API key y webhook secret y los imprime UNA vez.
 * Idempotente: si el proyecto ya existe, no toca las keys (rotarlas desde la
 * consola).
 *
 *   npm run db:seed
 *   SEED_WEBHOOK_URL=https://app.example.com/webhooks/channels npm run db:seed
 *
 * Sin SEED_WEBHOOK_URL, el webhook apunta al suscriptor de prueba local
 * (`npm run dummy`, http://localhost:4299/webhooks/channels).
 */
import type { PrismaClient, Subscriber } from '@prisma/client';

import { encrypt, newApiKey, newWebhookSecret } from '../src/shared/crypto';
import { newId } from '../src/shared/ids';

export const DEFAULT_SEED_WEBHOOK_URL = 'http://localhost:4299/webhooks/channels';

export interface SeedResult {
  subscriber: Subscriber;
  /** Solo cuando el proyecto se creó en esta corrida. */
  apiKey?: string;
  webhookSecret?: string;
}

export async function seedProject(
  prisma: PrismaClient,
  opts: { name?: string; slug?: string; webhookUrl?: string } = {},
): Promise<SeedResult> {
  const slug = opts.slug ?? 'demo';
  const webhookUrl = opts.webhookUrl ?? DEFAULT_SEED_WEBHOOK_URL;
  const existing = await prisma.subscriber.findUnique({ where: { slug } });
  if (existing) {
    if (existing.webhookUrl !== webhookUrl) {
      const updated = await prisma.subscriber.update({ where: { id: existing.id }, data: { webhookUrl } });
      return { subscriber: updated };
    }
    return { subscriber: existing };
  }
  const key = newApiKey();
  const secret = newWebhookSecret();
  const subscriber = await prisma.subscriber.create({
    data: {
      id: newId('sub'),
      name: opts.name ?? 'Demo',
      slug,
      keyPrefix: key.prefix,
      keyHash: key.hash,
      webhookUrl,
      webhookSecret: encrypt(secret),
    },
  });
  return { subscriber, apiKey: key.plaintext, webhookSecret: secret };
}

async function main(): Promise<void> {
  const { prisma } = await import('../src/shared/prisma');
  try {
    const res = await seedProject(prisma, { webhookUrl: process.env.SEED_WEBHOOK_URL });
    if (!res.apiKey) {
      console.log(`[seed] el proyecto ya existe (${res.subscriber.id}, key chk_${res.subscriber.keyPrefix}_…)`);
      console.log(`  webhook: ${res.subscriber.webhookUrl}`);
      return;
    }
    console.log(`\n[seed] proyecto creado: ${res.subscriber.id}`);
    console.log(`  webhook: ${res.subscriber.webhookUrl}`);
    console.log(`  CHANNELS_API_KEY=${res.apiKey}`);
    console.log(`  CHANNELS_WEBHOOK_SECRET=${res.webhookSecret}`);
    console.log('  (guárdalos: no se vuelven a mostrar)\n');
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
