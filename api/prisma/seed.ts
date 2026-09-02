/**
 * Seed: crea los suscriptores de la suite (TICKETS y AGENTS) con su API key y
 * webhook secret, y los imprime UNA vez. Idempotente: si ya existen, no toca
 * las keys (usar la consola o `--rotate` para rotarlas).
 *
 *   npm run db:seed
 *   TICKETS_WEBHOOK_URL=https://tickets.example.com/api/webhooks/channels \
 *   AGENTS_WEBHOOK_URL=https://agents.example.com/api/webhooks/channels npm run db:seed
 */
import { PrismaClient, type SubscriberKind } from '@prisma/client';

import { encrypt, newApiKey, newWebhookSecret } from '../src/shared/crypto';
import { newId } from '../src/shared/ids';

const prisma = new PrismaClient();

async function ensureSubscriber(kind: SubscriberKind, name: string, webhookUrl: string | undefined) {
  const existing = await prisma.subscriber.findFirst({ where: { kind } });
  if (existing) {
    if (webhookUrl && existing.webhookUrl !== webhookUrl) {
      await prisma.subscriber.update({ where: { id: existing.id }, data: { webhookUrl } });
    }
    console.log(`[seed] ${kind} ya existe (${existing.id}, key prefix chk_${existing.keyPrefix}_…)`);
    return;
  }
  const key = newApiKey();
  const secret = newWebhookSecret();
  const sub = await prisma.subscriber.create({
    data: { id: newId('sub'), kind, name, keyPrefix: key.prefix, keyHash: key.hash, webhookUrl: webhookUrl ?? null, webhookSecret: encrypt(secret) },
  });
  console.log(`\n[seed] ${kind} creado: ${sub.id}`);
  console.log(`  CHANNELS_API_KEY=${key.plaintext}`);
  console.log(`  CHANNELS_WEBHOOK_SECRET=${secret}`);
  console.log(`  (guardalos: no se vuelven a mostrar)\n`);
}

async function main() {
  await ensureSubscriber('TICKETS', 'Melonhelp Tickets', process.env.TICKETS_WEBHOOK_URL);
  await ensureSubscriber('AGENTS', 'Melonhelp Agents', process.env.AGENTS_WEBHOOK_URL);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
