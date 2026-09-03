import type { Command } from 'commander';
import type { RequestPlan } from '../api.js';
import type { Context } from '../context.js';
import { extractEvents } from '../events.js';
import { truncate } from '../util.js';

/** Event types `channels trigger` knows how to fake. */
export const TRIGGERABLE = [
  'ping',
  'message.received',
  'message.echo',
  'message.status',
  'comment.received',
  'conversation.window_closed',
  'connection.updated',
] as const;

export function planEventsList(options: {
  type?: string;
  since?: string;
  connection?: string;
  limit?: string;
  cursor?: string;
}): RequestPlan {
  return {
    method: 'GET',
    path: '/v1/events',
    query: {
      type: options.type,
      since: options.since,
      connectionId: options.connection,
      limit: options.limit,
      cursor: options.cursor,
    },
  };
}

export function planEventsReplay(options: {
  since: string;
  until?: string;
  connection?: string;
  type?: string;
}): RequestPlan {
  const body: Record<string, unknown> = { since: options.since };
  if (options.until) body.until = options.until;
  if (options.connection) body.connectionId = options.connection;
  if (options.type) body.type = options.type;
  return { method: 'POST', path: '/v1/events/replay', body };
}

export function planTrigger(type: string, options: { connection?: string; data?: unknown }): RequestPlan {
  const body: Record<string, unknown> = { type };
  if (options.connection) body.connectionId = options.connection;
  if (options.data !== undefined) body.data = options.data;
  return { method: 'POST', path: '/v1/test/events', body };
}

export function registerEventCommands(program: Command, ctx: () => Context): void {
  program
    .command('trigger <type>')
    .description(`Emit a test event (${TRIGGERABLE.slice(0, 3).join(', ')}, …) through the normal delivery path`)
    .option('--connection <id>', 'Attribute the event to this connection')
    .option('--data <json>', 'Override the event data with raw JSON')
    .action(async (type: string, options: { connection?: string; data?: string }) => {
      const context = ctx();
      let data: unknown;
      if (options.data) {
        try {
          data = JSON.parse(options.data);
        } catch (cause) {
          throw new Error(`--data is not valid JSON: ${(cause as Error).message}`);
        }
      }
      const body = await context.api.request<Record<string, any>>(
        planTrigger(type, { connection: options.connection, data }),
      );
      const deliveryId = body?.deliveryId ?? body?.id ?? body?.delivery?.id;
      context.out.emit(body, () => {
        context.out.success(`Triggered ${type}.`);
        context.out.keyValue([
          ['delivery id', deliveryId ?? '—'],
          ['status', body?.status ?? '—'],
        ]);
        context.out.info('If `channels listen` is running it will show up there within a second.');
      });
    });

  const events = program.command('events').description('Event deliveries (audit and replay)');

  events
    .command('list')
    .description('List recent event deliveries')
    .option('--type <type>', 'Filter by event type, e.g. message.received')
    .option('--since <iso>', 'Only events after this ISO timestamp')
    .option('--connection <id>', 'Filter by connection id')
    .option('--limit <n>', 'Page size', '20')
    .option('--cursor <cursor>', 'Pagination cursor')
    .action(async (options: { type?: string; since?: string; connection?: string; limit?: string; cursor?: string }) => {
      const context = ctx();
      const body = await context.api.request(planEventsList(options));
      const { events: rows } = extractEvents(body);
      context.out.emit(body, () => {
        context.out.table(rows as Record<string, any>[], [
          { header: 'id', value: (row) => row.id },
          { header: 'type', value: (row) => row.type },
          { header: 'status', value: (row) => row.status ?? '—' },
          { header: 'attempts', value: (row) => row.attempts ?? '—' },
          { header: 'timestamp', value: (row) => row.timestamp ?? row.createdAt },
          { header: 'connection', value: (row) => truncate(String(row.connectionId ?? row.data?.connection?.id ?? '—'), 20) },
        ], 'No events in that range.');
      });
    });

  events
    .command('replay')
    .description('Ask the gateway to re-deliver stored events to your webhook URL')
    .requiredOption('--since <iso>', 'Start of the range (ISO timestamp)')
    .option('--until <iso>', 'End of the range (ISO timestamp)')
    .option('--connection <id>', 'Only events of this connection')
    .option('--type <type>', 'Only events of this type')
    .action(async (options: { since: string; until?: string; connection?: string; type?: string }) => {
      const context = ctx();
      const body = await context.api.request<Record<string, any>>(planEventsReplay(options));
      context.out.emit(body, () => {
        context.out.success(`Replay queued: ${body?.count ?? body?.queued ?? '?'} event(s).`);
      });
    });
}
