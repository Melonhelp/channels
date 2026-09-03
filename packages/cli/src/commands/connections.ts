import type { Command } from 'commander';
import type { RequestPlan } from '../api.js';
import type { Context } from '../context.js';
import { unwrapList, unwrapOne } from '../list.js';

export const CONNECTION_ACTIONS = ['disconnect', 'remove', 'resubscribe', 'health'] as const;
export type ConnectionAction = (typeof CONNECTION_ACTIONS)[number];

export function planConnectionsList(options: {
  channel?: string;
  customer?: string;
  limit?: string;
  cursor?: string;
}): RequestPlan {
  return {
    method: 'GET',
    path: '/v1/connections',
    query: {
      channel: options.channel,
      customer: options.customer,
      limit: options.limit,
      cursor: options.cursor,
    },
  };
}

export function planConnectionGet(id: string): RequestPlan {
  return { method: 'GET', path: `/v1/connections/${encodeURIComponent(id)}` };
}

export function planConnectionAction(id: string, action: ConnectionAction): RequestPlan {
  return { method: 'POST', path: `/v1/connections/${encodeURIComponent(id)}/${action}` };
}

export function planContactsList(connectionId: string, options: { limit?: string; cursor?: string } = {}): RequestPlan {
  return {
    method: 'GET',
    path: `/v1/connections/${encodeURIComponent(connectionId)}/contacts`,
    query: { limit: options.limit, cursor: options.cursor },
  };
}

export function planContactGet(connectionId: string, peerId: string): RequestPlan {
  return {
    method: 'GET',
    path: `/v1/connections/${encodeURIComponent(connectionId)}/contacts/${encodeURIComponent(peerId)}`,
  };
}

function windowLabel(win: Record<string, any> | undefined): string {
  if (!win) return '—';
  const state = win.state ?? (win.open ? 'open' : 'closed');
  const expires = win.expiresAt ?? win.humanAgentExpiresAt;
  return expires ? `${state} (until ${expires})` : String(state);
}

export function registerConnectionCommands(program: Command, ctx: () => Context): void {
  const connections = program
    .command('connections')
    .description('Connected accounts: an IG account, a WhatsApp number, a Slack workspace, an address');

  connections
    .command('list')
    .description('List connections routed to this project')
    .option('--channel <channel>', 'Filter by channel: instagram | whatsapp | slack | email')
    .option('--customer <ref>', 'Filter by external_customer_id')
    .option('--limit <n>', 'Page size')
    .option('--cursor <cursor>', 'Pagination cursor')
    .action(async (options: { channel?: string; customer?: string; limit?: string; cursor?: string }) => {
      const context = ctx();
      const body = await context.api.request(planConnectionsList(options));
      const rows = unwrapList(body, 'connections');
      context.out.emit(body, () => {
        context.out.table(rows, [
          { header: 'id', value: (row) => row.id },
          { header: 'channel', value: (row) => row.channel },
          { header: 'display name', value: (row) => row.displayName ?? row.externalId },
          { header: 'customer', value: (row) => row.customer?.ref ?? row.customerRef ?? '—' },
          { header: 'status', value: (row) => row.status },
        ], 'No connections yet — create a setup link to connect one.');
      });
    });

  connections
    .command('get <id>')
    .description('Show one connection')
    .action(async (id: string) => {
      const context = ctx();
      const body = await context.api.request<Record<string, unknown>>(planConnectionGet(id));
      context.out.emit(body, () => {
        context.out.keyValue(Object.entries(unwrapOne(body, 'connection')));
      });
    });

  for (const action of CONNECTION_ACTIONS) {
    const descriptions: Record<ConnectionAction, string> = {
      disconnect: 'Disconnect the account but keep its history',
      remove: 'Unsubscribe at the provider and delete the connection',
      resubscribe: 'Re-subscribe the account to our webhook at the provider',
      health: 'Run a live diagnosis (token expiry, provider subscription)',
    };
    connections
      .command(`${action} <id>`)
      .description(descriptions[action])
      .action(async (id: string) => {
        const context = ctx();
        const body = await context.api.request(planConnectionAction(id, action));
        context.out.emit(body ?? { ok: true }, () => {
          if (action === 'health') {
            const health = unwrapOne(body, 'health');
            context.out.keyValue(Object.entries(health));
            return;
          }
          context.out.success(`${action} done for ${id}.`);
        });
      });
  }

  const contacts = program
    .command('contacts')
    .description('People who have written to a connection, with their messaging window');

  contacts
    .command('list <connectionId>')
    .description('List contacts of a connection')
    .option('--limit <n>', 'Page size')
    .option('--cursor <cursor>', 'Pagination cursor')
    .action(async (connectionId: string, options: { limit?: string; cursor?: string }) => {
      const context = ctx();
      const body = await context.api.request(planContactsList(connectionId, options));
      const rows = unwrapList(body, 'contacts');
      context.out.emit(body, () => {
        context.out.table(rows, [
          { header: 'id', value: (row) => row.id },
          { header: 'peer id', value: (row) => row.peerId ?? row.externalId },
          { header: 'name', value: (row) => row.name ?? row.handle },
          { header: 'last inbound', value: (row) => row.lastInboundAt ?? row.window?.lastInboundAt },
          { header: 'window', value: (row) => windowLabel(row.window) },
        ], 'Nobody has written to this connection yet.');
      });
    });

  contacts
    .command('get <connectionId> <peerId>')
    .description('Show a contact and the state of its 24h window')
    .action(async (connectionId: string, peerId: string) => {
      const context = ctx();
      const body = await context.api.request<Record<string, any>>(planContactGet(connectionId, peerId));
      context.out.emit(body, () => {
        const contact = unwrapOne(body, 'contact');
        context.out.heading('Contact');
        context.out.keyValue(Object.entries(contact));
        context.out.print();
        context.out.heading('Window');
        const win = (body.window ?? contact.window ?? {}) as Record<string, unknown>;
        context.out.keyValue(Object.entries(win));
        if (win.state === 'closed' || win.open === false) {
          context.out.warn(
            'The window is closed: WhatsApp needs a template, Instagram needs the customer to write again (or --human-agent).',
          );
        }
      });
    });
}
