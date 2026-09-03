import type { Command } from 'commander';
import type { RequestPlan } from '../api.js';
import type { Context } from '../context.js';
import { unwrapList, unwrapOne } from '../list.js';

const conn = (id: string) => `/v1/whatsapp/connections/${encodeURIComponent(id)}`;

export const planWaTemplateExamples: RequestPlan = {
  method: 'GET',
  path: '/v1/whatsapp/templates/examples',
};

export function planWaTemplatesList(connectionId: string): RequestPlan {
  return { method: 'GET', path: `${conn(connectionId)}/templates` };
}

export function planWaTemplateCreate(
  connectionId: string,
  options: { example?: string; file?: unknown },
): RequestPlan {
  const body = options.file ?? { example: options.example };
  return { method: 'POST', path: `${conn(connectionId)}/templates`, body };
}

export function planWaResolve(connectionId: string, phone?: string): RequestPlan {
  return {
    method: 'POST',
    path: `${conn(connectionId)}/resolve`,
    body: phone ? { phone } : {},
  };
}

export function registerWhatsappCommands(program: Command, ctx: () => Context): void {
  const whatsapp = program.command('whatsapp').description('WhatsApp-specific operations');

  const templates = whatsapp.command('templates').description('Message templates (needed outside the 24h window)');

  templates
    .command('examples')
    .description('List the ready-made templates Channels can create for you')
    .action(async () => {
      const context = ctx();
      const body = await context.api.request(planWaTemplateExamples);
      const rows = unwrapList(body, 'examples');
      context.out.emit(body, () => {
        context.out.table(rows, [
          { header: 'name', value: (row) => row.name ?? row.id },
          { header: 'category', value: (row) => row.category },
          { header: 'language', value: (row) => row.language },
          { header: 'body', value: (row) => row.body ?? row.description },
        ], 'No examples published.');
        context.out.info('Create one with `channels whatsapp templates create <conn> --example <name>`.');
      });
    });

  templates
    .command('list <connectionId>')
    .description('List the templates of a WhatsApp connection, with their approval status')
    .action(async (connectionId: string) => {
      const context = ctx();
      const body = await context.api.request(planWaTemplatesList(connectionId));
      const rows = unwrapList(body, 'templates');
      context.out.emit(body, () => {
        context.out.table(rows, [
          { header: 'name', value: (row) => row.name },
          { header: 'language', value: (row) => row.language },
          { header: 'category', value: (row) => row.category },
          { header: 'status', value: (row) => row.status },
        ], 'This connection has no templates yet.');
      });
    });

  templates
    .command('create <connectionId>')
    .description('Create a template from one of the built-in examples')
    .requiredOption('--example <name>', 'Example name, e.g. ticket_creado')
    .action(async (connectionId: string, options: { example: string }) => {
      const context = ctx();
      const body = await context.api.request<Record<string, unknown>>(
        planWaTemplateCreate(connectionId, { example: options.example }),
      );
      context.out.emit(body ?? { ok: true }, () => {
        const template = unwrapOne(body, 'template');
        context.out.success(`Template "${template.name ?? options.example}" submitted to Meta.`);
        context.out.info('Approval usually takes a few minutes; check with `whatsapp templates list`.');
      });
    });

  whatsapp
    .command('resolve <connectionId>')
    .description('Resolve a phone number against WhatsApp (is it registered? what is its wa_id?)')
    .option('--phone <e164>', 'Phone number in E.164, e.g. +5491133334444')
    .action(async (connectionId: string, options: { phone?: string }) => {
      const context = ctx();
      const body = await context.api.request<Record<string, unknown>>(
        planWaResolve(connectionId, options.phone),
      );
      context.out.emit(body, () => context.out.keyValue(Object.entries(unwrapOne(body, 'result'))));
    });
}
