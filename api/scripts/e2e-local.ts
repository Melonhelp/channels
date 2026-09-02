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

  // 0. /v1/me
  {
    const r = await api('GET', '/v1/me');
    check(r.status === 200 && r.json?.subscriber?.id, '/v1/me autentica con la API key', r.json);
  }

  // ── 1. WhatsApp (Kapso) — onboarding hospedado fake ──────────────────────
  console.log('\n[WhatsApp / Kapso]');
  const wa = await api('POST', '/v1/whatsapp/setup-links', { tenantRef: TENANT_REF, tenantName: 'E2E Tenant', returnUrl: 'https://tickets.example/channels/whatsapp?kapso=connected' });
  check(wa.status === 201 && wa.json?.url, 'setup-link creado', wa.json);
  const waFlow = await follow(wa.json.url);
  check(waFlow.finalUrl.includes('channels=connected') && waFlow.finalUrl.includes('connectionId='), 'onboarding completo → returnUrl con connectionId', waFlow);
  const waConnId = new URL(waFlow.finalUrl).searchParams.get('connectionId') ?? '';
  const waConn = (await api('GET', `/v1/connections/${waConnId}`)).json?.connection;
  check(waConn?.id === waConnId && waConn.status === 'ACTIVE' && waConn.channel === 'whatsapp', 'conexión ACTIVE y visible para el suscriptor', waConn);
  const pnid: string = waConn?.externalId;

  // webhook Kapso firmado
  const kapsoSecret = process.env.KAPSO_WEBHOOK_SECRET ?? '';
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
  check(ev1?.tenant?.ref === TENANT_REF && ev1?.contact?.peerId === '56911111111' && ev1?.window?.open === true, 'evento trae tenant.ref, contact.peerId (dígitos) y window abierta', ev1);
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
  const ig = await api('POST', '/v1/instagram/setup-links', { tenantRef: TENANT_REF, tenantName: 'E2E Tenant', returnUrl: 'https://tickets.example/channels/instagram?instagram=connected' });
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
  const igSecret = process.env.INSTAGRAM_APP_SECRET ?? '';
  const igBody = JSON.stringify({ object: 'instagram', entry: [{ id: igUserId, time: Date.now(), changes: [{ field: 'messages', value: { sender: { id: '9001' }, recipient: { id: igUserId }, timestamp: Date.now(), message: { mid: 'mid.e2e.1', text: 'hola por instagram' } } }] }] });
  const igSt = await fetch(`${API}/webhooks/instagram`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${hmacHex(igSecret, igBody)}` }, body: igBody }).then((r) => r.status);
  check(igSt === 200, 'webhook IG firmado aceptado', igSt);
  const verify = await fetch(`${API}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN ?? '')}&hub.challenge=abc123`);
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
  const sl = await api('POST', '/v1/slack/setup-links', { tenantRef: TENANT_REF, tenantName: 'E2E Tenant', returnUrl: 'https://agents.example/channels?connected=SLACK' });
  check(sl.status === 201, 'setup-link Slack creado', sl.json);
  const slFlow = await follow(sl.json.url);
  check(slFlow.finalUrl.includes('channels=connected'), 'OAuth Slack fake → connected', slFlow);
  const slConnId = new URL(slFlow.finalUrl).searchParams.get('connectionId') ?? '';
  const slConn = (await api('GET', `/v1/connections/${slConnId}`)).json?.connection;
  const teamId: string = slConn?.externalId;
  const slSecret = process.env.SLACK_SIGNING_SECRET ?? '';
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
  const svixSecret = process.env.RESEND_WEBHOOK_SECRET ?? '';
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
  check(subs.json?.subscribers?.length >= 2, 'GET /admin/subscribers', subs.json);
  const disc = await admin('POST', `/connections/${slConnId}/disconnect`);
  check(disc.json?.connection?.status === 'DISCONNECTED', 'POST /admin/connections/:id/disconnect', disc.json);
  const cu = await waitForEvent((e) => e.type === 'connection.updated' && e.connection?.id === slConnId && e.change?.status === 'DISCONNECTED');
  check(cu, 'connection.updated entregado al desconectar', cu);
  const rm = await admin('POST', `/connections/${emConnId}/remove`);
  check(rm.status === 200, 'POST /admin/connections/:id/remove', rm.json);
  const gone = await api('GET', `/v1/connections/${emConnId}`);
  check(gone.status === 404, 'la conexión eliminada ya no existe', gone.status);

  console.log(`\n${failures === 0 ? 'TODO OK' : `${failures} FALLOS`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('E2E abortado:', err);
  process.exit(2);
});
