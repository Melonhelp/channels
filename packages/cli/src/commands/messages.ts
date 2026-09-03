import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Command } from 'commander';
import type { RequestPlan } from '../api.js';
import type { Context } from '../context.js';
import { CliError } from '../errors.js';
import { unwrapList, unwrapOne } from '../list.js';
import { guessMediaType, truncate } from '../util.js';

export interface SendOptions {
  connection: string;
  to: string;
  text?: string;
  mediaUrl?: string;
  humanAgent?: boolean;
  idempotencyKey?: string;
  replyTo?: string;
  fromName?: string;
}

export function planMessageSend(options: SendOptions): RequestPlan {
  if (!options.text && !options.mediaUrl) {
    throw new CliError('Nothing to send.', { hint: 'Pass --text "…" and/or --media-url <url>.' });
  }
  const body: Record<string, unknown> = {
    connectionId: options.connection,
    to: options.to,
  };
  if (options.text) body.text = options.text;
  if (options.mediaUrl) {
    body.media = { type: guessMediaType(options.mediaUrl), url: options.mediaUrl };
  }
  const messageOptions: Record<string, unknown> = {};
  if (options.humanAgent) messageOptions.humanAgent = true;
  if (options.replyTo) messageOptions.replyTo = options.replyTo;
  if (options.fromName) messageOptions.fromName = options.fromName;
  if (Object.keys(messageOptions).length > 0) body.options = messageOptions;

  return {
    method: 'POST',
    path: '/v1/messages',
    body,
    headers: options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
  };
}

export function planMessagesList(options: {
  connection: string;
  peer?: string;
  limit?: string;
  cursor?: string;
}): RequestPlan {
  return {
    method: 'GET',
    path: `/v1/connections/${encodeURIComponent(options.connection)}/messages`,
    query: { peerId: options.peer, limit: options.limit, cursor: options.cursor },
  };
}

export function planMessageGet(id: string): RequestPlan {
  return { method: 'GET', path: `/v1/messages/${encodeURIComponent(id)}` };
}

export function planMediaGet(id: string): RequestPlan {
  return { method: 'GET', path: `/v1/media/${encodeURIComponent(id)}` };
}

export function registerMessageCommands(program: Command, ctx: () => Context): void {
  const messages = program.command('messages').description('Send and inspect messages');

  messages
    .command('send')
    .description('Send a message through a connection')
    .requiredOption('--connection <id>', 'Connection id (conn_…)')
    .requiredOption('--to <peer>', 'Peer id on the provider (IGSID, E.164 number, Slack user, address)')
    .option('--text <text>', 'Message text')
    .option('--media-url <url>', 'Public URL of an attachment the provider will fetch')
    .option('--human-agent', 'Use the HUMAN_AGENT tag (7-day window). Only for messages written by a person.')
    .option('--reply-to <providerMessageId>', 'Quote/reply to a provider message id')
    .option('--from-name <name>', 'Display name for channels that support it')
    .option('--idempotency-key <key>', 'Idempotency-Key header (safe retries)')
    .action(async (options: SendOptions) => {
      const context = ctx();
      const body = await context.api.request<Record<string, unknown>>(planMessageSend(options));
      context.out.emit(body, () => {
        const message = unwrapOne(body, 'message');
        context.out.success(`Queued ${message.id ?? '(no id)'} (${message.status ?? 'QUEUED'}).`);
        context.out.info('The real outcome arrives as a message.status event — try `channels listen`.');
      });
    });

  messages
    .command('list')
    .description('List stored messages of a connection')
    .requiredOption('--connection <id>', 'Connection id (conn_…)')
    .option('--peer <peerId>', 'Only messages exchanged with this peer')
    .option('--limit <n>', 'Page size')
    .option('--cursor <cursor>', 'Pagination cursor')
    .action(async (options: { connection: string; peer?: string; limit?: string; cursor?: string }) => {
      const context = ctx();
      const body = await context.api.request(planMessagesList(options));
      const rows = unwrapList(body, 'messages');
      context.out.emit(body, () => {
        context.out.table(rows, [
          { header: 'id', value: (row) => row.id },
          { header: 'direction', value: (row) => row.direction },
          { header: 'kind', value: (row) => row.kind },
          { header: 'from', value: (row) => row.from?.name ?? row.from?.id ?? '—' },
          { header: 'text', value: (row) => (row.text ? truncate(String(row.text), 48) : '—') },
          { header: 'timestamp', value: (row) => row.timestamp ?? row.createdAt },
        ], 'No messages yet.');
      });
    });

  messages
    .command('get <id>')
    .description('Show one message (msg_… inbound or out_… outbound)')
    .action(async (id: string) => {
      const context = ctx();
      const body = await context.api.request<Record<string, unknown>>(planMessageGet(id));
      context.out.emit(body, () => {
        context.out.keyValue(Object.entries(unwrapOne(body, 'message')));
      });
    });

  const media = program.command('media').description('Media attachments');

  media
    .command('download <id>')
    .description('Download a media attachment (med_…) to a file')
    .requiredOption('--out <file>', 'Destination path')
    .action(async (id: string, options: { out: string }) => {
      const context = ctx();
      const response = await context.api.raw(planMediaGet(id));
      if (!response.ok) {
        const text = await response.text();
        throw new CliError(`Could not download ${id}: ${response.status} ${text}`.trim());
      }
      const target = path.resolve(options.out);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (response.body) {
        await pipeline(Readable.fromWeb(response.body as never), fs.createWriteStream(target));
      } else {
        fs.writeFileSync(target, Buffer.from(await response.arrayBuffer()));
      }
      const size = fs.statSync(target).size;
      context.out.emit({ id, file: target, size, contentType: response.headers.get('content-type') }, () => {
        context.out.success(`Saved ${size} bytes to ${target}`);
      });
    });
}
