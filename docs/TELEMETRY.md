# Telemetry

Melonhelp Channels sends one anonymous report a day so we can tell how many
installs are running, which versions they're on and which channels they use.
We use that to decide which releases need security backports and which
providers deserve the most work.

It is on by default and takes one line to turn off.

## Turning it off

Set either of these in the gateway's environment (`.env` for Compose):

```bash
CHANNELS_TELEMETRY=0
# or the cross-tool convention
DO_NOT_TRACK=1
```

It is also off when `NODE_ENV=test` and in `pnpm demo`. When it's on, the
worker logs a line at startup saying so.

## What is sent

Once a day, and a minute after the worker starts, the worker sends a `POST` to
`https://telemetry.melonhelp.com/v1/ping` (override with `TELEMETRY_URL`).
This is a complete example:

```json
{
  "schema": 1,
  "instance_id": "3f9c2a7e5b1d48c09e6f1a2b3c4d5e6f",
  "version": "0.1.0",
  "runtime": { "node": "22.11.0", "platform": "linux", "arch": "x64", "docker": true },
  "config": { "database": "mysql", "queue": "bullmq", "auth_mode": "password", "fake_providers": false },
  "usage": {
    "projects": 2,
    "tenants": 14,
    "active_connections": { "whatsapp": 9, "instagram": 3, "slack": 1, "email": 0 },
    "inbound_messages_24h": 1830,
    "outbound_messages_24h": 1215
  }
}
```

The console shows the exact report your install sends under **Settings,
Anonymous telemetry**. You can also get it from `GET /admin/telemetry`.

`instance_id` is a SHA-256 hash of your first project's internal id. That id
is random, so the hash can't be reversed and says nothing about the project. It
only lets us count the same install once.

## What is never sent

- Message content, attachments or media
- Contacts, phone numbers, usernames or email addresses
- Project, tenant or connection names and ids
- URLs, hostnames or IP addresses (beyond the one your request comes from,
  which we don't store)
- API keys, tokens, provider credentials or environment variables

Until the first project exists there is no `instance_id`, and nothing is sent.
If the request fails (no internet, a firewall, a closed network) it is dropped
without retrying, and the gateway keeps working normally.

## Security updates

The console has an optional form to leave an email for security
notices. We write only when a release fixes a security issue. The email goes
to `https://telemetry.melonhelp.com/v1/subscribe`. If telemetry is on, it is
linked to this install's `instance_id`. If telemetry is off, only the email
and version are sent.

You can always follow releases on GitHub instead.

## The code

- [`apps/gateway/src/modules/telemetry/telemetry.ts`](../apps/gateway/src/modules/telemetry/telemetry.ts):
  builds and sends the report
- [`apps/gateway/src/worker.ts`](../apps/gateway/src/worker.ts): schedules it
