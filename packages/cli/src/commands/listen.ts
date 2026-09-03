import type { Command } from 'commander';
import type { Context } from '../context.js';
import { CliError } from '../errors.js';
import { setProfile } from '../config.js';
import {
  createListenState,
  describeEvent,
  extractEvents,
  matchesFilter,
  parseFilters,
  selectNewEvents,
  toEnvelope,
  type ListenState,
} from '../events.js';
import { planEventsList } from './events.js';
import { buildWebhookHeaders, generateSecret } from '../signing.js';
import { colors } from '../output.js';
import { formatMs, truncate } from '../util.js';

export interface ListenOptions {
  forwardTo?: string;
  events?: string;
  since?: string;
  replay?: boolean;
  secret?: string;
  printOnly?: boolean;
  connection?: string;
  interval: string;
  limit: string;
  timeout: string;
}

interface Summary {
  received: number;
  delivered: number;
  failed: number;
  skipped: number;
  totalLatency: number;
  byType: Map<string, number>;
}

const REPLAY_DEFAULT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Resolves the local signing secret, persisting a generated one so it stays stable. */
export function resolveListenSecret(context: Context, override?: string): { secret: string; created: boolean } {
  if (override) return { secret: override, created: false };
  const fromEnv = process.env.CHANNELS_WEBHOOK_SECRET;
  if (fromEnv) return { secret: fromEnv, created: false };
  if (context.profile.listenSecret) return { secret: context.profile.listenSecret, created: false };
  const secret = generateSecret();
  setProfile(context.profileName, { listenSecret: secret });
  return { secret, created: true };
}

export function initialCursor(options: Pick<ListenOptions, 'since' | 'replay'>, now = new Date()): string {
  if (options.since) return options.since;
  if (options.replay) return new Date(now.getTime() - REPLAY_DEFAULT_WINDOW_MS).toISOString();
  return now.toISOString();
}

export function registerListenCommand(program: Command, ctx: () => Context): void {
  program
    .command('listen')
    .description('Stream live events to a local URL, signed exactly like production — no tunnel needed')
    .option('--forward-to <url>', 'Local endpoint that receives the events, e.g. http://localhost:3000/webhooks')
    .option('--events <list>', 'Comma separated filter with globs, e.g. "message.*,comment.received"')
    .option('--since <iso>', 'Start from this ISO timestamp instead of "now"')
    .option('--replay', 'Start from 24h ago (unless --since is given) so past events are re-delivered', false)
    .option('--secret <whsec>', 'Signing secret to use instead of the profile one')
    .option('--print-only', 'Print events without forwarding them anywhere', false)
    .option('--connection <id>', 'Only events of this connection')
    .option('--interval <ms>', 'Polling interval in milliseconds', '1000')
    .option('--limit <n>', 'Events fetched per poll', '50')
    .option('--timeout <ms>', 'Timeout for each local delivery', '15000')
    .action(async (options: ListenOptions) => {
      const context = ctx();
      if (!options.forwardTo && !options.printOnly) {
        throw new CliError('Nothing to forward to.', {
          hint: 'Pass --forward-to http://localhost:3000/webhooks, or --print-only to just watch.',
        });
      }

      const filters = parseFilters(options.events);
      const interval = Math.max(200, Number(options.interval) || 1000);
      const limit = Math.max(1, Number(options.limit) || 50);
      const timeout = Math.max(1000, Number(options.timeout) || 15000);
      const { secret, created } = options.printOnly
        ? { secret: '', created: false }
        : resolveListenSecret(context, options.secret);

      let state: ListenState = createListenState(initialCursor(options));
      const summary: Summary = {
        received: 0,
        delivered: 0,
        failed: 0,
        skipped: 0,
        totalLatency: 0,
        byType: new Map(),
      };

      if (!context.json) {
        context.out.heading('Melonhelp Channels — listening');
        context.out.keyValue([
          ['project', context.baseUrl],
          ['forwarding to', options.forwardTo ?? '(print only)'],
          ['events', filters.length > 0 ? filters.join(', ') : 'all'],
          ['since', state.cursor ?? 'now'],
        ]);
        if (!options.printOnly) {
          context.out.print();
          context.out.print(`${colors.bold('Signing secret')} ${colors.green(secret)}`);
          context.out.print(
            colors.dim('Put it in your .env as CHANNELS_WEBHOOK_SECRET — your handler verifies it exactly like production.'),
          );
          if (created) context.out.print(colors.dim('(generated and saved to this profile, so it stays the same next time)'));
        }
        context.out.print();
        context.out.print(colors.dim('Waiting for events… Ctrl+C to stop.'));
      }

      let running = true;
      let wake: (() => void) | undefined;
      const stop = () => {
        running = false;
        wake?.();
      };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);

      let consecutiveErrors = 0;

      while (running) {
        try {
          const body = await context.api.request(
            planEventsList({
              since: state.cursor,
              connection: options.connection,
              limit: String(limit),
            }),
          );
          consecutiveErrors = 0;
          const { events, cursor } = extractEvents(body);
          const selection = selectNewEvents(state, events, cursor);
          state = selection.state;

          for (const rawEvent of selection.fresh) {
            const envelope = toEnvelope(rawEvent);
            if (!matchesFilter(envelope.type, filters)) {
              summary.skipped += 1;
              continue;
            }
            summary.received += 1;
            summary.byType.set(envelope.type, (summary.byType.get(envelope.type) ?? 0) + 1);
            const labels = describeEvent(envelope);

            if (options.printOnly || !options.forwardTo) {
              if (context.json) {
                context.out.raw(`${JSON.stringify(envelope)}\n`);
              } else {
                context.out.print(
                  `${colors.dim(new Date().toLocaleTimeString())}  ${colors.cyan(envelope.type.padEnd(28))} ${colors.dim(
                    `conn=${truncate(labels.connection, 22)} contact=${truncate(labels.contact, 22)}`,
                  )}`,
                );
              }
              continue;
            }

            const payload = JSON.stringify(envelope);
            const headers = buildWebhookHeaders({
              id: envelope.id,
              type: envelope.type,
              body: payload,
              secret,
            });
            const started = Date.now();
            let statusLabel: string;
            let ok = false;
            try {
              const response = await fetch(options.forwardTo, {
                method: 'POST',
                headers,
                body: payload,
                signal: AbortSignal.timeout(timeout),
              });
              ok = response.ok;
              statusLabel = String(response.status);
            } catch (cause) {
              statusLabel = (cause as Error).name === 'TimeoutError' ? 'timeout' : 'unreachable';
            }
            const latency = Date.now() - started;
            summary.totalLatency += latency;
            if (ok) summary.delivered += 1;
            else summary.failed += 1;

            if (context.json) {
              context.out.raw(
                `${JSON.stringify({ event: envelope, forwarded: { status: statusLabel, ms: latency } })}\n`,
              );
            } else {
              const status = ok ? colors.green(statusLabel) : colors.red(statusLabel);
              context.out.print(
                `${colors.dim(new Date().toLocaleTimeString())}  ${colors.cyan(envelope.type.padEnd(28))} ${colors.dim(
                  `conn=${truncate(labels.connection, 22)} contact=${truncate(labels.contact, 22)}`,
                )}  → ${status} ${colors.dim(formatMs(latency))}`,
              );
              if (!ok) {
                context.out.print(
                  colors.dim(`    ${options.forwardTo} did not accept the delivery — is your handler running?`),
                );
              }
            }
          }
        } catch (cause) {
          consecutiveErrors += 1;
          if (!context.json) {
            context.out.warn(`Poll failed: ${(cause as Error).message}`);
          }
          if (consecutiveErrors >= 5) {
            context.out.error('Giving up after 5 consecutive polling failures.');
            break;
          }
        }

        if (!running) break;
        const backoff = consecutiveErrors > 0 ? interval * Math.min(consecutiveErrors, 5) : interval;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, backoff);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = undefined;
      }

      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);

      const average = summary.received > 0 ? summary.totalLatency / summary.received : 0;
      const report = {
        received: summary.received,
        delivered: summary.delivered,
        failed: summary.failed,
        skippedByFilter: summary.skipped,
        averageLatencyMs: Math.round(average),
        byType: Object.fromEntries(summary.byType),
        cursor: state.cursor,
      };
      context.out.emit(report, () => {
        context.out.print();
        context.out.heading('Summary');
        context.out.keyValue([
          ['events', summary.received],
          ['delivered (2xx)', summary.delivered],
          ['failed', summary.failed],
          ['skipped by filter', summary.skipped],
          ['avg latency', formatMs(average)],
        ]);
        if (summary.byType.size > 0) {
          context.out.print();
          context.out.keyValue([...summary.byType.entries()]);
        }
      });
    });
}
