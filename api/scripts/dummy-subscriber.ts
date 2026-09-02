/**
 * Suscriptor de prueba. Levanta un receptor de webhooks de Channels en :4299,
 * verifica la firma y muestra lo que llega.
 *
 *   npm run dummy
 *   CHANNELS_WEBHOOK_SECRET=whsec_… DUMMY_PORT=4299 npm run dummy
 *
 * Después registralo como webhookUrl del suscriptor:
 *   http://localhost:4299/webhooks/channels
 *
 * La verificación de firma se reimplementa acá a propósito (no se importa
 * shared/crypto) para que el script no necesite el env del API.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import express from 'express';

const PORT = Number(process.env.DUMMY_PORT ?? 4299);
const SECRET = process.env.CHANNELS_WEBHOOK_SECRET ?? '';
const TOLERANCE_SEC = 300;

/** Misma firma que shared/crypto.signDelivery: `t=<unix>,v1=<hex>`. */
function verifySignature(secret: string, body: string, header: string | undefined): boolean {
  if (!header) return false;
  const parts: Record<string, string> = {};
  for (const p of header.split(',')) {
    const i = p.indexOf('=');
    if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  const ts = Number(parts.t);
  const sig = parts.v1;
  if (!Number.isFinite(ts) || !sig) return false;
  if (Math.abs(Date.now() / 1000 - ts) > TOLERANCE_SEC) return false;
  const expected = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const app = express();
app.use(
  express.json({
    limit: '5mb',
    verify: (req, _res, buf) => {
      (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
    },
  }),
);

app.post('/webhooks/channels', (req, res) => {
  const raw = (req as express.Request & { rawBody?: Buffer }).rawBody?.toString('utf8') ?? '';
  const header = req.header('X-Channels-Signature') ?? undefined;
  const eventHeader = req.header('X-Channels-Event') ?? '?';
  const deliveryId = req.header('X-Channels-Delivery') ?? '?';

  const valid = SECRET ? verifySignature(SECRET, raw, header) : null;
  const body = req.body as Record<string, unknown>;
  const message = body.message as { text?: string; direction?: string } | undefined;
  const badge = valid === null ? 'sin secreto' : valid ? 'firma OK' : 'FIRMA INVÁLIDA';

  console.log(
    `\n[${new Date().toISOString()}] ${eventHeader} (${deliveryId}) — ${badge}\n` +
      `  type=${String(body.type)} connection=${JSON.stringify(body.connection ?? null)}\n` +
      (message ? `  message(${message.direction}): ${JSON.stringify(message.text)}\n` : '') +
      `  payload: ${JSON.stringify(body).slice(0, 800)}`,
  );

  if (valid === false) {
    res.status(401).json({ error: 'invalid_signature' });
    return;
  }
  received.push({ ...body, _signatureValid: valid, _deliveryId: deliveryId, _receivedAt: new Date().toISOString() });
  if (received.length > 500) received.shift();
  res.json({ ok: true });
});

/** Eventos recibidos (últimos 500) — lo consume scripts/e2e-local.ts. */
const received: Record<string, unknown>[] = [];
app.get('/events', (_req, res) => {
  res.json(received);
});
app.delete('/events', (_req, res) => {
  received.length = 0;
  res.json({ ok: true });
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'dummy-subscriber' });
});

app.listen(PORT, () => {
  console.log(`dummy-subscriber escuchando en http://localhost:${PORT}/webhooks/channels`);
  if (!SECRET) console.log('  (sin CHANNELS_WEBHOOK_SECRET: no se verifica la firma)');
});
