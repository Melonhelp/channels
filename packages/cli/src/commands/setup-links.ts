import type { Command } from 'commander';
import type { RequestPlan } from '../api.js';
import type { Context } from '../context.js';
import { CliError } from '../errors.js';
import { unwrapOne } from '../list.js';
import { openUrl } from '../util.js';

export const CHANNELS = ['instagram', 'whatsapp', 'slack', 'email'] as const;
export type ChannelName = (typeof CHANNELS)[number];

export interface SetupLinkCreateOptions {
  channel: string;
  customer: string;
  name?: string;
  returnUrl?: string;
  failureUrl?: string;
  language?: string;
  themePrimary?: string;
  reconnect?: string;
  connectionTypes?: string;
}

export function planSetupLinkCreate(options: SetupLinkCreateOptions): RequestPlan {
  if (!CHANNELS.includes(options.channel as ChannelName)) {
    throw new CliError(`Unknown channel "${options.channel}".`, {
      hint: `Use one of: ${CHANNELS.join(', ')}.`,
    });
  }
  const body: Record<string, unknown> = {
    channel: options.channel,
    customer: { ref: options.customer, ...(options.name ? { name: options.name } : {}) },
  };
  if (options.returnUrl) body.returnUrl = options.returnUrl;
  if (options.failureUrl) body.failureUrl = options.failureUrl;
  if (options.language) body.language = options.language;
  if (options.themePrimary) body.theme = { primary: options.themePrimary };
  if (options.reconnect) body.reconnectConnectionId = options.reconnect;
  if (options.connectionTypes) {
    body.options = {
      connectionTypes: options.connectionTypes.split(',').map((value) => value.trim()).filter(Boolean),
    };
  }
  return { method: 'POST', path: '/v1/setup-links', body };
}

export function planSetupLinkGet(id: string): RequestPlan {
  return { method: 'GET', path: `/v1/setup-links/${encodeURIComponent(id)}` };
}

export function planSetupLinkRevoke(id: string): RequestPlan {
  return { method: 'POST', path: `/v1/setup-links/${encodeURIComponent(id)}/revoke` };
}

export function registerSetupLinkCommands(program: Command, ctx: () => Context): void {
  const setupLinks = program
    .command('setup-links')
    .description('Hosted connect links your customers open to link an account');

  setupLinks
    .command('create')
    .description('Create a setup link for one customer and channel')
    .requiredOption('--channel <channel>', `Channel: ${CHANNELS.join(' | ')}`)
    .requiredOption('--customer <ref>', 'Your external_customer_id for this customer')
    .option('--name <name>', 'Human name for the customer, shown in the flow')
    .option('--return-url <url>', 'Where to send the customer when the flow succeeds')
    .option('--failure-url <url>', 'Where to send the customer when the flow fails')
    .option('--language <code>', 'UI language of the hosted flow, e.g. es')
    .option('--theme-primary <hex>', 'Brand colour of the hosted flow, e.g. #16a34a')
    .option('--reconnect <connectionId>', 'Reconnect an existing connection instead of creating one')
    .option('--connection-types <list>', 'WhatsApp only: coexistence,dedicated')
    .option('--open', 'Open the resulting URL in your browser', false)
    .action(async (options: SetupLinkCreateOptions & { open?: boolean }) => {
      const context = ctx();
      const body = await context.api.request<Record<string, unknown>>(planSetupLinkCreate(options));
      const link = unwrapOne(body, 'setupLink');
      context.out.emit(body, () => {
        context.out.success('Setup link created.');
        context.out.keyValue([
          ['id', link.id ?? link.setupId],
          ['url', link.url],
          ['status', link.status],
          ['setup status', link.setupStatus],
          ['expires at', link.expiresAt],
        ]);
        context.out.info('Send that URL to your customer — it works on mobile too.');
      });
      if (options.open && typeof link.url === 'string') openUrl(link.url);
    });

  setupLinks
    .command('get <id>')
    .description('Show a setup link and whether the customer completed it')
    .action(async (id: string) => {
      const context = ctx();
      const body = await context.api.request<Record<string, unknown>>(planSetupLinkGet(id));
      context.out.emit(body, () => {
        context.out.keyValue(Object.entries(unwrapOne(body, 'setupLink')));
      });
    });

  setupLinks
    .command('revoke <id>')
    .description('Revoke a setup link so it can no longer be used')
    .action(async (id: string) => {
      const context = ctx();
      const body = await context.api.request(planSetupLinkRevoke(id));
      context.out.emit(body ?? { id, status: 'revoked' }, () => {
        context.out.success(`Setup link ${id} revoked.`);
      });
    });
}
