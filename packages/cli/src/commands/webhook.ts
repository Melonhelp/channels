import type { Command } from 'commander';
import type { RequestPlan } from '../api.js';
import type { Context } from '../context.js';
import { parseFilters } from '../events.js';

export const planWebhookTest: RequestPlan = { method: 'POST', path: '/v1/webhook/test' };
export const planWebhookResume: RequestPlan = { method: 'POST', path: '/v1/webhook/resume' };

export interface RouteSetOptions {
  connection: string;
  debounce?: string;
  events?: string;
  webhookUrl?: string;
}

export function planRouteSet(options: RouteSetOptions): RequestPlan {
  const body: Record<string, unknown> = { connectionId: options.connection };
  if (options.debounce !== undefined) body.debounceSeconds = Number(options.debounce);
  if (options.webhookUrl) body.webhookUrl = options.webhookUrl;
  if (options.events !== undefined) body.events = parseFilters(options.events);
  return { method: 'POST', path: '/v1/routes', body };
}

export function planRouteDelete(connectionId: string): RequestPlan {
  return { method: 'DELETE', path: `/v1/routes/${encodeURIComponent(connectionId)}` };
}

export function registerWebhookCommands(program: Command, ctx: () => Context): void {
  const webhook = program.command('webhook').description('Your outgoing webhook endpoint');

  webhook
    .command('test')
    .description('Send a signed `ping` to the project webhook URL and report the status')
    .action(async () => {
      const context = ctx();
      const body = await context.api.request<Record<string, any>>(planWebhookTest);
      context.out.emit(body, () => {
        const status = body?.status ?? body?.statusCode;
        context.out.keyValue([
          ['url', body?.url ?? body?.webhookUrl ?? '—'],
          ['status', status ?? '—'],
          ['delivery id', body?.deliveryId ?? body?.id ?? '—'],
        ]);
        if (typeof status === 'number' && status >= 200 && status < 300) {
          context.out.success('Your endpoint accepted the ping.');
        } else {
          context.out.warn('Your endpoint did not return 2xx — check the signature verification and the body parser.');
        }
      });
    });

  webhook
    .command('resume')
    .description('Resume deliveries after an auto-pause and flush the pending queue')
    .action(async () => {
      const context = ctx();
      const body = await context.api.request(planWebhookResume);
      context.out.emit(body ?? { ok: true }, () => {
        context.out.success('Deliveries resumed. Pending events are being flushed.');
      });
    });

  const routes = program
    .command('routes')
    .description('Per-connection delivery settings (debounce, event filter, override URL)');

  routes
    .command('set')
    .description('Create or update the route of a connection')
    .requiredOption('--connection <id>', 'Connection id (conn_…)')
    .option('--debounce <seconds>', 'Group bursts of inbound messages for N seconds (0 disables)')
    .option('--events <list>', 'Comma separated filter, e.g. message.*,comment.received (empty = all)')
    .option('--webhook-url <url>', 'Deliver this connection to a different URL')
    .action(async (options: RouteSetOptions) => {
      const context = ctx();
      const body = await context.api.request<Record<string, any>>(planRouteSet(options));
      context.out.emit(body ?? { ok: true }, () => {
        context.out.success(`Route updated for ${options.connection}.`);
        context.out.keyValue([
          ['debounce', options.debounce ?? '—'],
          ['events', options.events ?? 'all'],
          ['webhook url', options.webhookUrl ?? 'project default'],
        ]);
      });
    });

  routes
    .command('delete <connectionId>')
    .description('Remove the route of a connection (falls back to the project defaults)')
    .action(async (connectionId: string) => {
      const context = ctx();
      const body = await context.api.request(planRouteDelete(connectionId));
      context.out.emit(body ?? { ok: true }, () => {
        context.out.success(`Route removed for ${connectionId}.`);
      });
    });
}
