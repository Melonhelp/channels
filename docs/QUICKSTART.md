# Quickstart

From nothing to *"an Instagram DM reached my code and my code answered it"*.

Clone it, run `docker compose up`, and use `FAKE_PROVIDERS=1` to exercise the whole flow
without a single real account. When you are ready for real accounts, see
[SELF_HOSTING.md](./SELF_HOSTING.md) for what each platform asks you to bring.

---

## 0. See it work first (optional)

```bash
git clone https://github.com/melonhelp/channels && cd channels
corepack enable && pnpm install
pnpm demo
```

This runs the real gateway on SQLite, with an in-memory queue and simulated providers: no
Docker, no MySQL, no Redis, no accounts. It prints the raw webhook of each provider next to the
normalized event, then keeps running with an API key you can use for steps 2 to 5. The database
lives in `apps/gateway/.demo` and is reset on every run. `pnpm demo --once` exits when done.

## 1. Get a gateway and an API key

### With Docker

```bash
git clone https://github.com/melonhelp/channels && cd channels
cp .env.example .env
```

Fill one value — the key that encrypts provider credentials at rest:

```bash
openssl rand -hex 32
# or: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# → paste into TOKEN_ENCRYPTION_KEY in .env
```

While you are in `.env`, set `FAKE_PROVIDERS=1`. Every provider then returns fake ids instead
of calling Meta/Slack/Resend, so connect, send and retry all work end to end with no accounts.

```bash
docker compose up -d
docker compose exec api npm run db:seed
```

The seed prints your **API key** (`chk_…`) and **webhook secret** (`whsec_…`). Copy both.

```bash
curl http://localhost:4200/health      # gateway
open http://localhost:3200             # console
```

Running without Docker (you need MySQL and Redis locally) is in
[SELF_HOSTING.md](./SELF_HOSTING.md#running-without-docker).

---

## 2. Point the CLI at it

```bash
npm i -g @melonhelp/channels-cli
channels login --api-key chk_…
channels whoami
```

```
project      Acme (sub_kq3…)
usage        34 messages this month, 1 connection
webhook      https://app.example.com/webhooks/channels (active)
```

`channels login` stores the key per profile (`--profile staging`). Every command also accepts
`--api-key` / `--base-url`, and reads `CHANNELS_API_KEY` / `CHANNELS_API_URL`.

---

## 3. Receive events before you have an account

You do not need a connected account, a public URL or a tunnel to start.

Terminal A — start your server (any of the [examples](../examples) will do):

```bash
cd examples/express-webhook && cp .env.example .env
pnpm --filter @melonhelp/example-express-webhook dev     # :4000
```

Terminal B — stream events into it:

```bash
channels listen --forward-to http://localhost:4000/webhooks/channels
```

Terminal C — fire one:

```bash
channels trigger message.received
```

`listen` polls `/v1/events` and re-signs each delivery with your secret, so the bytes and
headers your handler sees are the same ones production sends. Filter with
`--events "message.*,conversation.*"`, or replay the last day with `--replay`.

Verifying by hand takes ten lines — see [INTEGRATION.md](./INTEGRATION.md#verify-the-signature).

---

## 4. Connect an account

A **setup link** is a hosted page you send your customer to. They authorize their own account
there; you never handle their credentials.

### CLI

```bash
channels setup-links create \
  --channel instagram \
  --customer acme-inc \
  --name "Acme Inc" \
  --return-url https://app.example.com/settings \
  --open
```

```
✔ Setup link created.
  id           setup_9fk2…
  url          http://localhost:4200/connect/instagram/setup_9fk2…
  status       active
  setup status pending
  expires at   2026-10-03T12:00:00.000Z
```

`--customer` is **your** id for that tenant (`external_customer_id`). Reuse the same value and
every connection, contact and message lands under the same customer.

### SDK

```ts
import { Channels } from '@melonhelp/channels-sdk';

const channels = new Channels({ apiKey: process.env.CHANNELS_API_KEY! });

const link = await channels.setupLinks.create({
  channel: 'instagram',                       // whatsapp | instagram | slack | email
  customer: { ref: 'acme-inc', name: 'Acme Inc' },
  returnUrl: 'https://app.example.com/settings',
  failureUrl: 'https://app.example.com/settings?connect=failed',
  language: 'en',
  theme: { primaryColor: '#16a34a' },         // your brand, not ours
});

return link.url;
```

### React

```tsx
'use client';
import { ConnectButton, failureMessage } from '@melonhelp/channels-react';
import { createSetupLink } from './actions';   // 'use server'

<ConnectButton
  channel="instagram"
  createSetupLink={() => createSetupLink('instagram')}
  onConnected={({ connectionId }) => refresh()}
  onFailed={({ reason }) => toast.error(failureMessage(reason))}
/>
```

The API key stays on the server: the component only ever sees the URL.

### What the customer sees

Instagram is two screens (log in, grant) — no Facebook Page required. WhatsApp is Meta's
embedded signup, longer. Slack is the familiar workspace consent screen. Email needs no consent
at all: an address is provisioned for the customer.

When they finish, Channels sends them back to your `returnUrl`:

```
https://app.example.com/settings?channels=connected&channel=instagram
    &connectionId=conn_7hq…&setupLinkId=setup_9fk2…
```

or, on failure, to `failureUrl` with `?channels=failed&reason=user_denied`. Every slug is
listed in [INTEGRATION.md](./INTEGRATION.md#failure-slugs).

**Do not treat the redirect as the source of truth** — a customer can close the tab. Persist on
the `setup.completed` / `connection.updated` webhook. `useSetupLinkStatus()` or
`channels.setupLinks.get(id)` are for showing progress, not for bookkeeping.

With `FAKE_PROVIDERS=1` the hosted page connects a fake account immediately, so you can build
the whole flow before your Meta app exists.

---

## 5. Reply

```ts
await channels.messages.send({
  connectionId: 'conn_7hq…',
  to: '17841400000000000',        // the peer id from the event: data.message.from.id
  text: 'Thanks! Someone will be with you shortly.',
});
// → 202 { id: 'out_…', status: 'QUEUED' }
```

```bash
channels messages send --connection conn_7hq… --to 17841400000000000 --text "Hi!"
```

`202` means *queued*. The real outcome arrives as a `message.status` event, so keep watching
`channels listen`.

Three failures worth handling explicitly:

| HTTP | Slug | What to do |
| --- | --- | --- |
| 422 | `window_expired` | The 24h window closed. WhatsApp: send an approved template. Instagram: `options.humanAgent` (7 days, human-written only). |

Pass `Idempotency-Key` (the SDK does it for you) so a network retry never sends twice.

---

## 6. Ship

- Set your production webhook URL, then `channels webhook test` — it sends a signed `ping`.
- Store `webhook-id` (`dlv_…`) with a unique index. Retries run for ~3 days.
- Answer `2xx` fast, process asynchronously. Ten consecutive failures pause your endpoint;
  resume with `channels webhook resume`.
- Add per-connection routing if you need it: `channels webhook routes set --connection conn_…
  --debounce 5 --events "message.*"`.
- Watch `connection.token_expiring`. Instagram tokens live 60 days; a reconnect setup link
  (`reconnectConnectionId`) fixes it in one click.

Everything above in detail: **[INTEGRATION.md](./INTEGRATION.md)**.

---

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `invalid_signature` on every delivery | The body was parsed before verification. Verify the **raw** bytes — `JSON.stringify(JSON.parse(x)) !== x`. |
| `timestamp_out_of_range` | Your clock drifted, or you are replaying an old capture. Tolerance is 300s. |
| Nothing arrives | Is the webhook URL set (`channels whoami`)? Paused (`channels webhook resume`)? Filtered by a route? |
| Events arrive twice | Normal. Deduplicate on `webhook-id`. |
| `window_expired` on every reply | The customer has not written in 24h. Only a template (WhatsApp) or a human-agent reply (Instagram) gets through. |
| Setup link says `link_expired` | Links last 30 days and are single-use. Create a new one. |
| Instagram connected but no DMs | The account must be **Professional** (Business/Creator) and have message access enabled. Run `channels instagram accounts health <id>`. |

More: [INTEGRATION.md](./INTEGRATION.md) · [SELF_HOSTING.md](./SELF_HOSTING.md) ·
[GitHub Discussions](https://github.com/melonhelp/channels/discussions).
