import { Command } from 'commander';
import { registerAuthCommands } from './commands/auth.js';
import { registerConnectionCommands } from './commands/connections.js';
import { registerCustomerCommands } from './commands/customers.js';
import { registerEventCommands } from './commands/events.js';
import { registerInstagramCommands } from './commands/instagram.js';
import { registerListenCommand } from './commands/listen.js';
import { registerMessageCommands } from './commands/messages.js';
import { registerSetupLinkCommands } from './commands/setup-links.js';
import { registerWebhookCommands } from './commands/webhook.js';
import { registerWhatsappCommands } from './commands/whatsapp.js';
import { createContext, type Context, type ContextDeps, type GlobalOptions } from './context.js';

export const VERSION = '0.1.0';

export interface ProgramDeps extends ContextDeps {
  /** Overrides the whole context. Used by the tests. */
  createContext?: (options: GlobalOptions) => Context;
}

export function buildProgram(deps: ProgramDeps = {}): Command {
  const program = new Command();

  program
    .name('channels')
    .description(
      'Melonhelp Channels — one API for WhatsApp, Instagram, Slack and Email.\n' +
        'Docs: https://github.com/melonhelp/channels/tree/main/docs',
    )
    .version(VERSION, '-v, --version', 'Print the CLI version')
    .option('--profile <name>', 'Configuration profile to use', undefined)
    .option('--json', 'Machine readable output', false)
    .option('--base-url <url>', 'Gateway base URL (overrides the profile and CHANNELS_API_URL)')
    .option('--api-key <key>', 'API key for this invocation (overrides the profile and CHANNELS_API_KEY)')
    .showHelpAfterError('(run `channels --help` for usage)')
    .enablePositionalOptions();

  const ctx = (): Context => {
    const options = program.opts<GlobalOptions>();
    if (deps.createContext) return deps.createContext(options);
    return createContext(options, deps);
  };

  registerAuthCommands(program, ctx);
  registerListenCommand(program, ctx);
  registerEventCommands(program, ctx);
  registerCustomerCommands(program, ctx);
  registerSetupLinkCommands(program, ctx);
  registerConnectionCommands(program, ctx);
  registerMessageCommands(program, ctx);
  registerWebhookCommands(program, ctx);
  registerInstagramCommands(program, ctx);
  registerWhatsappCommands(program, ctx);

  program.addHelpText(
    'after',
    `
Examples:
  $ channels login --api-key chk_ab12cd34_xxxxxxxx
  $ channels listen --forward-to http://localhost:3000/webhooks --events "message.*"
  $ channels trigger message.received
  $ channels setup-links create --channel instagram --customer acme --name "Acme" --open
  $ channels messages send --connection conn_x1 --to 678901234567 --text "Hi!"
  $ channels connections list --channel instagram --json | jq '.data[].id'

Environment:
  CHANNELS_API_KEY   API key, overrides the stored profile
  CHANNELS_API_URL   Gateway base URL
  CHANNELS_PROFILE   Profile name (same as --profile)
`,
  );

  return program;
}
