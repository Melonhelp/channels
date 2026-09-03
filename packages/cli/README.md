# `@melonhelp/channels-cli`

Command line interface for [Melonhelp Channels](https://github.com/melonhelp/channels) — one API
for WhatsApp, Instagram, Slack and Email.

```bash
npm install -g @melonhelp/channels-cli
# or, without installing:
npx @melonhelp/channels-cli whoami
```

The binary is `channels` (also aliased as `mh-channels` if something else on your `$PATH`
already owns `channels`). Node 18 or newer.

## Quickstart

```bash
channels login                       # paste your chk_… API key
channels init                        # writes a .env snippet
channels listen --forward-to http://localhost:3000/webhooks
channels trigger message.received    # in another terminal
```

`channels listen` needs **no tunnel and no ngrok**. It polls the events API and re-delivers
every event to your local URL with real Standard Webhooks headers, signed with a secret it
prints at startup — so the code that verifies webhooks in production is the code you test
locally.

## Configuration

| Source | Notes |
|---|---|
| `~/.config/melonhelp-channels/config.json` | Profiles, written by `channels login`. Honours `XDG_CONFIG_HOME` and `CHANNELS_CONFIG_DIR`. |
| `CHANNELS_API_KEY` | Overrides the profile's key. Use this in CI. |
| `CHANNELS_API_URL` | Gateway base URL. Defaults to `http://localhost:4200`. |
| `CHANNELS_PROFILE` | Same as `--profile`. |
| `CHANNELS_WEBHOOK_SECRET` | Signing secret used by `listen`. |

```jsonc
{
  "version": 1,
  "profiles": {
    "default": { "apiKey": "chk_…", "baseUrl": "…", "listenSecret": "whsec_…" },
    "staging": { "apiKey": "chk_…", "baseUrl": "https://staging.example.com" }
  }
}
```

### Global flags

| Flag | What it does |
|---|---|
| `--profile <name>` | Pick a profile (default: `default`). |
| `--json` | Machine readable output. Every command supports it; without it you get a table. |
| `--base-url <url>` | Gateway base URL for this invocation. |
| `--api-key <key>` | One-shot key, overrides everything else. |
| `-v, --version` | Print the CLI version. |

## Commands

### Session

| Command | What it does |
|---|---|
| `channels login [--api-key <key>]` | Validates the key against `GET /v1/me` and stores the profile. Prompts when the flag is omitted. |
| `channels whoami` | Project, usage and webhook status. |
| `channels init [--dir <path>] [--print]` | Writes (or appends) the Channels variables to `.env` and prints the next steps. |
| `channels docs [--no-open]` | Opens the documentation. |

### Local development

```bash
channels listen --forward-to http://localhost:3000/webhooks \
  --events "message.*,comment.received" \
  --since 2026-09-03T10:00:00Z
```

| Flag | What it does |
|---|---|
| `--forward-to <url>` | Local endpoint that receives every event. |
| `--events <list>` | Comma separated globs: `message.*`, `comment.received`, `*`. |
| `--since <iso>` | Start from a point in time instead of "now". |
| `--replay` | Start 24h back so past events are re-delivered locally. |
| `--secret <whsec_…>` | Sign with this secret instead of the profile one. |
| `--print-only` | Watch events without forwarding them. |
| `--connection <id>` | Only events of one connection. |
| `--interval <ms>` / `--limit <n>` / `--timeout <ms>` | Polling cadence, page size, per-delivery timeout. |

Each event prints one line — type, connection, contact, the status code your handler returned
and how long it took. `Ctrl+C` prints a summary (delivered, failed, average latency, count by
type). With `--json` every line is a JSON object, ready for `jq`.

The headers your handler receives are exactly the production ones:

```
webhook-id: dlv_…
webhook-timestamp: 1788436800
webhook-signature: v1,<base64 hmac-sha256 of "id.timestamp.body">
webhook-version: v1
X-Channels-Event: message.received
```

Verify them with [`@melonhelp/channels-webhooks`](../webhooks), or with any Standard Webhooks
library.

### Events

| Command | What it does |
|---|---|
| `channels trigger <type> [--connection <id>] [--data <json>]` | Emits a test event (`ping`, `message.received`, …) through the normal delivery path and prints the delivery id. |
| `channels events list [--type] [--since] [--connection] [--limit] [--cursor]` | Recent event deliveries. |
| `channels events replay --since <iso> [--until <iso>] [--connection <id>] [--type <type>]` | Asks the gateway to re-deliver stored events to your webhook URL. |

### Customers and setup links

| Command | What it does |
|---|---|
| `channels customers list [--limit] [--cursor]` | Your end tenants. |
| `channels customers get <ref>` | One customer by `external_customer_id`. |
| `channels setup-links create --channel <c> --customer <ref> [--name] [--return-url] [--failure-url] [--language es] [--theme-primary #hex] [--reconnect <conn_id>] [--connection-types coexistence,dedicated] [--open]` | Creates the hosted connect link and prints its URL. |
| `channels setup-links get <id>` | Status of a link. |
| `channels setup-links revoke <id>` | Kills a link. |

```bash
channels setup-links create --channel instagram --customer acme \
  --name "Acme" --return-url https://acme.test/done --language es \
  --theme-primary "#16a34a" --open
```

### Connections and contacts

| Command | What it does |
|---|---|
| `channels connections list [--channel] [--customer] [--limit] [--cursor]` | All connections routed to you. |
| `channels connections get <id>` | One connection. |
| `channels connections disconnect\|remove\|resubscribe\|health <id>` | Lifecycle and live diagnosis. |
| `channels contacts list <connectionId>` | People who wrote to a connection. |
| `channels contacts get <connectionId> <peerId>` | A contact plus the state of its 24h window. |

### Messages and media

| Command | What it does |
|---|---|
| `channels messages send --connection <id> --to <peer> [--text] [--media-url] [--human-agent] [--reply-to] [--from-name] [--idempotency-key]` | Sends a message. |
| `channels messages list --connection <id> [--peer] [--limit] [--cursor]` | Stored messages. |
| `channels messages get <id>` | One message (`msg_…` inbound, `out_…` outbound). |
| `channels media download <id> --out <file>` | Downloads an attachment with your API key. |

`--human-agent` uses Meta's `HUMAN_AGENT` tag, which extends the Instagram window to 7 days.
Meta allows it **only when a real person is replying**; using it from a bot is grounds for
losing the app.

### Delivery settings

| Command | What it does |
|---|---|
| `channels webhook test` | Sends a signed `ping` to your project webhook URL and reports the status. |
| `channels webhook resume` | Resumes deliveries after an auto-pause and flushes the queue. |
| `channels routes set --connection <id> [--debounce 5] [--events message.*,comment.received] [--webhook-url <url>]` | Per-connection debounce, event filter and URL override. |
| `channels routes delete <connectionId>` | Back to the project defaults. |

### Instagram

| Command | What it does |
|---|---|
| `channels instagram accounts list [--customer]` | Connected accounts. |
| `channels instagram accounts get\|health\|refresh-token\|resubscribe\|profile <accountId>` | Per-account operations. |
| `channels instagram comments list <accountId> [--since] [--limit]` | Comments and mentions. |
| `channels instagram comments reply <accountId> <commentId> --text "…"` | Public reply under the comment. |
| `channels instagram comments private-reply <accountId> <commentId> --text "…"` | Opens a DM from a comment (one shot). |
| `channels instagram comments hide\|unhide <accountId> <commentId>` | Moderation. |
| `channels instagram ice-breakers get\|set <accountId> <file.json>\|delete <accountId>` | The questions shown before the first message. |
| `channels instagram menu get\|set <accountId> <file.json>\|delete <accountId>` | The persistent menu. |

```bash
cat > ice-breakers.json <<'JSON'
[{ "question": "Do you ship nationwide?", "payload": "SHIPPING" }]
JSON
channels instagram ice-breakers set conn_ig ice-breakers.json
```

### WhatsApp

| Command | What it does |
|---|---|
| `channels whatsapp templates examples` | Ready-made templates Channels can create for you. |
| `channels whatsapp templates list <connectionId>` | Templates and their approval status. |
| `channels whatsapp templates create <connectionId> --example ticket_creado` | Submits one to Meta. |
| `channels whatsapp resolve <connectionId> [--phone +54911…]` | Is that number on WhatsApp, and what is its id. |

## Errors

API errors are printed as the slug plus a hint you can act on:

```
✖ 422 window_expired
→ The 24h window is closed. For WhatsApp send a template; for Instagram wait for the
  customer to write, or pass --human-agent if a human is replying (extends to 7 days).
```

Set `CHANNELS_DEBUG=1` to also print stack traces.

## Development

```bash
pnpm --filter @melonhelp/channels-cli build
pnpm --filter @melonhelp/channels-cli test
```

Tests cover the `listen` cursor bookkeeping, the Standard Webhooks signing (verified against
an independent re-implementation and the spec's reference vector) and argument parsing.

> The CLI talks to the API through a small internal `fetch` client (`src/api.ts`). Once
> `@melonhelp/channels-sdk` ships, that file is the only thing that needs to change.
