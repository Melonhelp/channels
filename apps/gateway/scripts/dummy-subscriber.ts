/**
 * Suscriptor de prueba. Levanta un receptor de webhooks de Channels en :4299,
 * verifica la firma (Standard Webhooks y, si no viene, la legacy) y muestra lo
 * que llega.
 *
 *   npm run dummy
 *   CHANNELS_WEBHOOK_SECRET=whsec_… DUMMY_PORT=4299 npm run dummy
 *
 * Después registralo como webhookUrl del suscriptor:
 *   http://localhost:4299/webhooks/channels
 *
 * La verificación se reimplementa acá a propósito (no se importa shared/crypto)
 * para que el script no necesite el env del API — y para que sirva de ejemplo
 * copiable de cómo verificar del otro lado.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

import express from 'express';

const PORT = Number(process.env.DUMMY_PORT ?? 4299);
const SECRET = process.env.CHANNELS_WEBHOOK_SECRET ?? '';
const TOLERANCE_SEC = 300;

function equals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Bytes del secreto: `whsec_<base64>` se decodifica (spec Standard Webhooks). */
function secretBytes(secret: string): Buffer {
  return secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret, 'utf8');
}

/** Standard Webhooks: webhook-id / webhook-timestamp / webhook-signature. */
function verifyStandard(secret: string, body: string, req: express.Request): boolean {
  const id = req.header('webhook-id');
  const ts = Number(req.header('webhook-timestamp'));
  const header = req.header('webhook-signature');
  if (!id || !header || !Number.isFinite(ts)) return false;
  if (Math.abs(Date.now() / 1000 - ts) > TOLERANCE_SEC) return false;
  const expected = createHmac('sha256', secretBytes(secret)).update(`${id}.${ts}.${body}`).digest('base64');
  return header.split(' ').some((part) => {
    const [version, value] = part.split(',');
    return version === 'v1' && Boolean(value) && equals(value as string, expected);
  });
}

/** Contrato anterior: X-Channels-Signature: t=<unix>,v1=<hex>. */
function verifyLegacy(secret: string, body: string, header: string | undefined): boolean {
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
  return equals(sig, createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex'));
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
  const eventHeader = req.header('X-Channels-Event') ?? '?';
  const deliveryId = req.header('webhook-id') ?? req.header('X-Channels-Delivery') ?? '?';

  const standardOk = SECRET ? verifyStandard(SECRET, raw, req) : null;
  const legacyOk = SECRET ? verifyLegacy(SECRET, raw, req.header('X-Channels-Signature') ?? undefined) : null;
  const valid = SECRET ? Boolean(standardOk || legacyOk) : null;

  // Envelope Standard Webhooks: { id, type, timestamp, version, data }.
  const envelope = req.body as { id?: string; type?: string; version?: string; data?: Record<string, unknown> };
  const data = (envelope.data ?? {}) as Record<string, unknown>;
  const message = data.message as { text?: string; direction?: string } | undefined;
  const badge =
    valid === null ? 'sin secreto' : valid ? `firma OK (${standardOk ? 'standard' : ''}${legacyOk ? ' legacy' : ''})` : 'FIRMA INVÁLIDA';

  console.log(
    `\n[${new Date().toISOString()}] ${eventHeader} (${deliveryId}) — ${badge}\n` +
      `  type=${String(envelope.type)} version=${String(envelope.version)} connection=${JSON.stringify(data.connection ?? null)}\n` +
      `  customer=${JSON.stringify(data.customer ?? null)}\n` +
      (message ? `  message(${message.direction}): ${JSON.stringify(message.text)}\n` : '') +
      `  data: ${JSON.stringify(data).slice(0, 800)}`,
  );

  if (valid === false) {
    res.status(401).json({ error: 'invalid_signature' });
    return;
  }
  received.push({
    ...data,
    id: envelope.id,
    type: envelope.type,
    version: envelope.version,
    _signatureValid: valid,
    _standardSignature: standardOk,
    _legacySignature: legacyOk,
    _deliveryId: deliveryId,
    _receivedAt: new Date().toISOString(),
  });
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
