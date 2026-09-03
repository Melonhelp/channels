/**
 * Minimal Express receiver for Melonhelp Channels.
 *
 *   POST /webhooks/channels   verify → auto-reply → 200
 *   GET  /health              liveness
 *
 * Run it:
 *   cp .env.example .env && node --env-file=.env --experimental-strip-types src/server.ts
 */
import { Channels, WindowExpiredError, ChannelsError } from '@melonhelp/channels-sdk';
import {
  express as channelsWebhook,
  isEventType,
  type ChannelsWebhookEvent,
} from '@melonhelp/channels-webhooks';
import express from 'express';

const PORT = Number(process.env.PORT ?? 4000);
const WEBHOOK_SECRET = requiredEnv('CHANNELS_WEBHOOK_SECRET');

const channels = new Channels({
  apiKey: requiredEnv('CHANNELS_API_KEY'),
  baseUrl: process.env.CHANNELS_API_URL,
});

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      channelsEvent?: ChannelsWebhookEvent;
    }
  }
}

const app = express();

/**
 * Deliveries already handled, by `webhook-id` (`dlv_…`). Channels retries for
 * ~3 days, so the same id can arrive more than once — deduplicate on it.
 * In production this belongs in your database with a unique index.
 */
const processed = new Set<string>();

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

app.post(
  '/webhooks/channels',
  // The signature covers the RAW bytes. `express.json()` would destroy them,
  // so parse this one route as a buffer.
  express.raw({ type: 'application/json', limit: '5mb' }),
  // Verifies webhook-id / webhook-timestamp / webhook-signature and sets
  // req.channelsEvent. On failure it answers 401 (bad signature) or 400.
  channelsWebhook(WEBHOOK_SECRET),
  (req, res) => {
    const event = req.channelsEvent;
    if (!event) {
      res.status(400).json({ error: 'no_event' });
      return;
    }

    if (processed.has(event.id)) {
      res.json({ received: true, duplicate: true });
      return;
    }
    processed.add(event.id);

    // Acknowledge immediately, then do the work. Channels waits ~30s and a slow
    // 200 is worse than a fast one: it delays every other delivery in the queue.
    res.json({ received: true });

    void handle(event).catch((error) => {
      console.error(`[channels] handler failed for ${event.type}`, error);
    });
  },
);

async function handle(event: ChannelsWebhookEvent): Promise<void> {
  switch (event.type) {
    case 'message.received': {
      const { connection, contact, message, window } = event.data;
      console.log(`[${connection.channel}] ${contact.name ?? contact.peerId}: ${message.text}`);

      if (message.media.length > 0) {
        // Media URLs need your API key: GET /v1/media/:id (channels.media.download).
        console.log(`  ${message.media.length} attachment(s): ${message.media.map((m) => m.kind).join(', ')}`);
      }

      if (!window.open) {
        console.warn(`  window is ${window.state} — a plain reply would be rejected`);
        return;
      }

      await reply(connection.id, message.from.id, `Thanks! We got: "${message.text}"`);
      return;
    }

    case 'message.echo':
      // Written by your own team from the native app. Never reply to these.
      console.log(`[${event.data.connection.channel}] echo: ${event.data.message.text}`);
      return;

    case 'conversation.window_expiring': {
      const { contact, window } = event.data;
      console.warn(`Window for ${contact.peerId} closes at ${window.expiresAt} — last chance to reply`);
      return;
    }

    case 'conversation.window_closed':
      console.warn(`Window closed for ${event.data.contact.peerId}. WhatsApp: only a template reopens it.`);
      return;

    case 'message.status':
      if (event.data.delivery.status === 'failed') {
        console.error(`Send failed: ${event.data.delivery.outboundMessageId} — ${event.data.delivery.error}`);
      }
      return;

    case 'connection.token_expiring':
      console.warn(
        `Connection ${event.data.connection.id} expires in ${event.data.token.daysLeft} days — ` +
          'create a setup link with reconnectConnectionId.',
      );
      return;

    case 'connection.updated':
      console.log(`Connection ${event.data.connection.id} → ${event.data.change.status}`);
      return;

    case 'ping':
      console.log('ping received — signature and URL are good');
      return;

    default:
      if (isEventType(event, 'comment.received')) {
        console.log(`Instagram comment from @${event.data.comment.from.username}: ${event.data.comment.text}`);
      }
      return;
  }
}

async function reply(connectionId: string, to: string, text: string): Promise<void> {
  try {
    const sent = await channels.messages.send({ connectionId, to, text });
    console.log(`  → queued ${sent.id}`);
  } catch (error) {
    // 422: the 24h service window closed between the event and our reply.
    if (error instanceof WindowExpiredError) {
      console.warn('  → window_expired: send a WhatsApp template, or wait for the next inbound.');
      return;
    }
    // 401 unauthorized, 404 connection_not_found, 409 idempotency_key_reused, …
    if (error instanceof ChannelsError) {
      console.error(`  → ${error.code}: ${error.message}`);
      return;
    }
    throw error;
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Copy .env.example to .env and fill it in.`);
  return value;
}

app.listen(PORT, () => {
  console.log(`Channels webhook receiver on http://localhost:${PORT}/webhooks/channels`);
});
