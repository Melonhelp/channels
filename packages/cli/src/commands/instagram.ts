import fs from 'node:fs';
import type { Command } from 'commander';
import type { RequestPlan } from '../api.js';
import type { Context } from '../context.js';
import { CliError } from '../errors.js';
import { unwrapList, unwrapOne } from '../list.js';
import { truncate } from '../util.js';

const base = (accountId: string) => `/v1/instagram/accounts/${encodeURIComponent(accountId)}`;

export function planIgAccountsList(options: { customer?: string } = {}): RequestPlan {
  return { method: 'GET', path: '/v1/instagram/accounts', query: { customer: options.customer } };
}

export function planIgAccountGet(id: string): RequestPlan {
  return { method: 'GET', path: base(id) };
}

export function planIgAccountAction(id: string, action: 'health' | 'refresh-token' | 'resubscribe'): RequestPlan {
  return { method: 'POST', path: `${base(id)}/${action}` };
}

export function planIgCommentsList(id: string, options: { since?: string; limit?: string } = {}): RequestPlan {
  return { method: 'GET', path: `${base(id)}/comments`, query: { since: options.since, limit: options.limit } };
}

export function planIgCommentAction(
  id: string,
  commentId: string,
  action: 'reply' | 'hide' | 'unhide' | 'private-reply',
  text?: string,
): RequestPlan {
  return {
    method: 'POST',
    path: `${base(id)}/comments/${encodeURIComponent(commentId)}/${action}`,
    body: text === undefined ? undefined : { text },
  };
}

export type IgConfigResource = 'ice-breakers' | 'persistent-menu';

export function planIgConfigGet(id: string, resource: IgConfigResource): RequestPlan {
  return { method: 'GET', path: `${base(id)}/${resource}` };
}

export function planIgConfigSet(id: string, resource: IgConfigResource, payload: unknown): RequestPlan {
  return { method: 'PUT', path: `${base(id)}/${resource}`, body: payload };
}

export function planIgConfigDelete(id: string, resource: IgConfigResource): RequestPlan {
  return { method: 'DELETE', path: `${base(id)}/${resource}` };
}

export function planIgProfile(id: string): RequestPlan {
  return { method: 'GET', path: `${base(id)}/profile` };
}

function readJsonFile(file: string): unknown {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    throw new CliError(`Could not read ${file}.`);
  }
  try {
    return JSON.parse(raw);
  } catch (cause) {
    throw new CliError(`${file} is not valid JSON: ${(cause as Error).message}`);
  }
}

function registerConfigResource(
  parent: Command,
  name: string,
  resource: IgConfigResource,
  label: string,
  example: string,
  ctx: () => Context,
): void {
  const group = parent.command(name).description(`${label} of an Instagram account`);

  group
    .command('get <accountId>')
    .description(`Show the ${label.toLowerCase()}`)
    .action(async (accountId: string) => {
      const context = ctx();
      const body = await context.api.request(planIgConfigGet(accountId, resource));
      context.out.emit(body, () => context.out.raw(`${JSON.stringify(body, null, 2)}\n`));
    });

  group
    .command('set <accountId> <file>')
    .description(`Replace the ${label.toLowerCase()} with the contents of a JSON file — ${example}`)
    .action(async (accountId: string, file: string) => {
      const context = ctx();
      const payload = readJsonFile(file);
      const body = await context.api.request(planIgConfigSet(accountId, resource, payload));
      context.out.emit(body ?? { ok: true }, () => context.out.success(`${label} updated for ${accountId}.`));
    });

  group
    .command('delete <accountId>')
    .description(`Remove the ${label.toLowerCase()}`)
    .action(async (accountId: string) => {
      const context = ctx();
      const body = await context.api.request(planIgConfigDelete(accountId, resource));
      context.out.emit(body ?? { ok: true }, () => context.out.success(`${label} removed for ${accountId}.`));
    });
}

export function registerInstagramCommands(program: Command, ctx: () => Context): void {
  const instagram = program.command('instagram').description('Instagram-specific operations');

  const accounts = instagram.command('accounts').description('Connected Instagram accounts');

  accounts
    .command('list')
    .description('List connected Instagram accounts')
    .option('--customer <ref>', 'Filter by external_customer_id')
    .action(async (options: { customer?: string }) => {
      const context = ctx();
      const body = await context.api.request(planIgAccountsList(options));
      const rows = unwrapList(body, 'accounts');
      context.out.emit(body, () => {
        context.out.table(rows, [
          { header: 'id', value: (row) => row.id },
          { header: 'username', value: (row) => row.username ?? row.displayName },
          { header: 'customer', value: (row) => row.customer?.ref ?? row.customerRef ?? '—' },
          { header: 'status', value: (row) => row.status },
          { header: 'token expires', value: (row) => row.tokenExpiresAt ?? row.health?.tokenExpiresAt ?? '—' },
        ], 'No Instagram accounts connected yet.');
      });
    });

  accounts
    .command('get <accountId>')
    .description('Show one Instagram account')
    .action(async (accountId: string) => {
      const context = ctx();
      const body = await context.api.request<Record<string, unknown>>(planIgAccountGet(accountId));
      context.out.emit(body, () => context.out.keyValue(Object.entries(unwrapOne(body, 'account'))));
    });

  const accountActions: Array<[('health' | 'refresh-token' | 'resubscribe'), string]> = [
    ['health', 'Diagnose the account: token expiry and provider subscription'],
    ['refresh-token', 'Refresh the long-lived Instagram token now'],
    ['resubscribe', 'Re-subscribe the account to our webhook at Meta'],
  ];
  for (const [action, description] of accountActions) {
    accounts
      .command(`${action} <accountId>`)
      .description(description)
      .action(async (accountId: string) => {
        const context = ctx();
        const body = await context.api.request(planIgAccountAction(accountId, action));
        context.out.emit(body ?? { ok: true }, () => {
          if (action === 'health') {
            context.out.keyValue(Object.entries(unwrapOne(body, 'health')));
            return;
          }
          context.out.success(`${action} done for ${accountId}.`);
        });
      });
  }

  accounts
    .command('profile <accountId>')
    .description('Show the public profile Meta reports for this account')
    .action(async (accountId: string) => {
      const context = ctx();
      const body = await context.api.request(planIgProfile(accountId));
      context.out.emit(body, () => context.out.keyValue(Object.entries(unwrapOne(body, 'profile'))));
    });

  const comments = instagram.command('comments').description('Comments and mentions on posts');

  comments
    .command('list <accountId>')
    .description('List comments received by an account')
    .option('--since <iso>', 'Only comments after this ISO timestamp')
    .option('--limit <n>', 'Page size')
    .action(async (accountId: string, options: { since?: string; limit?: string }) => {
      const context = ctx();
      const body = await context.api.request(planIgCommentsList(accountId, options));
      const rows = unwrapList(body, 'comments');
      context.out.emit(body, () => {
        context.out.table(rows, [
          { header: 'id', value: (row) => row.id ?? row.providerCommentId },
          { header: 'kind', value: (row) => row.kind },
          { header: 'from', value: (row) => row.from?.username ?? row.from?.id },
          { header: 'text', value: (row) => (row.text ? truncate(String(row.text), 48) : '—') },
          { header: 'received', value: (row) => row.receivedAt ?? row.timestamp },
        ], 'No comments in that range.');
      });
    });

  comments
    .command('reply <accountId> <commentId>')
    .description('Reply publicly under the comment')
    .requiredOption('--text <text>', 'Reply body')
    .action(async (accountId: string, commentId: string, options: { text: string }) => {
      const context = ctx();
      const body = await context.api.request(planIgCommentAction(accountId, commentId, 'reply', options.text));
      context.out.emit(body ?? { ok: true }, () => context.out.success('Public reply queued.'));
    });

  comments
    .command('private-reply <accountId> <commentId>')
    .description('Open a DM from a comment (one shot, within 7 days of the comment)')
    .requiredOption('--text <text>', 'Message body')
    .action(async (accountId: string, commentId: string, options: { text: string }) => {
      const context = ctx();
      const body = await context.api.request(
        planIgCommentAction(accountId, commentId, 'private-reply', options.text),
      );
      context.out.emit(body ?? { ok: true }, () => {
        context.out.success('Private reply queued.');
        context.out.info('Meta allows one private reply per comment, and only once.');
      });
    });

  for (const action of ['hide', 'unhide'] as const) {
    comments
      .command(`${action} <accountId> <commentId>`)
      .description(`${action === 'hide' ? 'Hide' : 'Unhide'} a comment on the post`)
      .action(async (accountId: string, commentId: string) => {
        const context = ctx();
        const body = await context.api.request(planIgCommentAction(accountId, commentId, action));
        context.out.emit(body ?? { ok: true }, () => context.out.success(`Comment ${action}d.`));
      });
  }

  registerConfigResource(
    instagram,
    'ice-breakers',
    'ice-breakers',
    'Ice breakers',
    'e.g. [{ "question": "Shipping?", "payload": "SHIPPING" }]',
    ctx,
  );
  registerConfigResource(
    instagram,
    'menu',
    'persistent-menu',
    'Persistent menu',
    'e.g. [{ "type": "postback", "title": "Talk to a human", "payload": "HUMAN" }]',
    ctx,
  );
}
