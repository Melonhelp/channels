<div align="center">

# Melonhelp Channels

**The open-source messaging channels gateway.**
WhatsApp, Instagram DMs, Slack and email behind one API and one webhook.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)
[![CI](https://github.com/melonhelp/channels/actions/workflows/ci.yml/badge.svg)](https://github.com/melonhelp/channels/actions/workflows/ci.yml)
[![npm @melonhelp/channels-sdk](https://img.shields.io/badge/npm-%40melonhelp%2Fchannels--sdk-cb3837.svg)](https://www.npmjs.com/package/@melonhelp/channels-sdk)
[![Docs](https://img.shields.io/badge/docs-QUICKSTART-black.svg)](./docs/QUICKSTART.md)
[![Discussions](https://img.shields.io/badge/community-discussions-5865F2.svg)](https://github.com/melonhelp/channels/discussions)

[Quickstart](./docs/QUICKSTART.md) · [Integration](./docs/INTEGRATION.md) · [Self-hosting](./docs/SELF_HOSTING.md) · [Instagram](./docs/INSTAGRAM_API.md)

</div>

---

```ts
const link = await channels.setupLinks.create({
  channel: 'instagram',
  customer: { ref: 'acme-inc', name: 'Acme Inc' },
  returnUrl: 'https://app.example.com/settings',
});
// Send your customer to link.url. They authorize their own Instagram account.
// From then on, their DMs arrive on your one webhook, and you reply with:
await channels.messages.send({ connectionId, to: peerId, text: 'Hi!' });
```

## Why

Every messaging channel is a different webhook shape, a different signature scheme, a different
consent flow and a different set of rules about *when* you are allowed to reply. Channels
absorbs all of it.

- **One webhook, one envelope.** `message.received` looks the same whether it came from a
  WhatsApp number, an Instagram DM, a Slack thread or an email. Signed with
  [Standard Webhooks](https://www.standardwebhooks.com/), the same headers OpenAI, Anthropic
  and Twilio send, so you probably already have the verification code.
- **Hosted onboarding.** Your customer clicks a link, authorizes *their* account and comes back.
  You never touch their tokens, and you never build an OAuth screen per platform.
- **The 24h window is handled.** Every event carries `window`, you get
  `conversation.window_expiring` before it closes, and the API answers a typed
  `422 window_expired` instead of letting Meta reject you.
- **Retries and replay you can trust.** Exponential backoff for about 3 days, idempotency keys
  in both directions, auto-pause on a dead endpoint, and `POST /v1/events/replay` when your
  consumer was down.
- **Multi-tenant from the first line.** `customer` plus your own `external_customer_id`. One
  project, thousands of connected accounts, per-connection routing and event filters.
- **Actually self-hostable.** Apache 2.0, `docker compose up`, nothing behind a flag, no quotas.

## Try it in one command

No Docker, no database server, no accounts. Node 20+ is enough:

```bash
git clone https://github.com/melonhelp/channels && cd channels
corepack enable && pnpm install
pnpm demo
```

`pnpm demo` starts the real gateway on SQLite with an in-memory queue and simulated providers.
It connects one fake account per channel, sends the webhook each provider would send (Kapso,
Instagram, Slack, Resend), signed the way they sign it, and prints the normalized event your
webhook receives next to it. Then it keeps running with an API key you can `curl`.

## 60-second quickstart

```bash
git clone https://github.com/melonhelp/channels && cd channels
cp .env.example .env                     # then set TOKEN_ENCRYPTION_KEY in .env to: openssl rand -hex 32
docker compose up -d                     # gateway :4200, console :3200, MySQL, Redis

docker compose exec api npm run db:seed  # prints CHANNELS_API_KEY + CHANNELS_WEBHOOK_SECRET

npm i -g @melonhelp/channels-cli
channels login --api-key chk_…
channels setup-links create --channel instagram --customer acme --name "Acme Inc" --open
channels listen --forward-to http://localhost:3000/webhooks/channels
```

`channels listen` re-signs every event exactly like production and posts it to your local
server, with no tunnel and no ngrok. `channels trigger message.received` fires a fake one so
you can build the handler before connecting a real account. Set `FAKE_PROVIDERS=1` to run the
whole connect flow without any real Meta or Slack account.

Full walkthrough, SDK and CLI paths: **[docs/QUICKSTART.md](./docs/QUICKSTART.md)**.

## Architecture

```
   WhatsApp Cloud API        Instagram Graph          Slack Events        Inbound email
   (Kapso / Meta)            (Instagram Login)        (your Slack app)    (Resend + MX)
          │                         │                        │                  │
          └────────────┬────────────┴───────────┬────────────┴──────────────────┘
                       ▼                        ▼
        ┌──────────────────────────────────────────────────────────┐
        │  apps/gateway            Express · Prisma/MySQL · BullMQ  │
        │                                                          │
        │  verify provider signature, demux by connection          │
        │  normalize  : one event envelope (v1)                    │
        │  window     : 24h / human-agent / closed, per contact     │
        │  route      : connection to project(s), debounce, filters │
        │  outbox     : signed delivery, retries ~3 days, replay    │
        │                                                          │
        │  /v1/*        API          (Bearer chk_…)                 │
        │  /connect/*   hosted onboarding (setup links)             │
        │  /webhooks/*  provider ingest                             │
        └───────────────┬──────────────────────────┬───────────────┘
                        │  POST, signed            │
                        ▼                          ▼
                 your application            another project
              (webhook + /v1 replies)        (multi-tenant)
```

The wire contract, with every endpoint and event, is [docs/CONTRACT.md](./docs/CONTRACT.md).

## Channels

| | WhatsApp | Instagram DM | Slack | Email |
| --- | --- | --- | --- | --- |
| Engine | Cloud API (Kapso) · Baileys (Evolution) | Instagram API with Instagram Login | Your own Slack app | Resend inbound + outbound |
| Hosted connect flow | ✅ embedded signup | ✅ 2-screen OAuth | ✅ OAuth v2 | ✅ address provisioning |
| Inbound text / media | ✅ | ✅ | ✅ | ✅ (attachments) |
| Outbound text / media | ✅ | ✅ | ✅ | ✅ (threaded reply) |
| Echoes (written from the native app) | ✅ | ✅ | ✅ | none |
| Reply window | 24h + templates to reopen | 24h + 7-day human agent | none | none |
| Templates | ✅ approved templates | does not exist | none | none |
| Reactions / read receipts | ✅ | ✅ | partial | none |
| Quick replies / buttons | ✅ interactive | ✅ quick replies, buttons, generic | none | none |
| Comments & private replies | none | ✅ posts, reels, mentions | none | none |
| Threading | none | none | ✅ `thread_ts` | ✅ `In-Reply-To` chain |

Per-channel detail and the exact payloads: [docs/INTEGRATION.md](./docs/INTEGRATION.md).

## Packages

| Package | What it is |
| --- | --- |
| [`apps/gateway`](./apps/gateway) | The service: ingest, normalize, route, deliver, `/v1`, hosted connect pages. |
| [`apps/console`](./apps/console) | Next.js console: connections, messages, deliveries, replay. |
| [`@melonhelp/channels-sdk`](./packages/sdk) | Typed TS client: `new Channels({ apiKey })`, `setupLinks`, `connections`, `messages`, `events`. |
| [`@melonhelp/channels-webhooks`](./packages/webhooks) | Zero-dependency verifier + Express/Next/fetch helpers. Node, Bun, Deno, Workers. |
| [`@melonhelp/channels-react`](./packages/react) | `<ConnectButton>`, `<ConnectionCard>`, `<WindowBadge>`, `useChannelsReturn()`. |
| [`@melonhelp/channels-cli`](./packages/cli) | `channels login`, `setup-links create`, `listen --forward-to`, `trigger`, `messages send`. |
| [`@melonhelp/channels-mcp`](./packages/mcp) | MCP server so an agent can inspect connections and send messages. |
| `sdks/python` | `melonhelp-channels`: client + `verify_webhook`. |

Examples: [Next.js](./examples/next-app) · [Express](./examples/express-webhook) ·
[FastAPI](./examples/python-fastapi).

## What you need to bring

The code runs every channel. Each platform still asks you for your own access:

| Channel | What you need |
| --- | --- |
| **Instagram** | Your own Meta app, with Business Verification and App Review for `instagram_business_basic` and `instagram_business_manage_messages` (plus Human Agent). It takes weeks and can be rejected, so start early. |
| **WhatsApp** | Your own Meta or BSP account, or a Kapso key. The Baileys engine works for testing. |
| **Slack** | Your own Slack app. Apps outside the Marketplace are capped at **1 req/min** on `conversations.history` ([since 2025-05-29](https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps)). |
| **Email** | Your own domain, MX record and Resend account. |

Step-by-step for each provider: [docs/SELF_HOSTING.md](./docs/SELF_HOSTING.md).

## Instagram

Instagram is the channel this was built for. What you get: a 2-screen OAuth (no Facebook Page
required, Instagram Login track), 60-day tokens treated as a first-class concern
(`connection.token_expiring` 7 days out, one-click reconnect links), the window manager (24h
plus the 7-day human-agent handover, with typed errors *before* the request reaches Meta),
comments and mentions with private replies, story replies and mentions, quick replies, ice
breakers and the persistent menu, plus per-account webhook filtering that Meta itself does not
offer.

Rules we enforce because Meta does: private replies are one message within 7 days and do not
open a conversation; the human-agent tag is for messages a person actually wrote; media URLs
expire, so we download on receipt; the Conversations API is capped at 2 req/s, so history is
served from our store.

More: **[docs/INSTAGRAM_API.md](./docs/INSTAGRAM_API.md)**

## Docs

| | |
| --- | --- |
| [QUICKSTART](./docs/QUICKSTART.md) | CLI and SDK, first message in minutes. |
| [INTEGRATION](./docs/INTEGRATION.md) | Webhook envelope, signatures, event catalog, idempotency, windows, media, replay. |
| [SELF_HOSTING](./docs/SELF_HOSTING.md) | Compose, env vars, what to bring per provider, backups, upgrades. |
| [CONTRACT](./docs/CONTRACT.md) | The authoritative v1 wire contract. |
| [TELEMETRY](./docs/TELEMETRY.md) | The anonymous daily report, what it contains and how to turn it off (`CHANNELS_TELEMETRY=0`). |
| [SKILL.md](./SKILL.md) · [llms.txt](./llms.txt) | For coding agents. |

## Contributing

Issues, discussions and PRs are welcome. Start with [CONTRIBUTING.md](./CONTRIBUTING.md).
New channels are the most useful contribution: `ChannelProvider` is a small interface, and
Telegram, Discord, SMS and LINE are all unclaimed.

Security reports go to **security@melonhelp.com**, never to a public issue. See
[SECURITY.md](./SECURITY.md).

## License

[Apache 2.0](./LICENSE). See [NOTICE](./NOTICE).

---

## Español

Melonhelp Channels es un **gateway de canales de mensajería open source**: WhatsApp, DMs de
Instagram, Slack y email detrás de una sola API y un solo webhook. Apache 2.0, se levanta con
`docker compose up`.

La documentación está en inglés, salvo [CONTRACT.md](./docs/CONTRACT.md), el contrato v1, que
está en castellano.

¿Dudas en español? Abre una
[discussion](https://github.com/melonhelp/channels/discussions) y respondemos en los dos idiomas.
