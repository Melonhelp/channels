---
name: melonhelp-channels
description: Use when integrating WhatsApp, Instagram DMs, Slack or email into an app through Melonhelp Channels — creating hosted connect links, verifying webhooks, sending messages, or debugging window/idempotency/signature errors.
---

# Melonhelp Channels

One API and one webhook for WhatsApp, Instagram DMs, Slack and email. You receive normalized,
signed events; you reply with `POST /v1/messages`; your customers connect their own accounts
through a hosted page you never have to build.

## When to use this

- Adding any of those four channels to a product.
- Building a webhook receiver for inbound messages.
- Letting your customers (tenants) connect **their** WhatsApp number, Instagram account, Slack
  workspace or email address.
- Debugging: `invalid_signature`, duplicate events, `window_expired`, tokens expiring.

Do **not** use it to build an agent inbox UI — this is the transport layer, not the front end.

## 1. Get a key

Self-hosted: `docker compose up -d && docker compose exec api npm run db:seed` prints
`CHANNELS_API_KEY` (`chk_…`) and `CHANNELS_WEBHOOK_SECRET` (`whsec_…`).

```bash
export CHANNELS_API_KEY=chk_…
export CHANNELS_API_URL=http://localhost:4200
export CHANNELS_WEBHOOK_SECRET=whsec_…
curl -s $CHANNELS_API_URL/v1/me -H "authorization: Bearer $CHANNELS_API_KEY"
```

**Never ship the API key to a browser.** Create setup links from the server.

Install: `npm i @melonhelp/channels-sdk @melonhelp/channels-webhooks`
(React: `@melonhelp/channels-react`; CLI: `npm i -g @melonhelp/channels-cli`).

## 2. Create a setup link so a customer can connect

```ts
import { Channels } from '@melonhelp/channels-sdk';
const channels = new Channels({ apiKey: process.env.CHANNELS_API_KEY! });

const link = await channels.setupLinks.create({
  channel: 'instagram',                              // whatsapp | instagram | slack | email
  customer: { ref: 'acme-inc', name: 'Acme Inc' },   // ref = YOUR id for that tenant
  returnUrl: 'https://app.example.com/settings',
  failureUrl: 'https://app.example.com/settings?connect=failed',
});
// send the user to link.url
```

Rules:

- Reuse the same `customer.ref` for a tenant forever — it is how everything is grouped.
- Links last 30 days, are single-use, one active per customer and channel.
- Success returns to `?channels=connected&channel=…&connectionId=conn_…&setupLinkId=setup_…`;
  failure to `?channels=failed&reason=<slug>`.
- **Persist on the `setup.completed` webhook, not on the redirect.** The user can close the tab.
- Token expiring (`connection.token_expiring`, Instagram = 60-day tokens)? Create a link with
  `reconnectConnectionId: 'conn_…'`.

In React: `<ConnectButton channel="instagram" createSetupLink={serverAction} onConnected={…} />`.

## 3. Verify every webhook

```ts
import { next as channelsWebhook } from '@melonhelp/channels-webhooks';
const verify = channelsWebhook(process.env.CHANNELS_WEBHOOK_SECRET!);

export async function POST(request: Request) {
  const event = await verify(request);          // throws WebhookVerificationError
  // …
  return Response.json({ received: true });
}
```

Express: `express.raw({ type: 'application/json' })` **then** `express(secret)` middleware,
which sets `req.channelsEvent`. Anywhere else:
`verifyWebhook({ secret, headers, body })`.

Non-negotiable:

1. Verify the **raw bytes**. Parsing first breaks the HMAC.
2. Signed content is `{webhook-id}.{webhook-timestamp}.{rawBody}`; key = base64-decoded secret
   after `whsec_`.
3. Reject if the timestamp is more than 300s old.
4. Deduplicate on `webhook-id` (`dlv_…`) — retries run for ~3 days.
5. Answer `2xx` immediately, then process. Non-2xx is retried; 10 consecutive failures pause
   your endpoint (`channels webhook resume` to restart).
6. Order by `message.timestamp`, never by arrival order.

## 4. Reply

```ts
await channels.messages.send({
  connectionId: event.data.connection.id,
  to: event.data.message.from.id,               // the peer id, not the contact id
  text: 'Thanks! We are on it.',
});
// 202 { id: 'out_…', status: 'QUEUED' } — outcome arrives as message.status
```

Payload is exactly one of: `text`, `media`, `template`, `action`, `reaction`, `quickReplies`,
`buttons`, `generic`. `options`: `humanAgent`, `thread`, `fromName`, `replyTo`, `replyToken`.

Never auto-reply to `message.echo` — that is your customer's own team writing, and replying
creates a loop.

## 5. Respect the window

| Channel | Window | Reopen |
| --- | --- | --- |
| WhatsApp | 24h from the customer's last message | approved template (Meta charges) |
| Instagram | 24h, plus 7-day human-agent | `options.humanAgent: true`, human-written replies only |
| Slack / email | none | — |

Check `event.data.window.open` before sending. If it closed in between, the API answers
`422 window_expired` — catch `WindowExpiredError` and fall back to a template, or wait.
`conversation.window_expiring` fires ~2h before it closes.

## 6. Test without accounts or tunnels

```bash
channels listen --forward-to http://localhost:3000/webhooks/channels   # re-signs like production
channels trigger message.received                                      # synthetic event
channels webhook test                                                  # signed ping to your real URL
```

Self-hosted: `FAKE_PROVIDERS=1` makes every provider return fake ids, so the whole connect →
send → retry loop works with no real Meta/Slack account.

## Event types

`message.received` · `message.echo` · `message.reaction` · `message.read` · `message.postback` ·
`message.status` · `comment.received` · `conversation.window_expiring` ·
`conversation.window_closed` · `connection.updated` · `connection.token_expiring` ·
`connection.token_expired` · `setup.completed` · `ping`

Every `data` carries `connection` and `customer`. Envelope:
`{ id, type, timestamp, version, data }`.

## Common errors

| Symptom | Fix |
| --- | --- |
| `invalid_signature` | You verified a re-serialized body. Use the raw bytes. |
| `timestamp_out_of_range` | Clock drift, or replaying an old capture. Tolerance is 300s. |
| Duplicate handling | Expected. Deduplicate on `webhook-id`. |
| `422 window_expired` | Outside the 24h window. Template (WhatsApp) or human-agent (Instagram). |
| `409 idempotency_conflict` | Same `Idempotency-Key` with a different body. |
| Nothing arrives | Check `channels whoami` for the webhook URL and whether it is paused; check route event filters. |
| Instagram connected, no DMs | The account must be Professional (Business/Creator) with message access on. Run `channels connections health conn_…`. |
| Duplicate outbound messages | Send an `Idempotency-Key` derived from the inbound message id. |

## References

- Integration guide: `docs/INTEGRATION.md`
- Contract (normative): `docs/CONTRACT.md`
- Instagram specifics: `docs/INSTAGRAM_API.md`
- Quickstart: `docs/QUICKSTART.md`
- Examples: `examples/next-app`, `examples/express-webhook`, `examples/python-fastapi`
