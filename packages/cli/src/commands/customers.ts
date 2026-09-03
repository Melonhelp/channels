import type { Command } from 'commander';
import type { RequestPlan } from '../api.js';
import type { Context } from '../context.js';
import { unwrapList } from '../list.js';

export function planCustomersList(options: { limit?: string; cursor?: string }): RequestPlan {
  return {
    method: 'GET',
    path: '/v1/customers',
    query: { limit: options.limit, cursor: options.cursor },
  };
}

export function planCustomersGet(ref: string): RequestPlan {
  return { method: 'GET', path: `/v1/customers/${encodeURIComponent(ref)}` };
}

export function registerCustomerCommands(program: Command, ctx: () => Context): void {
  const customers = program.command('customers').description('Customers (your end tenants)');

  customers
    .command('list')
    .description('List the customers of this project')
    .option('--limit <n>', 'Page size')
    .option('--cursor <cursor>', 'Pagination cursor')
    .action(async (options: { limit?: string; cursor?: string }) => {
      const context = ctx();
      const body = await context.api.request(planCustomersList(options));
      const rows = unwrapList(body, 'customers');
      context.out.emit(body, () => {
        context.out.table(rows, [
          { header: 'id', value: (row) => row.id },
          { header: 'ref', value: (row) => row.ref ?? row.externalCustomerId },
          { header: 'name', value: (row) => row.name },
          { header: 'connections', value: (row) => row.connectionCount ?? '—' },
        ], 'No customers yet.');
      });
    });

  customers
    .command('get <ref>')
    .description('Show one customer by external_customer_id (ref)')
    .action(async (ref: string) => {
      const context = ctx();
      const body = await context.api.request<Record<string, unknown>>(planCustomersGet(ref));
      context.out.emit(body, () => {
        const customer = (body.customer ?? body) as Record<string, unknown>;
        context.out.keyValue(Object.entries(customer));
      });
    });
}
