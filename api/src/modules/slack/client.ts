/**
 * Cliente de la Web API de Slack (app propia de Channels — NO la app rica de
 * Tickets). Todo con `fetch`: sin @slack/bolt.
 *
 * Un bot token (`xoxb-…`) por workspace conectado; se guarda cifrado en
 * `Connection.credentials.botToken`. Con FAKE_PROVIDERS=1 nada sale a la red.
 */
import { loadEnv } from '../../config/env';
import { hmacHex, safeEqual } from '../../shared/crypto';
import { AppError } from '../../shared/errors';
import { httpJson } from '../../shared/fetch';
import { randomToken } from '../../shared/ids';
import { logger } from '../../shared/logger';

const SLACK_API = 'https://slack.com/api';
const OAUTH_AUTHORIZE = 'https://slack.com/oauth/v2/authorize';
const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Scopes de bot del app de Channels. */
export const SLACK_BOT_SCOPES = [
  'chat:write',
  'channels:history',
  'groups:history',
  'im:history',
  'mpim:history',
  'app_mentions:read',
  'users:read',
  'channels:read',
  'im:write',
  'im:read',
  'files:read',
] as const;

export interface SlackOAuthResult {
  access_token: string;
  team: { id: string; name?: string };
  bot_user_id?: string;
  scope?: string;
}

export interface SlackUserInfo {
  name?: string;
  real_name?: string;
  display_name?: string;
}

export interface SlackChannel {
  id: string;
  name: string;
  is_private: boolean;
}

export interface SlackFetchedFile {
  buffer: Buffer;
  contentType: string;
  filename?: string;
}

interface SlackResponse {
  ok?: boolean;
  error?: string;
}

function env() {
  return loadEnv();
}

function fake(): boolean {
  return env().FAKE_PROVIDERS;
}

export function slackRedirectUri(): string {
  return `${env().PUBLIC_URL}/oauth/slack/callback`;
}

/** URL de instalación (OAuth v2). `state` = id de la SetupSession. */
export function installUrl(state: string): string {
  const url = new URL(OAUTH_AUTHORIZE);
  url.searchParams.set('client_id', env().SLACK_CLIENT_ID ?? '');
  url.searchParams.set('scope', SLACK_BOT_SCOPES.join(','));
  url.searchParams.set('redirect_uri', slackRedirectUri());
  url.searchParams.set('state', state);
  return url.toString();
}

/**
 * Firma v0 de Slack: `X-Slack-Signature: v0=<hex hmac(signing_secret,
 * "v0:<ts>:<raw>")>`. Se rechaza |now - ts| > 5 min (anti-replay).
 */
export function verifySlackSignature(
  rawBody: Buffer,
  ts: string | undefined,
  sig: string | undefined,
  signingSecret: string,
): boolean {
  if (!rawBody || !ts || !sig || !signingSecret) return false;
  const seconds = Number(ts);
  if (!Number.isFinite(seconds)) return false;
  if (Math.abs(Date.now() / 1000 - seconds) > 300) return false;
  const expected = `v0=${hmacHex(signingSecret, `v0:${ts}:${rawBody.toString('utf8')}`)}`;
  return safeEqual(sig, expected);
}

// ── Web API ─────────────────────────────────────────────────────────────────

async function slackPost<T extends SlackResponse>(
  method: string,
  token: string,
  body: Record<string, unknown>,
): Promise<T> {
  const res = await httpJson<T>(`${SLACK_API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = res.json;
  if (!data?.ok) throw new AppError('BAD_REQUEST', `slack_api_error:${method}`, data?.error ?? res.status);
  return data;
}

async function slackGet<T extends SlackResponse>(
  method: string,
  token: string,
  params: Record<string, string | undefined> = {},
): Promise<T> {
  const url = new URL(`${SLACK_API}/${method}`);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  const res = await httpJson<T>(url.toString(), { headers: { Authorization: `Bearer ${token}` } });
  const data = res.json;
  if (!data?.ok) throw new AppError('BAD_REQUEST', `slack_api_error:${method}`, data?.error ?? res.status);
  return data;
}

/** Intercambia el `code` del OAuth v2 por el bot token del workspace. */
export async function oauthAccess(code: string): Promise<SlackOAuthResult> {
  if (fake()) {
    return {
      access_token: 'xoxb-fake',
      team: { id: `T${randomToken(8).toUpperCase()}`, name: 'Fake Team' },
      bot_user_id: 'UBOT',
      scope: SLACK_BOT_SCOPES.join(','),
    };
  }
  const e = env();
  if (!e.SLACK_CLIENT_ID || !e.SLACK_CLIENT_SECRET) {
    throw new AppError('INTERNAL', 'slack_not_configured');
  }
  const body = new URLSearchParams({
    client_id: e.SLACK_CLIENT_ID,
    client_secret: e.SLACK_CLIENT_SECRET,
    code,
    redirect_uri: slackRedirectUri(),
  });
  const res = await httpJson<SlackResponse & Partial<SlackOAuthResult>>(`${SLACK_API}/oauth.v2.access`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const data = res.json;
  if (!data?.ok || !data.access_token || !data.team?.id) {
    throw new AppError('BAD_REQUEST', 'slack_oauth_failed', data?.error ?? res.status);
  }
  return {
    access_token: data.access_token,
    team: { id: data.team.id, ...(data.team.name ? { name: data.team.name } : {}) },
    ...(data.bot_user_id ? { bot_user_id: data.bot_user_id } : {}),
    ...(data.scope ? { scope: data.scope } : {}),
  };
}

/** chat.postMessage → `ts` del mensaje (id del mensaje en Slack). */
export async function postMessage(
  token: string,
  input: { channel: string; text: string; thread_ts?: string },
): Promise<string> {
  if (fake()) return `fake_ts_${Date.now()}`;
  const data = await slackPost<SlackResponse & { ts?: string }>('chat.postMessage', token, {
    channel: input.channel,
    text: input.text,
    ...(input.thread_ts ? { thread_ts: input.thread_ts } : {}),
  });
  return data.ts ?? `slack_${Date.now()}`;
}

/** conversations.open → id del DM (canal `D…`) con el usuario. */
export async function conversationsOpen(token: string, userId: string): Promise<string> {
  if (fake()) return `D${userId.slice(1)}`;
  const data = await slackPost<SlackResponse & { channel?: { id?: string } }>('conversations.open', token, {
    users: userId,
  });
  const id = data.channel?.id;
  if (!id) throw new AppError('BAD_REQUEST', 'slack_dm_open_failed');
  return id;
}

export async function usersInfo(token: string, userId: string): Promise<SlackUserInfo | null> {
  if (fake()) return { name: 'fake.user', real_name: 'Fake User', display_name: 'Fake' };
  try {
    const data = await slackGet<SlackResponse & { user?: { name?: string; real_name?: string; profile?: SlackUserInfo } }>(
      'users.info',
      token,
      { user: userId },
    );
    const u = data.user;
    if (!u) return null;
    return {
      ...(u.name ? { name: u.name } : {}),
      ...(u.real_name ?? u.profile?.real_name ? { real_name: u.real_name ?? u.profile?.real_name } : {}),
      ...(u.profile?.display_name ? { display_name: u.profile.display_name } : {}),
    };
  } catch (err) {
    logger.debug({ err, userId }, 'slack: users.info falló');
    return null;
  }
}

/** Canales visibles del workspace (públicos + privados donde está el bot). */
export async function conversationsList(token: string): Promise<SlackChannel[]> {
  if (fake()) {
    return [
      { id: 'C0FAKE0001', name: 'general', is_private: false },
      { id: 'C0FAKE0002', name: 'soporte', is_private: false },
    ];
  }
  const out: SlackChannel[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const data = await slackGet<
      SlackResponse & {
        channels?: { id?: string; name?: string; is_private?: boolean }[];
        response_metadata?: { next_cursor?: string };
      }
    >('conversations.list', token, {
      types: 'public_channel,private_channel',
      limit: '200',
      exclude_archived: 'true',
      cursor,
    });
    for (const c of data.channels ?? []) {
      if (c.id) out.push({ id: c.id, name: c.name ?? c.id, is_private: Boolean(c.is_private) });
    }
    cursor = data.response_metadata?.next_cursor || undefined;
    if (!cursor) break;
  }
  return out;
}

export async function authTest(token: string): Promise<{ team?: string; team_id?: string; user_id?: string }> {
  if (fake()) return { team: 'Fake Team', team_id: 'T0FAKE', user_id: 'UBOT' };
  return slackGet<SlackResponse & { team?: string; team_id?: string; user_id?: string }>('auth.test', token);
}

/** auth.revoke — best-effort al eliminar la conexión. */
export async function authRevoke(token: string): Promise<void> {
  if (fake()) return;
  await slackGet('auth.revoke', token).catch((err) => {
    logger.warn({ err }, 'slack: auth.revoke falló (se sigue)');
  });
}

/**
 * Descarga un archivo de Slack (`url_private`). Requiere el bot token en el
 * header; tope 25 MB.
 */
export async function fetchFile(token: string, urlPrivate: string): Promise<SlackFetchedFile | null> {
  if (fake()) return { buffer: Buffer.from('fake-slack-file'), contentType: 'application/octet-stream' };
  const res = await fetch(urlPrivate, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    logger.warn({ status: res.status }, 'slack: descarga de archivo falló');
    return null;
  }
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
    logger.warn({ size: declared }, 'slack: archivo supera el tope de 25 MB');
    return null;
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > MAX_FILE_BYTES) return null;
  const disposition = res.headers.get('content-disposition') ?? '';
  const nameMatch = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  return {
    buffer,
    contentType: res.headers.get('content-type') ?? 'application/octet-stream',
    ...(nameMatch?.[1] ? { filename: decodeURIComponent(nameMatch[1]) } : {}),
  };
}
