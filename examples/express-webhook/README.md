# Express webhook example

The smallest correct receiver: verify the signature, deduplicate, acknowledge fast, reply, and
deal with the 24h window closing under you.

```bash
cp .env.example .env
pnpm install                                    # from the repo root
pnpm --filter @melonhelp/example-express-webhook dev
# → http://localhost:4000/webhooks/channels
```

Then, from anywhere:

```bash
npx @melonhelp/channels-cli listen --forward-to http://localhost:4000/webhooks/channels
npx @melonhelp/channels-cli trigger message.received
```

`channels listen` polls `/v1/events` and re-signs each event with your secret, so what arrives
here is byte-for-byte what production sends — no tunnel, no ngrok.

## What it shows

| Concern | Where |
| --- | --- |
| Raw body | `express.raw({ type: 'application/json' })` on that route only — `express.json()` would break the HMAC |
| Signature | `channelsWebhook(secret)` middleware → `req.channelsEvent`, `401`/`400` on failure |
| Idempotency | a `Set` of `event.id` (`dlv_…`); use a unique index in production |
| Fast ack | `res.json({received:true})` **before** doing the work — Channels times out around 30s |
| Auto-reply | `channels.messages.send({ connectionId, to, text })` |
| `window_expired` | caught as `WindowExpiredError` (HTTP 422) around the send |
| Window events | `conversation.window_expiring` / `window_closed` logged before it happens |
| Token expiry | `connection.token_expiring` — Instagram tokens last 60 days |

## The window, in one paragraph

You may reply freely for **24h** after the customer's last message. `message.received` carries
`window` so you can check before sending; if the window closes between the event and your send
the API answers **422 `window_expired`**. To reopen: WhatsApp needs an approved **template**;
Instagram offers the **human-agent** tag (`options.humanAgent: true`, 7 days) — only for
messages a human actually wrote, using it for bot traffic is an enforcement risk. Slack and
email have no window at all.

## Not shown here (on purpose)

- Persisting events. Write the envelope before you act on it, then process asynchronously.
- Retrying your own side. Channels already retries non-2xx for ~3 days with exponential
  backoff, and auto-pauses the endpoint after 10 consecutive failures.
- Media. `message.media[].url` needs your API key — see `channels.media.download(id)`.

Full contract: [docs/INTEGRATION.md](../../docs/INTEGRATION.md).
