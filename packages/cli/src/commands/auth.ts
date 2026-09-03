import fs from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { ApiClient, type RequestPlan } from '../api.js';
import { DEFAULT_BASE_URL, DOCS_URL, setProfile } from '../config.js';
import type { Context } from '../context.js';
import { CliError } from '../errors.js';
import { generateSecret } from '../signing.js';
import { openUrl } from '../util.js';

export const planMe: RequestPlan = { method: 'GET', path: '/v1/me' };

interface MeResponse {
  project?: { id?: string; name?: string };
  webhookUrl?: string | null;
  webhookPausedAt?: string | null;
  usage?: Record<string, unknown>;
  [key: string]: unknown;
}

function webhookStatus(me: MeResponse): string {
  if (!me.webhookUrl) return 'not configured';
  return me.webhookPausedAt ? `paused since ${me.webhookPausedAt}` : 'active';
}

export function registerAuthCommands(program: Command, ctx: () => Context): void {
  program
    .command('login')
    .description('Store an API key for a profile and validate it against the gateway')
    .option('--api-key <key>', 'API key (chk_…); prompted for when omitted')
    .action(async (options: { apiKey?: string }) => {
      const context = ctx();
      let apiKey = options.apiKey ?? process.env.CHANNELS_API_KEY;
      if (!apiKey) {
        if (!process.stdin.isTTY) {
          throw new CliError('No API key given and stdin is not a terminal.', {
            hint: 'Pass --api-key chk_… or set CHANNELS_API_KEY.',
          });
        }
        const prompts = await import('@clack/prompts');
        prompts.intro('Melonhelp Channels');
        const answer = await prompts.password({
          message: `API key for profile "${context.profileName}"`,
          validate: (value) => (value && value.length > 8 ? undefined : 'That does not look like an API key.'),
        });
        if (prompts.isCancel(answer)) {
          prompts.cancel('Cancelled.');
          return;
        }
        apiKey = String(answer);
      }

      // Validate before writing anything to disk.
      const api = new ApiClient({ baseUrl: context.baseUrl, apiKey });
      const me = await api.request<MeResponse>(planMe);

      const stored = setProfile(context.profileName, {
        apiKey,
        baseUrl: context.baseUrl === DEFAULT_BASE_URL ? undefined : context.baseUrl,
        listenSecret: context.profile.listenSecret ?? generateSecret(),
      });

      context.out.emit({ profile: context.profileName, baseUrl: context.baseUrl, me }, () => {
        context.out.success(
          `Logged in to ${me.project?.name ?? me.project?.id ?? 'your project'} as profile "${context.profileName}".`,
        );
        context.out.keyValue([
          ['base url', context.baseUrl],
          ['webhook', webhookStatus(me)],
          ['listen secret', stored.listenSecret ?? '—'],
        ]);
        context.out.info('Next: `channels whoami`, then `channels listen --forward-to http://localhost:3000/webhooks`.');
      });
    });

  program
    .command('whoami')
    .description('Show the project, usage and webhook status for the current profile')
    .action(async () => {
      const context = ctx();
      const me = await context.api.request<MeResponse>(planMe);
      context.out.emit(me, () => {
        context.out.heading('Project');
        context.out.keyValue([
          ['profile', context.profileName],
          ['base url', context.baseUrl],
          ['project', me.project?.name ?? '—'],
          ['project id', me.project?.id ?? '—'],
          ['webhook url', me.webhookUrl ?? '—'],
          ['webhook', webhookStatus(me)],
        ]);
        if (me.usage && typeof me.usage === 'object') {
          context.out.print();
          context.out.heading('Usage');
          context.out.keyValue(Object.entries(me.usage));
        }
      });
    });

  program
    .command('init')
    .description('Write a .env snippet for this project and print the next steps')
    .option('--dir <path>', 'Directory to write .env into', process.cwd())
    .option('--print', 'Print the snippet instead of writing it', false)
    .action(async (options: { dir: string; print?: boolean }) => {
      const context = ctx();
      const secret = context.profile.listenSecret ?? generateSecret();
      if (!context.profile.listenSecret) {
        setProfile(context.profileName, { listenSecret: secret });
      }
      const lines = [
        '# Melonhelp Channels',
        `CHANNELS_API_URL=${context.baseUrl}`,
        `CHANNELS_API_KEY=${context.apiKey ?? 'chk_replace_me'}`,
        '# Secret used by `channels listen` to sign forwarded events locally.',
        `CHANNELS_WEBHOOK_SECRET=${secret}`,
      ];
      const snippet = `${lines.join('\n')}\n`;
      const target = path.join(options.dir, '.env');

      let action: 'printed' | 'created' | 'appended' | 'skipped' = 'printed';
      if (!options.print) {
        if (!fs.existsSync(target)) {
          fs.writeFileSync(target, snippet, { mode: 0o600 });
          action = 'created';
        } else {
          const current = fs.readFileSync(target, 'utf8');
          const missing = lines.filter((line) => {
            const key = line.split('=')[0];
            return key && !line.startsWith('#') && !current.includes(`${key}=`);
          });
          if (missing.length > 0) {
            fs.appendFileSync(target, `\n# Melonhelp Channels\n${missing.join('\n')}\n`);
            action = 'appended';
          } else {
            action = 'skipped';
          }
        }
      }

      context.out.emit({ file: target, action, snippet }, () => {
        if (action === 'printed') {
          context.out.raw(snippet);
        } else if (action === 'skipped') {
          context.out.info(`${target} already has the Channels variables — nothing to do.`);
        } else {
          context.out.success(`${action === 'created' ? 'Created' : 'Updated'} ${target}`);
        }
        context.out.print();
        context.out.heading('Next steps');
        context.out.print('  1. channels login                      # if you have not yet');
        context.out.print('  2. channels listen --forward-to http://localhost:3000/webhooks');
        context.out.print('  3. channels trigger message.received   # in another terminal');
        context.out.print('  4. Verify the signature with @melonhelp/channels-webhooks');
      });
    });

  program
    .command('docs')
    .description('Open the Melonhelp Channels documentation')
    .option('--no-open', 'Only print the URL')
    .action((options: { open?: boolean }) => {
      const context = ctx();
      context.out.emit({ url: DOCS_URL }, () => {
        context.out.print(DOCS_URL);
      });
      if (options.open !== false) openUrl(DOCS_URL);
    });
}
