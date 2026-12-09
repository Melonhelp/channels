/**
 * E2E local contra el API corriendo con FAKE_PROVIDERS=1 (sin cuentas reales).
 *
 *   # terminal 1: npm run dev            (WORKER_INLINE=1, QUEUE_DRIVER=memory)
 *   # terminal 2: CHANNELS_WEBHOOK_SECRET=<secret del suscriptor> npm run dummy
 *   # terminal 3: CHANNELS_API_KEY=<key del suscriptor> npm run e2e
 *
 * Recorre: onboarding hospedado de WhatsApp/Instagram/Slack, alta de email,
 * webhooks entrantes firmados (Kapso, Instagram, Slack, Resend), entrega al
 * suscriptor (dummy en :4299), envío saliente, ventana de 24h, echoes y consola
 * admin. Imprime PASS/FAIL por paso y sale con código != 0 si algo falla.
 */
import { createHmac } from 'node:crypto';

import { FAKE_PROVIDER_DEFAULTS as FAKE } from '../src/config/env';

const API = process.env.API_URL ?? process.env.PUBLIC_URL ?? 'http://localhost:4200';
const KEY = process.env.CHANNELS_API_KEY ?? '';
const DUMMY = process.env.DUMMY_URL ?? 'http://localhost:4299';
const TENANT_REF = `e2e_${Date.now().toString(36)}`;

let failures = 0;
function pass(msg: string): void {
  console.log(`  PASS  ${msg}`);
}
function fail(msg: string, detail?: unknown): void {
  failures += 1;
  console.log(`  FAIL  ${msg}`, detail !== undefined ? JSON.stringify(detail).slice(0, 400) : '');
}
function check(cond: unknown, msg: string, detail?: unknown): void {
  if (cond) pass(msg);
  else fail(msg, detail);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api<T = any>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<{ status: number; json: T }> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}`, ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = text;
  }
  return { status: res.status, json };
}

async function admin<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${API}/admin${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => undefined)) as T };
}

/** Sigue redirects a mano (para observar la cadena del onboarding). */
async function follow(url: string, max = 8): Promise<{ finalUrl: string; status: number; body: string; chain: string[] }> {
  const chain: string[] = [];
  let current = url;
  for (let i = 0; i < max; i += 1) {
    chain.push(current);
    const res = await fetch(current, { redirect: 'manual' });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      const next = new URL(loc, current).toString();
      if (!next.startsWith(API) && !next.startsWith('http://localhost:4200')) {
        return { finalUrl: next, status: res.status, body: '', chain };
      }
      current = next;
      continue;
    }
    return { finalUrl: current, status: res.status, body: await res.text(), chain };
  }
  return { finalUrl: current, status: 0, body: '', chain };
}

async function dummyEvents(): Promise<any[]> {
  const res = await fetch(`${DUMMY}/events`).catch(() => null);
  if (!res || !res.ok) return [];
  return (await res.json()) as any[];
}

async function waitForEvent(pred: (e: any) => boolean, ms = 6000): Promise<any | undefined> {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const evs = await dummyEvents();
    const hit = evs.find(pred);
    if (hit) return hit;
    await sleep(300);
  }
  return undefined;
}

function hmacHex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

async function postWebhook(path: string, body: unknown, headers: Record<string, string>): Promise<number> {
  const res = await fetch(`${API}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return res.status;
}

// ─────────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (!KEY) throw new Error('CHANNELS_API_KEY requerido');
  console.log(`E2E contra ${API} · tenantRef=${TENANT_REF}`);

  const dummyUp = await fetch(`${DUMMY}/events`).then((r) => r.ok).catch(() => false);
  if (!dummyUp) console.log('  WARN  dummy subscriber no responde en /events: los checks de entrega fallarán');

  // Si una corrida anterior dejó el webhook auto-pausado (dummy caído), lo reanudamos
  // antes de empezar: resume al arrancar es idempotente.
  await api('POST', '/v1/webhook/resume');
  await sleep(500);

  // 0. /v1/me — proyecto y uso (contrato v1)
  const me = await api('GET', '/v1/me');
  check(me.status === 200 && me.json?.project?.id, '/v1/me autentica y devuelve el proyecto', me.json);
  check(
    me.json?.usage?.period,
    '/v1/me trae el uso del período',
    me.json,
  );
  const PROJECT_ID: string = me.json?.project?.id ?? '';

  // ── 1. WhatsApp (Kapso) — onboarding hospedado fake ──────────────────────
  console.log('\n[WhatsApp / Kapso]');
  const wa = await api('POST', '/v1/whatsapp/setup-links', { tenantRef: TENANT_REF, tenantName: 'E2E Tenant', returnUrl: 'https://app.example.com/channels/whatsapp?kapso=connected' });
  check(wa.status === 201 && wa.json?.url, 'setup-link creado', wa.json);
  const waFlow = await follow(wa.json.url);
  check(waFlow.finalUrl.includes('channels=connected') && waFlow.finalUrl.includes('connectionId='), 'onboarding completo → returnUrl con connectionId', waFlow);
  const waConnId = new URL(waFlow.finalUrl).searchParams.get('connectionId') ?? '';
  const waConn = (await api('GET', `/v1/connections/${waConnId}`)).json?.connection;
  check(waConn?.id === waConnId && waConn.status === 'ACTIVE' && waConn.channel === 'whatsapp', 'conexión ACTIVE y visible para el suscriptor', waConn);
  const pnid: string = waConn?.externalId;

  // webhook Kapso firmado
  const kapsoSecret = process.env.KAPSO_WEBHOOK_SECRET || FAKE.KAPSO_WEBHOOK_SECRET;
  const inboundEv = {
    phone_number_id: pnid,
    conversation: { phone_number: '+56 9 1111 1111', contact_name: 'Cliente E2E' },
    message: { id: 'wamid.e2e.1', type: 'text', timestamp: String(Math.floor(Date.now() / 1000)), text: { body: 'hola desde whatsapp' }, kapso: { direction: 'inbound', origin: 'cloud_api', phone_number_id: pnid } },
  };
  const body1 = JSON.stringify(inboundEv);
  const st1 = await fetch(`${API}/webhooks/kapso`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': hmacHex(kapsoSecret, body1) }, body: body1 }).then((r) => r.status);
  check(st1 === 200, 'webhook Kapso aceptado (200)', st1);
  const bad = await fetch(`${API}/webhooks/kapso`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': 'deadbeef' }, body: body1 }).then((r) => r.status);
  check(bad === 401, 'webhook Kapso con firma inválida → 401', bad);
  const ev1 = await waitForEvent((e) => e.type === 'message.received' && e.connection?.id === waConnId && e.message?.text === 'hola desde whatsapp');
  check(ev1, 'evento message.received entregado al suscriptor (firmado)', await dummyEvents());
  check(ev1?.customer?.ref === TENANT_REF && ev1?.contact?.peerId === '56911111111' && ev1?.window?.open === true, 'evento trae customer.ref, contact.peerId (dígitos) y window abierta', ev1);
  check(ev1?.version === 'v1' && ev1?._standardSignature === true && ev1?._legacySignature === true, 'envelope v1 firmado con Standard Webhooks (y legacy en paralelo)', { version: ev1?.version, std: ev1?._standardSignature, legacy: ev1?._legacySignature });
  check(ev1?.window?.state === 'open' && 'humanAgentExpiresAt' in (ev1?.window ?? {}), 'window trae state + humanAgentExpiresAt', ev1?.window);
  // idempotencia
  await fetch(`${API}/webhooks/kapso`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': hmacHex(kapsoSecret, body1) }, body: body1 });
  await sleep(1500);
  const dupCount = (await dummyEvents()).filter((e) => e.message?.providerMessageId === 'wamid.e2e.1').length;
  check(dupCount === 1, 'webhook repetido no duplica la entrega (idempotencia)', dupCount);

  // saliente dentro de ventana
  const out = await api('POST', '/v1/messages', { connectionId: waConnId, to: '56911111111', text: 'respuesta del agente' });
  check(out.status === 202 && out.json?.id, 'POST /v1/messages → 202 QUEUED', out.json);
  await sleep(1500);
  const outState = (await api('GET', `/v1/messages/${out.json.id}`)).json;
  check(outState?.status === 'SENT' && String(outState?.providerMessageId ?? '').startsWith('fake_'), 'envío procesado por el worker → SENT con providerMessageId', outState);
  const stEv = await waitForEvent((e) => e.type === 'message.status' && e.delivery?.outboundMessageId === out.json.id);
  check(stEv?.delivery?.status === 'sent', 'evento message.status (sent) entregado', stEv);

  // ventana cerrada
  const closed = await api('POST', '/v1/messages', { connectionId: waConnId, to: '56922222222', text: 'sin ventana' });
  check(closed.status === 422 && closed.json?.error === 'window_expired', 'texto a un contacto sin ventana → 422 window_expired', closed.json);
  const tpl = await api('POST', '/v1/messages', { connectionId: waConnId, to: '56922222222', template: { name: 'ticket_creado', language: 'es' } });
  check(tpl.status === 202, 'template fuera de ventana → 202', tpl.json);

  // echo: propio (descartado) vs humano (entregado como message.echo)
  const mkSent = (id: string, text: string) => ({ phone_number_id: pnid, message: { id, type: 'text', to: '56911111111', timestamp: String(Math.floor(Date.now() / 1000)), text: { body: text }, kapso: { direction: 'outbound', origin: 'smb_message_echo', phone_number_id: pnid } } });
  for (const ev of [mkSent(outState.providerMessageId, 'respuesta del agente'), mkSent('wamid.human.1', 'respuesta tecleada en el teléfono')]) {
    const b = JSON.stringify(ev);
    await fetch(`${API}/webhooks/kapso`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-event': 'whatsapp.message.sent', 'x-webhook-signature': hmacHex(kapsoSecret, b) }, body: b });
  }
  const echoEv = await waitForEvent((e) => e.type === 'message.echo' && e.message?.providerMessageId === 'wamid.human.1', 9000);
  check(echoEv, 'echo humano (WhatsApp Web) entregado como message.echo', await dummyEvents());
  const ownEcho = (await dummyEvents()).find((e) => e.type === 'message.echo' && e.message?.providerMessageId === outState.providerMessageId);
  check(!ownEcho, 'echo de nuestro propio envío descartado', ownEcho);

  // media entrante → MediaRef + descarga
  const mediaEv = { phone_number_id: pnid, conversation: { phone_number: '+56911111111' }, message: { id: 'wamid.e2e.media', type: 'image', timestamp: String(Math.floor(Date.now() / 1000)), image: { id: 'media_1', mime_type: 'image/jpeg', caption: 'foto' }, kapso: { direction: 'inbound', phone_number_id: pnid } } };
  const bm = JSON.stringify(mediaEv);
  await fetch(`${API}/webhooks/kapso`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': hmacHex(kapsoSecret, bm) }, body: bm });
  const mEv = await waitForEvent((e) => e.message?.providerMessageId === 'wamid.e2e.media');
  check(mEv?.message?.media?.[0]?.url?.includes('/v1/media/'), 'adjunto entrante → media[].url', mEv?.message);
  if (mEv?.message?.media?.[0]?.url) {
    const mr = await fetch(mEv.message.media[0].url, { headers: { authorization: `Bearer ${KEY}` } });
    check(mr.status === 200, 'GET /v1/media/:id devuelve el adjunto (fake)', mr.status);
    const mr401 = await fetch(mEv.message.media[0].url);
    check(mr401.status === 401, 'GET /v1/media/:id sin API key → 401', mr401.status);
  }

  // listados
  const contacts = (await api('GET', `/v1/connections/${waConnId}/contacts`)).json;
  check(Array.isArray(contacts?.contacts) && contacts.contacts.length >= 2, 'GET contacts lista los peers', contacts);
  const msgs = (await api('GET', `/v1/connections/${waConnId}/messages?peerId=56911111111`)).json;
  check(Array.isArray(msgs?.messages) && msgs.messages.some((m: any) => m.direction === 'outbound') && msgs.messages.some((m: any) => m.direction === 'inbound'), 'GET messages mezcla inbound/outbound', msgs);
  const events = (await api('GET', '/v1/events?limit=50')).json;
  check(Array.isArray(events?.events) && events.events.some((e: any) => e.status === 'DELIVERED'), 'GET /v1/events muestra entregas DELIVERED', events);
  const tpls = (await api('GET', `/v1/whatsapp/connections/${waConnId}/templates`)).json;
  check(tpls.status !== 404 && tpls, 'templates del WABA (fake)', tpls);

  // ── 2. Instagram ─────────────────────────────────────────────────────────
  console.log('\n[Instagram]');
  const ig = await api('POST', '/v1/instagram/setup-links', { tenantRef: TENANT_REF, tenantName: 'E2E Tenant', returnUrl: 'https://app.example.com/channels/instagram?instagram=connected' });
  check(ig.status === 201 && ig.json?.url, 'setup-link IG creado', ig.json);
  const igPage = await fetch(ig.json.url);
  const igHtml = await igPage.text();
  check(igPage.status === 200 && /instagram/i.test(igHtml) && /authorize/.test(igHtml), 'página hospedada de conexión IG renderiza con botón de autorizar');
  const authHref = igHtml.match(/href="([^"]*\/oauth\/instagram\/authorize\/[^"]+)"/)?.[1];
  check(authHref, 'la página linkea a /oauth/instagram/authorize/:token', igHtml.slice(0, 300));
  const igFlow = await follow(authHref!.startsWith('http') ? authHref! : `${API}${authHref}`);
  check(igFlow.finalUrl.includes('channels=connected'), 'OAuth fake → callback → returnUrl connected', igFlow);
  const igConnId = new URL(igFlow.finalUrl).searchParams.get('connectionId') ?? '';
  const igAcc = (await api('GET', `/v1/instagram/accounts/${igConnId}`)).json;
  check(igAcc?.account?.status === 'ACTIVE' && igAcc.account.channel === 'instagram', 'cuenta IG ACTIVE', igAcc);
  const igUserId: string = igAcc?.account?.externalId;
  const igSecret = process.env.INSTAGRAM_APP_SECRET || FAKE.INSTAGRAM_APP_SECRET;
  const igBody = JSON.stringify({ object: 'instagram', entry: [{ id: igUserId, time: Date.now(), changes: [{ field: 'messages', value: { sender: { id: '9001' }, recipient: { id: igUserId }, timestamp: Date.now(), message: { mid: 'mid.e2e.1', text: 'hola por instagram' } } }] }] });
  const igSt = await fetch(`${API}/webhooks/instagram`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${hmacHex(igSecret, igBody)}` }, body: igBody }).then((r) => r.status);
  check(igSt === 200, 'webhook IG firmado aceptado', igSt);
  const verify = await fetch(`${API}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN || FAKE.INSTAGRAM_WEBHOOK_VERIFY_TOKEN)}&hub.challenge=abc123`);
  check(verify.status === 200 && (await verify.text()) === 'abc123', 'GET verify de Meta devuelve el challenge');
  const igEv = await waitForEvent((e) => e.connection?.id === igConnId && e.type === 'message.received');
  check(igEv?.message?.text === 'hola por instagram' && igEv?.contact?.name, 'DM IG entregado con perfil del peer', igEv);
  const igOut = await api('POST', `/v1/instagram/accounts/${igConnId}/messages`, { to: '9001', text: 'respuesta IG', humanAgent: true });
  check(igOut.status === 202, 'POST /v1/instagram/accounts/:id/messages → 202', igOut.json);
  await sleep(1200);
  const igCt = (await api('GET', `/v1/instagram/accounts/${igConnId}/contacts/9001`)).json;
  check(igCt?.window?.open === true && igCt?.contact?.humanAgentUntil, 'HUMAN_AGENT extiende la ventana (humanAgentUntil)', igCt);
  const igClosed = await api('POST', '/v1/messages', { connectionId: igConnId, to: '9999', text: 'x' });
  check(igClosed.status === 422, 'IG sin ventana → 422 (no hay templates)', igClosed.json);

  // ── 3. Slack ─────────────────────────────────────────────────────────────
  console.log('\n[Slack]');
  const sl = await api('POST', '/v1/slack/setup-links', { tenantRef: TENANT_REF, tenantName: 'E2E Tenant', returnUrl: 'https://app.example.com/channels?connected=SLACK' });
  check(sl.status === 201, 'setup-link Slack creado', sl.json);
  const slFlow = await follow(sl.json.url);
  check(slFlow.finalUrl.includes('channels=connected'), 'OAuth Slack fake → connected', slFlow);
  const slConnId = new URL(slFlow.finalUrl).searchParams.get('connectionId') ?? '';
  const slConn = (await api('GET', `/v1/connections/${slConnId}`)).json?.connection;
  const teamId: string = slConn?.externalId;
  const slSecret = process.env.SLACK_SIGNING_SECRET || FAKE.SLACK_SIGNING_SECRET;
  const ts = String(Math.floor(Date.now() / 1000));
  const slBody = JSON.stringify({ type: 'event_callback', team_id: teamId, event_id: 'Ev1', event: { type: 'message', channel: 'C123', user: 'U777', text: 'hola desde slack', ts: `${ts}.000100` } });
  const slSt = await fetch(`${API}/webhooks/slack/events`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': ts, 'x-slack-signature': `v0=${hmacHex(slSecret, `v0:${ts}:${slBody}`)}` }, body: slBody }).then((r) => r.status);
  check(slSt === 200, 'evento Slack firmado aceptado', slSt);
  const chal = await fetch(`${API}/webhooks/slack/events`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': ts, 'x-slack-signature': `v0=${hmacHex(slSecret, `v0:${ts}:{"type":"url_verification","challenge":"xyz"}`)}` }, body: '{"type":"url_verification","challenge":"xyz"}' }).then((r) => r.json()).catch(() => null);
  check(chal?.challenge === 'xyz', 'url_verification responde el challenge', chal);
  const slEv = await waitForEvent((e) => e.connection?.id === slConnId && e.type === 'message.received');
  check(slEv?.message?.thread?.channelId === 'C123' && slEv?.message?.thread?.threadTs, 'mensaje Slack entregado con thread {channelId, threadTs}', slEv);
  const slOut = await api('POST', '/v1/messages', { connectionId: slConnId, to: 'C123', text: 'respuesta en el hilo', options: { thread: { channelId: 'C123', threadTs: slEv?.message?.thread?.threadTs } } });
  check(slOut.status === 202, 'respuesta Slack → 202 (sin ventana)', slOut.json);

  // ── 4. Email ─────────────────────────────────────────────────────────────
  console.log('\n[Email]');
  const em = await api('POST', '/v1/email/addresses', { tenantRef: TENANT_REF, tenantName: 'E2E Tenant' });
  check(em.status === 201 && em.json?.connection?.externalId?.includes('@'), 'dirección de email creada', em.json);
  const address: string = em.json.connection.externalId;
  const emConnId: string = em.json.connection.id;
  const svixSecret = process.env.RESEND_WEBHOOK_SECRET || FAKE.RESEND_WEBHOOK_SECRET;
  const svixKey = Buffer.from(svixSecret.replace(/^whsec_/, ''), 'base64');
  const emBody = JSON.stringify({ type: 'email.received', data: { email_id: 'em_e2e_1', email: { from: 'Cliente <cliente@example.com>', to: [address], subject: 'Necesito ayuda', text: 'cuerpo del correo', message_id: '<m1@example.com>', headers: { from: 'Cliente <cliente@example.com>' } } } });
  const svixId = 'msg_e2e';
  const svixTs = String(Math.floor(Date.now() / 1000));
  const svixSig = createHmac('sha256', svixKey).update(`${svixId}.${svixTs}.${emBody}`).digest('base64');
  const emSt = await fetch(`${API}/webhooks/email/resend`, { method: 'POST', headers: { 'content-type': 'application/json', 'svix-id': svixId, 'svix-timestamp': svixTs, 'svix-signature': `v1,${svixSig}` }, body: emBody }).then((r) => r.status);
  check(emSt === 200, 'webhook Resend firmado (Svix) aceptado', emSt);
  const emEv = await waitForEvent((e) => e.connection?.id === emConnId && e.type === 'message.received');
  check(emEv?.message?.thread?.subject === 'Necesito ayuda' && emEv?.contact?.peerId === 'cliente@example.com', 'email entregado con subject y peer=email', emEv);
  const emOut = await api('POST', '/v1/messages', { connectionId: emConnId, to: 'cliente@example.com', text: 'respuesta por email', options: { fromName: 'Soporte E2E', replyToken: 'tkt1', thread: { subject: 'Necesito ayuda', inReplyTo: '<m1@example.com>', references: ['<m1@example.com>'] } } });
  check(emOut.status === 202, 'respuesta email → 202', emOut.json);

  // ── 5. Rutas / debounce / consola ────────────────────────────────────────
  console.log('\n[Rutas · Admin]');
  const rt = await api('POST', '/v1/routes', { connectionId: waConnId, debounceSeconds: 2 });
  check(rt.status === 200 || rt.status === 201, 'POST /v1/routes setea debounce', rt.json);
  for (const [i, t] of ['parte uno', 'parte dos', 'parte tres'].entries()) {
    const ev = { phone_number_id: pnid, conversation: { phone_number: '+56933333333' }, message: { id: `wamid.burst.${i}`, type: 'text', timestamp: String(Math.floor(Date.now() / 1000)), text: { body: t }, kapso: { direction: 'inbound', phone_number_id: pnid } } };
    const b = JSON.stringify(ev);
    await fetch(`${API}/webhooks/kapso`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': hmacHex(kapsoSecret, b) }, body: b });
    await sleep(200);
  }
  const burst = await waitForEvent((e) => e.contact?.peerId === '56933333333' && e.type === 'message.received', 9000);
  check(burst?.message?.parts?.length === 3 && burst.message.text.includes('parte tres'), 'debounce agrupa la ráfaga en un solo evento con parts[]', burst?.message);
  await sleep(1500);
  const burstCount = (await dummyEvents()).filter((e) => e.contact?.peerId === '56933333333').length;
  check(burstCount === 1, 'la ráfaga produjo exactamente 1 entrega', burstCount);

  const metrics = await admin('GET', '/metrics');
  check(metrics.status === 200 && metrics.json?.connections?.total >= 4 && metrics.json?.deliveries?.delivered24h >= 5, 'GET /admin/metrics (DEV_AUTH) con totales', metrics.json);
  const access = await admin('GET', '/access');
  check(access.json?.isPlatformAdmin === true, '/admin/access → superadmin en dev', access.json);
  const aconn = await admin('GET', `/connections/${waConnId}`);
  check(aconn.status === 200 && aconn.json?.connection?.routes?.length >= 1 && aconn.json?.messages?.length >= 1, 'GET /admin/connections/:id trae rutas y mensajes', aconn.json?.connection);
  const dl = await admin('GET', '/deliveries?status=DELIVERED&limit=5');
  check(dl.status === 200 && dl.json?.deliveries?.length > 0, 'GET /admin/deliveries lista entregas', dl.json);
  const provs = await admin('GET', '/providers');
  check(provs.json?.providers?.length === 5, 'GET /admin/providers lista los 5 providers', provs.json);
  const subs = await admin('GET', '/subscribers');
  check(subs.json?.subscribers?.length >= 1, 'GET /admin/subscribers', subs.json);
  const disc = await admin('POST', `/connections/${slConnId}/disconnect`);
  check(disc.json?.connection?.status === 'DISCONNECTED', 'POST /admin/connections/:id/disconnect', disc.json);
  const cu = await waitForEvent((e) => e.type === 'connection.updated' && e.connection?.id === slConnId && e.change?.status === 'DISCONNECTED');
  check(cu, 'connection.updated entregado al desconectar', cu);
  const rm = await admin('POST', `/connections/${emConnId}/remove`);
  check(rm.status === 200, 'POST /admin/connections/:id/remove', rm.json);
  const gone = await api('GET', `/v1/connections/${emConnId}`);
  check(gone.status === 404, 'la conexión eliminada ya no existe', gone.status);

  // ── 6. Contrato v1: webhooks, idempotencia, uso, setup links, customers ───
  console.log('\n[Contrato v1]');

  // 6.1 webhook/test — ping firmado, sin Delivery
  const ping = await api('POST', '/v1/webhook/test');
  check(ping.status === 200 && ping.json?.ok === true && ping.json?.status === 200, 'POST /v1/webhook/test → ping firmado al dummy', ping.json);
  const pingSeen = await waitForEvent((e) => e.type === 'ping' && e.id === ping.json?.id, 4000);
  check(pingSeen?._signatureValid !== false, 'el dummy validó la firma del ping', pingSeen);

  // 6.2 test/events — eventos sintéticos (CLI `trigger`)
  const tping = await api('POST', '/v1/test/events', { type: 'ping' });
  check(tping.status === 202 && tping.json?.deliveryId, 'POST /v1/test/events (ping) → deliveryId', tping.json);
  check(await waitForEvent((e) => e.id === tping.json?.deliveryId), 'el ping sintético llegó al suscriptor');
  const tmsg = await api('POST', '/v1/test/events', { type: 'message.received', connectionId: waConnId });
  check(tmsg.status === 202 && tmsg.json?.peerId?.startsWith('test_'), 'POST /v1/test/events (message.received) con contacto falso', tmsg.json);
  const tmsgEv = await waitForEvent((e) => e.id === tmsg.json?.deliveryId);
  check(tmsgEv?.message?.text === 'Mensaje de prueba' && tmsgEv?.connection?.id === waConnId, 'el mensaje de prueba llegó con el texto y la conexión correctos', tmsgEv?.message);
  const tmsgNoConn = await api('POST', '/v1/test/events', { type: 'message.received' });
  check(tmsgNoConn.status === 400, 'message.received sin connectionId → 400', tmsgNoConn.json);

  // 6.3 Idempotency-Key (semántica Stripe)
  const idemKey = `e2e-${Date.now().toString(36)}`;
  const idemBody = { connectionId: waConnId, to: '56911111111', text: 'mensaje idempotente' };
  const i1 = await api('POST', '/v1/messages', idemBody, { 'idempotency-key': idemKey });
  check(i1.status === 202 && i1.json?.id, 'POST /v1/messages con Idempotency-Key → 202', i1.json);
  const i2 = await api('POST', '/v1/messages', { to: '56911111111', text: 'mensaje idempotente', connectionId: waConnId }, { 'idempotency-key': idemKey });
  check(i2.status === 202 && i2.json?.id === i1.json?.id, 'misma key + mismo body (otro orden de claves) → replay del mismo id', { first: i1.json?.id, replay: i2.json?.id });
  const i3 = await api('POST', '/v1/messages', { ...idemBody, text: 'otro texto' }, { 'idempotency-key': idemKey });
  check(i3.status === 409 && i3.json?.error === 'idempotency_key_reused', 'misma key + otro body → 409 idempotency_key_reused', i3.json);

  // 6.4 Customers
  const customers = await api('GET', '/v1/customers');
  const mine = customers.json?.customers?.find((c: any) => c.ref === TENANT_REF);
  check(customers.status === 200 && mine && mine.connections >= 1, 'GET /v1/customers lista el cliente con sus conexiones', mine);
  const one = await api('GET', `/v1/customers/${TENANT_REF}`);
  check(one.status === 200 && one.json?.customer?.ref === TENANT_REF, 'GET /v1/customers/:ref', one.json);
  const renamed = await api('PATCH', `/v1/customers/${TENANT_REF}`, { name: 'E2E Tenant (renombrado)' });
  check(renamed.json?.customer?.name === 'E2E Tenant (renombrado)', 'PATCH /v1/customers/:ref renombra', renamed.json);
  const byCustomer = await api('GET', `/v1/connections?customer=${TENANT_REF}`);
  check(byCustomer.status === 200 && byCustomer.json?.connections?.length >= 2, 'GET /v1/connections?customer=<ref>', byCustomer.json?.connections?.length);

  // 6.5 Setup links genéricos: TTL 30 días, uno activo por (cliente, canal), revoke
  const sl1 = await api('POST', '/v1/setup-links', { channel: 'instagram', customer: { ref: TENANT_REF, name: 'E2E Tenant' }, returnUrl: 'https://app.example.com/back', failureUrl: 'https://app.example.com/oops', language: 'es', theme: { primaryColor: '#123456', brandName: 'ACME' } });
  check(sl1.status === 201 && sl1.json?.id && sl1.json?.status === 'active', 'POST /v1/setup-links crea un link activo', sl1.json);
  const ttlDays = (new Date(sl1.json.expiresAt).getTime() - Date.now()) / (24 * 3600 * 1000);
  check(ttlDays > 29 && ttlDays <= 30, 'el setup link vive 30 días', ttlDays);
  const sl2 = await api('POST', '/v1/setup-links', { channel: 'instagram', customer: { ref: TENANT_REF } });
  check(sl2.status === 201, 'segundo setup link del mismo canal creado', sl2.json);
  const sl1After = await api('GET', `/v1/setup-links/${sl1.json.id}`);
  check(sl1After.json?.setupLink?.status === 'revoked', 'crear otro link revoca el anterior (uno activo por cliente+canal)', sl1After.json?.setupLink);
  const slPatch = await api('PATCH', `/v1/setup-links/${sl2.json.id}`, { returnUrl: 'https://app.example.com/otra' });
  check(slPatch.json?.setupLink?.returnUrl === 'https://app.example.com/otra', 'PATCH /v1/setup-links/:id', slPatch.json?.setupLink);
  const themedPage = await fetch(sl2.json.url).then((r) => r.text());
  check(themedPage.includes('instagram') || themedPage.includes('Instagram'), 'la página hospedada del link renderiza');
  const slRevoke = await api('POST', `/v1/setup-links/${sl2.json.id}/revoke`);
  check(slRevoke.json?.setupLink?.status === 'revoked', 'POST /v1/setup-links/:id/revoke', slRevoke.json?.setupLink);
  const revokedPage = await fetch(sl2.json.url);
  check(revokedPage.status === 410, 'abrir un link revocado → 410 con página de link inválido', revokedPage.status);
  const usedStatus = await fetch(`${API}/connect/whatsapp/${wa.json.setupId ?? wa.json.id}/status`).then((r) => r.json()).catch(() => null);
  check(usedStatus?.status === 'used' && usedStatus?.setupStatus === 'completed', '/connect/:channel/:token/status refleja used + completed', usedStatus);
  const emailLink = await api('POST', '/v1/setup-links', { channel: 'email', customer: { ref: TENANT_REF } });
  check(emailLink.status === 400 && emailLink.json?.error === 'email_uses_addresses_endpoint', 'email no usa setup links → 400', emailLink.json);

  // 6.6 Uso del período: los mensajes de la corrida quedaron contabilizados
  const meAfter = await api('GET', '/v1/me');
  check(meAfter.json?.usage?.messages > 0, 'el uso del período quedó contabilizado', meAfter.json?.usage);

  // 6.7 Consola: uso y miembros del proyecto
  const usage = await admin('GET', `/subscribers/${PROJECT_ID}/usage?months=3`);
  check(usage.status === 200 && usage.json?.history?.length === 3, 'GET /admin/subscribers/:id/usage', usage.json?.history?.[0]);
  const member = await admin('POST', `/subscribers/${PROJECT_ID}/members`, { email: 'e2e@melonhelp.local', role: 'ADMIN' });
  check(member.status === 201 && member.json?.member?.id, 'POST /admin/subscribers/:id/members', member.json);
  const access2 = await admin('GET', '/access');
  check(Array.isArray(access2.json?.projects), '/admin/access devuelve los proyectos del usuario', access2.json);
  const overview = await admin('GET', `/projects/${PROJECT_ID}/overview`);
  check(overview.status === 200 && overview.json?.usage, 'GET /admin/projects/:id/overview (consola del proyecto)', overview.json?.counts);
  const projConns = await admin('GET', `/projects/${PROJECT_ID}/connections`);
  check(projConns.status === 200 && projConns.json?.connections?.length >= 1, 'GET /admin/projects/:id/connections', projConns.json?.connections?.length);
  await admin('DELETE', `/subscribers/${PROJECT_ID}/members/${member.json?.member?.id}`);
  const setupList = await admin('GET', `/setup-links?subscriberId=${PROJECT_ID}&status=revoked`);
  check(setupList.status === 200 && setupList.json?.setupLinks?.length >= 1, 'GET /admin/setup-links?status=revoked', setupList.json?.setupLinks?.length);

  // 6.8 Filtro de eventos por ruta (Route.config.events)
  const filterRoute = await api('POST', '/v1/routes', { connectionId: waConnId, events: ['connection.updated'], debounceSeconds: 0 });
  check(filterRoute.status === 201 || filterRoute.status === 200, 'POST /v1/routes acepta events[]', filterRoute.json?.route?.config);
  const filteredMsg = { phone_number_id: pnid, conversation: { phone_number: '+56944444444' }, message: { id: 'wamid.filtered.1', type: 'text', timestamp: String(Math.floor(Date.now() / 1000)), text: { body: 'no debería llegar' }, kapso: { direction: 'inbound', phone_number_id: pnid } } };
  const fb = JSON.stringify(filteredMsg);
  await fetch(`${API}/webhooks/kapso`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-event': 'whatsapp.message.received', 'x-webhook-signature': hmacHex(kapsoSecret, fb) }, body: fb });
  await sleep(2000);
  const leaked = (await dummyEvents()).find((e) => e.message?.providerMessageId === 'wamid.filtered.1');
  check(!leaked, 'con events=[connection.updated] el message.received NO se entrega', leaked);
  await api('POST', '/v1/routes', { connectionId: waConnId, events: [] });
  const backOn = await api('POST', '/v1/test/events', { type: 'message.received', connectionId: waConnId });
  check(await waitForEvent((e) => e.id === backOn.json?.deliveryId), 'quitando el filtro vuelven a entregarse los mensajes');

  console.log(`\n${failures === 0 ? 'TODO OK' : `${failures} FALLOS`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('E2E abortado:', err);
  process.exit(2);
});
