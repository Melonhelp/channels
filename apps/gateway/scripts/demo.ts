/**
 * `pnpm demo`: el gateway real corriendo sin Docker, MySQL ni Redis.
 *
 * Usa SQLite (un archivo en apps/gateway/.demo), la cola en memoria con el
 * worker en el mismo proceso y los proveedores simulados (FAKE_PROVIDERS=1).
 * Conecta una cuenta falsa por canal, manda el webhook crudo que mandaría cada
 * proveedor (Kapso, Instagram, Slack, Resend), firmado igual que en producción,
 * y muestra el evento normalizado que llega a tu webhook.
 *
 *   pnpm demo          # al final deja el gateway corriendo (Ctrl+C para salir)
 *   pnpm demo --once   # sale al terminar; código != 0 si algo falló
 */
import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const GW_DIR = path.resolve(__dirname, '..');
const DEMO_DIR = path.join(GW_DIR, '.demo');
const SCHEMA_SRC = path.join(GW_DIR, 'prisma', 'schema.prisma');
const SCHEMA_SQLITE = path.join(DEMO_DIR, 'schema.prisma');
const SCHEMA_HASH = path.join(DEMO_DIR, 'schema.sha256');
const DB_FILE = path.join(DEMO_DIR, 'demo.db');
const PORT = Number(process.env.DEMO_PORT ?? 4200);
const RECEIVER_PORT = Number(process.env.DEMO_RECEIVER_PORT ?? 4299);
const ONCE = process.argv.includes('--once');
const API = `http://localhost:${PORT}`;
const WEBHOOK_URL = `http://localhost:${RECEIVER_PORT}/webhooks/channels`;
const RETURN_URL = `http://localhost:${RECEIVER_PORT}/connected`;

// ── salida ──────────────────────────────────────────────────────────────────

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = paint('1');
const dim = paint('2');
const green = paint('32');
const red = paint('31');
const cyan = paint('36');

function step(msg: string): void {
  console.log(`${dim('·')} ${msg}`);
}

function indent(text: string, pad = '    '): string {
  return text
    .split('\n')
    .map((l) => pad + l)
    .join('\n');
}

function showJson(value: unknown): string {
  return indent(JSON.stringify(value, null, 2));
}

// ── SQLite ──────────────────────────────────────────────────────────────────

function prismaCli(args: string[], databaseUrl: string): void {
  const cli = require.resolve('prisma/build/index.js', { paths: [GW_DIR] });
  execFileSync(process.execPath, [cli, ...args], {
    cwd: GW_DIR,
    env: { ...process.env, DATABASE_URL: databaseUrl, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
    stdio: 'pipe',
  });
}

/** El schema de MySQL traducido a SQLite: cambia el provider y quita los @db.* */
function sqliteSchema(): string {
  const src = fs.readFileSync(SCHEMA_SRC, 'utf8');
  return src
    .replace(/provider\s*=\s*"mysql"/, 'provider = "sqlite"')
    .replace(/[ \t]@db\.\w+(\([^)]*\))?/g, '')
    .replace(
      /(generator\s+client\s*\{[^}]*?provider\s*=\s*"prisma-client-js")/,
      '$1\n  output   = "../node_modules/.channels-sqlite-client"',
    );
}

/**
 * El gateway importa enums y `Prisma` desde `@prisma/client` aunque use el
 * cliente de SQLite, así que el cliente por defecto también tiene que existir.
 * En un clon recién instalado nadie corrió `prisma generate` todavía.
 */
function ensureDefaultClient(databaseUrl: string): void {
  const clientPkg = path.dirname(require.resolve('@prisma/client/package.json', { paths: [GW_DIR] }));
  try {
    require.resolve('.prisma/client/default', { paths: [clientPkg] });
  } catch {
    step('generating the Prisma client (first run only)');
    prismaCli(['generate', '--schema', SCHEMA_SRC], databaseUrl);
  }
}

function prepareDatabase(databaseUrl: string): void {
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  ensureDefaultClient(databaseUrl);
  const schema = sqliteSchema();
  const hash = createHash('sha256').update(schema).digest('hex');
  const clientDir = path.join(GW_DIR, 'node_modules', '.channels-sqlite-client');
  const fresh = fs.existsSync(SCHEMA_HASH) && fs.readFileSync(SCHEMA_HASH, 'utf8') === hash && fs.existsSync(clientDir);
  fs.writeFileSync(SCHEMA_SQLITE, schema);
  if (!fresh) {
    step('generating the SQLite client (first run only)');
    prismaCli(['generate', '--schema', SCHEMA_SQLITE], databaseUrl);
    fs.writeFileSync(SCHEMA_HASH, hash);
  }
  // Base nueva en cada corrida: la demo siempre parte del mismo estado.
  for (const f of [DB_FILE, `${DB_FILE}-journal`]) fs.rmSync(f, { force: true });
  prismaCli(['db', 'push', '--schema', SCHEMA_SQLITE, '--skip-generate', '--accept-data-loss'], databaseUrl);
}

// ── receptor de webhooks (lo que sería tu aplicación) ───────────────────────

interface Received {
  event: Record<string, any>;
  signatureValid: boolean;
}

function startReceiver(secret: () => string, onEvent: (r: Received) => void): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.startsWith('/webhooks/channels')) {
      res.writeHead(req.url?.startsWith('/connected') ? 200 : 404, { 'content-type': 'text/plain' });
      res.end(req.url?.startsWith('/connected') ? 'Connected. You can close this tab.' : 'not found');
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const id = String(req.headers['webhook-id'] ?? '');
      const ts = String(req.headers['webhook-timestamp'] ?? '');
      const header = String(req.headers['webhook-signature'] ?? '');
      const s = secret();
      const key = s.startsWith('whsec_') ? Buffer.from(s.slice(6), 'base64') : Buffer.from(s, 'utf8');
      const expected = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
      const signatureValid = header.split(' ').some((p) => p === `v1,${expected}`);
      res.writeHead(signatureValid ? 200 : 401).end();
      try {
        onEvent({ event: JSON.parse(body), signatureValid });
      } catch {
        /* cuerpo no JSON: se ignora */
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(RECEIVER_PORT, () => resolve(server));
  });
}

// ── helpers HTTP ────────────────────────────────────────────────────────────

let apiKey = '';

async function api(method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${API}${p}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

/** Sigue el onboarding hospedado (fake) hasta volver al returnUrl. */
async function follow(url: string): Promise<string> {
  let current = url;
  for (let i = 0; i < 10; i += 1) {
    if (current.startsWith(RETURN_URL)) return current;
    const res = await fetch(current, { redirect: 'manual' });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString();
      continue;
    }
    // Página de Instagram: un botón que lleva al authorize.
    const html = await res.text();
    const href = html.match(/href="([^"]*\/oauth\/instagram\/authorize\/[^"]+)"/)?.[1];
    if (!href) return current;
    current = new URL(href.replace(/&amp;/g, '&'), current).toString();
  }
  return current;
}

async function connect(channel: 'whatsapp' | 'instagram' | 'slack', ref: string): Promise<{ id: string; externalId: string }> {
  const link = await api('POST', `/v1/${channel}/setup-links`, { tenantRef: ref, tenantName: 'Acme Inc', returnUrl: RETURN_URL });
  if (link.status !== 201) throw new Error(`setup link ${channel}: ${link.status} ${JSON.stringify(link.json)}`);
  const back = await follow(link.json.url);
  const connectionId = new URL(back).searchParams.get('connectionId');
  if (!connectionId) throw new Error(`onboarding ${channel} did not return a connectionId (${back})`);
  const conn = (await api('GET', `/v1/connections/${connectionId}`)).json?.connection;
  return { id: connectionId, externalId: conn.externalId };
}

const hmacHex = (secret: string, data: string) => createHmac('sha256', secret).update(data).digest('hex');

// ── main ────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log(`\n${bold('Melonhelp Channels demo')} ${dim('· SQLite · in-memory queue · fake providers')}\n`);

  const databaseUrl = `file:${DB_FILE.replace(/\\/g, '/')}?connection_limit=1`;
  prepareDatabase(databaseUrl);

  Object.assign(process.env, {
    NODE_ENV: 'development',
    DATABASE_URL: databaseUrl,
    QUEUE_DRIVER: 'memory',
    WORKER_INLINE: '1',
    FAKE_PROVIDERS: '1',
    AUTH_MODE: 'dev',
    // La base de la demo se borra en cada corrida: no hay instalación que contar.
    CHANNELS_TELEMETRY: '0',
    PORT: String(PORT),
    PUBLIC_URL: API,
    MEDIA_DIR: path.join(DEMO_DIR, 'media'),
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'silent',
  });

  const { FAKE_PROVIDER_DEFAULTS, loadEnv } = await import('../src/config/env');
  const { createApp } = await import('../src/server');
  const { startWorkers, stopWorkers } = await import('../src/worker');
  const { prisma } = await import('../src/shared/prisma');
  const { seedProject } = await import('../prisma/seed');
  const env = loadEnv();

  const seeded = await seedProject(prisma, { webhookUrl: WEBHOOK_URL });
  apiKey = seeded.apiKey ?? '';
  const webhookSecret = seeded.webhookSecret ?? '';

  const received: Received[] = [];
  let live = false;
  const receiver = await startReceiver(
    () => webhookSecret,
    (r) => {
      received.push(r);
      if (live) {
        const e = r.event;
        console.log(`${cyan('→')} ${bold(String(e.type))} ${dim(JSON.stringify(e.data ?? e).slice(0, 160))}`);
      }
    },
  );
  const server = await new Promise<http.Server>((resolve) => {
    const s = createApp().listen(PORT, () => resolve(s));
  });
  await startWorkers();
  step(`gateway on ${API}, your webhook on ${WEBHOOK_URL}`);

  async function waitFor(pred: (e: Record<string, any>) => boolean, ms = 8000): Promise<Received | undefined> {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const hit = received.find((r) => pred(r.event));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 150));
    }
    return undefined;
  }

  let failures = 0;
  async function scenario(title: string, providerPath: string, raw: unknown, send: () => Promise<number>, match: (e: Record<string, any>) => boolean): Promise<void> {
    console.log(`\n${bold(title)}`);
    console.log(dim(`  what the provider sends  ·  POST ${providerPath}`));
    console.log(showJson(raw));
    const status = await send();
    const got = status === 200 ? await waitFor(match) : undefined;
    if (!got) {
      failures += 1;
      console.log(red(`  ✗ no event reached your webhook (provider webhook answered ${status})`));
      return;
    }
    const sig = got.signatureValid ? green('signature verified') : red('bad signature');
    console.log(dim('  what your webhook receives  ·  ') + sig);
    console.log(showJson(got.event));
  }

  const secrets = { ...FAKE_PROVIDER_DEFAULTS, ...env };
  const now = () => Math.floor(Date.now() / 1000);

  step('connecting one fake account per channel through the hosted onboarding');
  const wa = await connect('whatsapp', 'acme');
  const ig = await connect('instagram', 'acme');
  const sl = await connect('slack', 'acme');
  const em = await api('POST', '/v1/email/addresses', { tenantRef: 'acme', tenantName: 'Acme Inc' });
  const address: string = em.json?.connection?.externalId;
  const emailConnId: string = em.json?.connection?.id;

  // WhatsApp (Kapso)
  const waRaw = {
    phone_number_id: wa.externalId,
    conversation: { phone_number: '+56 9 1111 1111', contact_name: 'Ana' },
    message: {
      id: 'wamid.demo.1',
      type: 'text',
      timestamp: String(now()),
      text: { body: 'Hi! Is my order on its way?' },
      kapso: { direction: 'inbound', origin: 'cloud_api', phone_number_id: wa.externalId },
    },
  };
  await scenario(
    'WhatsApp (Kapso Cloud API)',
    '/webhooks/kapso',
    waRaw,
    async () => {
      const body = JSON.stringify(waRaw);
      const r = await fetch(`${API}/webhooks/kapso`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': hmacHex(secrets.KAPSO_WEBHOOK_SECRET!, body) },
        body,
      });
      return r.status;
    },
    (e) => e.type === 'message.received' && e.data?.connection?.id === wa.id,
  );

  // Instagram
  const igRaw = {
    object: 'instagram',
    entry: [{ id: ig.externalId, time: Date.now(), changes: [{ field: 'messages', value: { sender: { id: '9001' }, recipient: { id: ig.externalId }, timestamp: Date.now(), message: { mid: 'mid.demo.1', text: 'Do you ship to Santiago?' } } }] }],
  };
  await scenario(
    'Instagram DM',
    '/webhooks/instagram',
    igRaw,
    async () => {
      const body = JSON.stringify(igRaw);
      const r = await fetch(`${API}/webhooks/instagram`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${hmacHex(secrets.INSTAGRAM_APP_SECRET!, body)}` },
        body,
      });
      return r.status;
    },
    (e) => e.type === 'message.received' && e.data?.connection?.id === ig.id,
  );

  // Slack
  const ts = String(now());
  const slRaw = { type: 'event_callback', team_id: sl.externalId, event_id: 'EvDemo1', event: { type: 'message', channel: 'C123', user: 'U777', text: 'Can someone check ticket 42?', ts: `${ts}.000100` } };
  await scenario(
    'Slack',
    '/webhooks/slack/events',
    slRaw,
    async () => {
      const body = JSON.stringify(slRaw);
      const r = await fetch(`${API}/webhooks/slack/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': ts, 'x-slack-signature': `v0=${hmacHex(secrets.SLACK_SIGNING_SECRET!, `v0:${ts}:${body}`)}` },
        body,
      });
      return r.status;
    },
    (e) => e.type === 'message.received' && e.data?.connection?.id === sl.id,
  );

  // Email (Resend, firmado con Svix)
  const emRaw = {
    type: 'email.received',
    data: { email_id: 'em_demo_1', email: { from: 'Ana <ana@example.com>', to: [address], subject: 'Invoice question', text: 'Hi, I was charged twice this month.', message_id: '<demo1@example.com>', headers: { from: 'Ana <ana@example.com>' } } },
  };
  await scenario(
    'Email (Resend inbound)',
    '/webhooks/email/resend',
    emRaw,
    async () => {
      const body = JSON.stringify(emRaw);
      const svixKey = Buffer.from(secrets.RESEND_WEBHOOK_SECRET!.replace(/^whsec_/, ''), 'base64');
      const svixId = 'msg_demo';
      const svixTs = String(now());
      const sig = createHmac('sha256', svixKey).update(`${svixId}.${svixTs}.${body}`).digest('base64');
      const r = await fetch(`${API}/webhooks/email/resend`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'svix-id': svixId, 'svix-timestamp': svixTs, 'svix-signature': `v1,${sig}` },
        body,
      });
      return r.status;
    },
    (e) => e.type === 'message.received' && e.data?.connection?.id === emailConnId,
  );

  // Respuesta por la API, igual para cualquier canal.
  console.log(`\n${bold('Reply through the API')} ${dim('· same call for every channel')}`);
  const reply = await api('POST', '/v1/messages', { connectionId: wa.id, to: '56911111111', text: 'Yes! It ships today.' });
  console.log(dim(`  POST /v1/messages → ${reply.status}`));
  console.log(showJson(reply.json));
  const statusEv = await waitFor((e) => e.type === 'message.status' && e.data?.delivery?.outboundMessageId === reply.json?.id);
  if (statusEv) console.log(dim('  then your webhook receives ') + bold('message.status') + dim(` (${statusEv.event.data?.delivery?.status})`));

  console.log(`\n${failures ? red(`${failures} step(s) failed`) : green('All four channels arrived as the same event shape.')}\n`);

  if (ONCE) {
    await stopWorkers();
    await new Promise((r) => server.close(r));
    await new Promise((r) => receiver.close(r));
    await prisma.$disconnect();
    process.exit(failures ? 1 : 0);
  }

  console.log(`${bold('The gateway keeps running.')} New events will show up here.\n`);
  console.log(`  API            ${API}`);
  console.log(`  API key        ${apiKey}`);
  console.log(`  Webhook secret ${webhookSecret}`);
  console.log(`\n  ${dim('# try it')}`);
  console.log(`  curl -s ${API}/v1/me -H "authorization: Bearer ${apiKey}"`);
  console.log(`  curl -s -X POST ${API}/v1/messages -H "authorization: Bearer ${apiKey}" \\`);
  console.log(`    -H "content-type: application/json" -d '{"connectionId":"${sl.id}","to":"C123","text":"On it"}'`);
  console.log(`\n  ${dim('Ctrl+C to stop. The database lives in apps/gateway/.demo and is reset on every run.')}\n`);
  live = true;

  const shutdown = async () => {
    await stopWorkers().catch(() => undefined);
    server.close();
    receiver.close();
    await prisma.$disconnect().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

main().catch((err: unknown) => {
  console.error(red(`\ndemo failed: ${err instanceof Error ? err.message : String(err)}`));
  if (err instanceof Error && err.stack) console.error(dim(err.stack));
  process.exit(1);
});
