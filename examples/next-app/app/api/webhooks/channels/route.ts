import {
  WebhookVerificationError,
  isEventType,
  next as channelsWebhook,
  type ChannelsWebhookEvent,
} from '@melonhelp/channels-webhooks';

import { channels } from '../../../../lib/channels';

// Node runtime: the SDK reply below uses fetch, but keeping Node avoids surprises
// with long-running work. The verifier itself runs anywhere (Edge, Workers, Deno).
export const runtime = 'nodejs';
// Never cache a webhook endpoint.
export const dynamic = 'force-dynamic';

const verify = channelsWebhook(requiredEnv('CHANNELS_WEBHOOK_SECRET'));

/**
 * Idempotency. Every delivery carries a unique `webhook-id` (`dlv_…`) and
 * Channels retries for ~3 days, so the same id can arrive more than once.
 * A Set is fine for a demo; use your database (unique index on the id) in production.
 */
const processed = new Set<string>();

export async function POST(request: Request): Promise<Response> {
  let event: ChannelsWebhookEvent;
  try {
    // Verifies webhook-id / webhook-timestamp / webhook-signature over the RAW body.
    event = await verify(request);
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      // 401 bad signature, 400 malformed. Channels will retry — that is correct
      // for a transient problem and harmless for a permanent one.
      return Response.json({ error: error.code, detail: error.message }, { status: error.status });
    }
    throw error;
  }

  if (processed.has(event.id)) {
    return Response.json({ received: true, duplicate: true });
  }
  processed.add(event.id);

  try {
    await handle(event);
  } catch (error) {
    console.error('[channels] handler failed', event.type, error);
    // 5xx makes Channels retry with backoff. Return 200 instead if the failure
    // is permanent and you do not want the delivery replayed.
    return Response.json({ error: 'handler_failed' }, { status: 500 });
  }

  return Response.json({ received: true });
}

async function handle(event: ChannelsWebhookEvent): Promise<void> {
  // Auto-reply to real inbound messages. `message.echo` is what your team wrote
  // from WhatsApp/Instagram directly — replying to those would loop.
  if (isEventType(event, 'message.received')) {
    const { connection, contact, message, window } = event.data;
    console.log(`[channels] ${connection.channel} ← ${contact.peerId}: ${message.text}`);

    // Outside the 24h service window only a WhatsApp template can reopen the
    // conversation; the API would answer 422 window_expired.
    if (!window.open) {
      console.warn(`[channels] window ${window.state} for ${contact.peerId} — not replying`);
      return;
    }

    await channels.messages.send({
      connectionId: connection.id,
      to: message.from.id,
      text: `Thanks! We got: "${message.text}"`,
    });
    return;
  }

  if (isEventType(event, 'conversation.window_expiring')) {
    console.log(
      `[channels] window for ${event.data.contact.peerId} closes at ${event.data.window.expiresAt}`,
    );
    return;
  }

  if (isEventType(event, 'message.status')) {
    const { delivery } = event.data;
    if (delivery.status === 'failed') {
      console.error(`[channels] send failed ${delivery.outboundMessageId}: ${delivery.error}`);
    }
    return;
  }

  if (isEventType(event, 'setup.completed')) {
    console.log(`[channels] ${event.data.connection.channel} connected: ${event.data.connection.id}`);
    return;
  }

  if (isEventType(event, 'connection.token_expiring')) {
    // Instagram tokens live 60 days: send the customer a reconnect setup link.
    console.warn(
      `[channels] token for ${event.data.connection.id} expires in ${event.data.token.daysLeft} days`,
    );
    return;
  }

  console.log(`[channels] ${event.type}`);
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Copy .env.example to .env.local and fill it in.`);
  return value;
}
