# Self-hosting

Melonhelp Channels is Apache 2.0 and fully functional when you run it yourself. Nothing is
feature-flagged, metered or time-bombed.

What you have to bring is **platform access**, not code: an approved Meta app for
Instagram, a Slack app, and an email domain. This document is honest about how much that costs
in time, because that is the part nobody tells you before you start.

- [What you get](#what-you-get)
- [Requirements](#requirements)
- [Install with Docker](#install-with-docker)
- [Running without Docker](#running-without-docker)
- [Environment variables](#environment-variables)
- [Provider setup](#provider-setup)
- [Reverse proxy and TLS](#reverse-proxy-and-tls)
- [Backups](#backups)
- [Upgrading](#upgrading)
- [Operations](#operations)

---

## What you get

Everything in this repository: the gateway (ingest, normalization, routing, outbox, retries, replay, the window manager), all
five providers, the whole `/v1` API, the hosted connect pages under `/connect/*` — running on
**your** Meta/Slack credentials — the console, the SDKs, the CLI, the React package and the MCP
server.

---

## Requirements

| | |
| --- | --- |
| Docker | Engine 24+ with Compose v2 |
| or, without Docker | Node 20+, MySQL 8, Redis 7 |
| RAM | 2 GB is enough for a small deployment (MySQL + Redis + api + worker + console) |
| Disk | Whatever your media retention needs; media is stored on the gateway |
| Public HTTPS | Required — Meta and Slack will not deliver webhooks to plain HTTP |

Redis must be configured **without eviction** (`--maxmemory-policy noeviction`): BullMQ jobs are
data, and an evicted job is a lost message. The bundled `docker-compose.yml` already does this.

---

## Install with Docker

```bash
git clone https://github.com/melonhelp/channels && cd channels
cp .env.example .env
```

Generate the credential-encryption key and paste it into `.env`:

```bash
openssl rand -hex 32     # → TOKEN_ENCRYPTION_KEY
```

```bash
docker compose up -d --build
docker compose exec api npm run db:seed     # prints your API key and webhook secret — save them
```

| Service | Port | |
| --- | --- | --- |
| `api` | 4200 | `/v1`, `/webhooks/*`, `/connect/*`, `/admin/*`, `/health` |
| `worker` | — | same image, `node dist/worker.js`: deliveries, sends, maintenance |
| `app` | 3200 | console |
| `mysql` | — | volume `channels-mysql` |
| `redis` | — | volume `channels-redis`, AOF on |

```bash
curl http://localhost:4200/health
open http://localhost:3200
```

**Before connecting real accounts**, run the whole flow with `FAKE_PROVIDERS=1`: every provider
returns fake ids without calling out, so connect, send, retry and replay work end to end.

### Console login

The stack starts with `AUTH_MODE=dev`: no login, fine on your own machine. As soon as the
console is reachable from anywhere else, switch to a password in `.env`:

```bash
AUTH_MODE=password
ADMIN_EMAIL=you@example.com
ADMIN_PASSWORD=            # at least 12 characters
SESSION_SECRET=            # openssl rand -hex 32
```

```bash
docker compose up -d
```

The api checks the password and issues a session signed with `SESSION_SECRET`; the console
keeps it in an httpOnly cookie and verifies it with the same secret. Sessions last 12 hours
(`SESSION_TTL_HOURS`). After 10 failed attempts from one IP, login is blocked for 15 minutes.
`AUTH_MODE=dev` never applies when `NODE_ENV=production`.

If you already run an identity provider, use `AUTH_MODE=sso` instead: the api and the console
verify its JWT against `SSO_JWKS_URL` with `JWT_ISSUER` and `JWT_AUDIENCE`, and the login button
sends people to `ACCOUNTS_PUBLIC_URL`. The token's `email` claim must be in
`PLATFORM_ADMIN_EMAILS`.

---

## Running without Docker

To look around without installing anything, `pnpm demo` runs the gateway on SQLite with an
in-memory queue and fake providers (see the [quickstart](./QUICKSTART.md)). SQLite is for the
demo only: production runs on MySQL.

You need MySQL on `localhost:3306` and Redis on `localhost:6379`.

```bash
cd apps/gateway
cp .env.example .env          # this is a DIFFERENT file from the root .env
npm install
npm run db:push
npm run db:seed
npm run dev                   # http://localhost:4200 (WORKER_INLINE=1 by default)

cd ../console
npm install
npm run dev                   # http://localhost:3200
```

Two env files, two purposes: `apps/gateway/.env` configures the Node process directly; the root
`.env` holds the variables Compose injects into the containers. Do not mix them up.

There is also a throwaway receiver for watching deliveries without building a consumer:

```bash
cd apps/gateway && npm run dummy      # :4299, prints every event and checks its signature
```

Queues run in-process when `QUEUE_DRIVER=memory` (fine for dev, loses jobs on restart). Use
`bullmq` with Redis for anything real.

---

## Environment variables

Full list with comments: [`.env.example`](../.env.example) (Compose) and
[`apps/gateway/.env.example`](../apps/gateway/.env.example) (bare Node).

| Variable | Required | What it does |
| --- | --- | --- |
| `TOKEN_ENCRYPTION_KEY` | ✅ | AES-256-GCM key (32 bytes hex) for provider credentials at rest. **Lose it and every connection must be reconnected.** |
| `PUBLIC_URL` | ✅ | Public base URL of the gateway. This is where providers send webhooks and where OAuth redirects come back. No trailing slash. |
| `APP_URL` / `APP_PUBLIC_URL` | ✅ | Public base URL of the console. |
| `AUTH_MODE` | ✅ | Console login: `dev` (no login, never in production), `password` or `sso`. See [Console login](#console-login). |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `SESSION_SECRET` | with `password` | The console admin and the key that signs sessions. The console needs the same `SESSION_SECRET`. |
| `PLATFORM_ADMIN_EMAILS` | | Extra admins allowed into `/admin` (with `sso`). `ADMIN_EMAIL` is always one. |
| `QUEUE_DRIVER` | | `bullmq` (production) or `memory` (dev/tests). |
| `DELIVERY_MAX_ATTEMPTS` | | Attempts before a delivery is marked `DEAD`. |
| `RETENTION_DAYS` | | Days to keep event payloads, `raw` and outbound messages. Default `30`. |
| `CHANNELS_TELEMETRY` | | Anonymous daily report with version and counts, no content. `0` (or `DO_NOT_TRACK=1`) turns it off. See [TELEMETRY](./TELEMETRY.md). |
| `FAKE_PROVIDERS` | | `1` = no outbound provider calls, fake ids. Outside production, empty provider secrets and `TOKEN_ENCRYPTION_KEY` fall back to public test values. |
| `KAPSO_*`, `EVOLUTION_*`, `INSTAGRAM_*`, `SLACK_*`, `RESEND_*`, `EMAIL_*` | | Per provider. **Each is optional** — without its config that channel simply is not mounted, and the rest of the gateway starts fine. |

`GET /admin/providers` shows which channels are configured and which are missing what.

---

## Provider setup

Configure only the channels you need.

### Instagram — the hard one, start here

You need a **Meta app** of type Business on the **Instagram Login** track (not Facebook Login —
mixing the two is a documented way to get rejected), and then:

1. **Business Verification** of your portfolio — 1–2 weeks, needs real company documents.
2. Build the whole flow first: live OAuth, live webhook, at least one successful call per
   permission, a **bot disclosure**, a **human escalation** path, a **Data Deletion Callback**
   (`signed_request`) and a privacy policy that matches what you actually do.
3. Add Instagram Testers on both sides and make one real call per permission.
4. Record a screencast **in English with subtitles** showing consent → inbound DM → API reply.
5. Submit `instagram_business_basic` + `instagram_business_manage_messages` (+ Human Agent) in
   **one** submission. Review takes roughly 20 days and can come back rejected.
6. Repeat the Data Use Checkup annually.

Configure in the Meta dashboard:

| | |
| --- | --- |
| OAuth redirect URI | `${PUBLIC_URL}/oauth/instagram/callback` — must match `INSTAGRAM_REDIRECT_URI` **exactly** |
| Webhook URL | `${PUBLIC_URL}/webhooks/instagram`, verify token = `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`, field `messages` |
| Scopes | `instagram_business_basic`, `instagram_business_manage_messages` |
| Env | `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`, `INSTAGRAM_REDIRECT_URI` |

Facts that will bite you, all handled by the gateway but worth knowing: long-lived tokens last
**60 days** and must be refreshed while still valid; `POST /me/subscribed_apps` has to run on
**every** onboarding, not once per app; the account's `user_id` (not the app-scoped `id`) is
what webhooks reference; the Conversations API is capped at **2 requests/second**; media URLs
expire in 7 days (24h for stories), so they are downloaded on receipt.

**One app, all your tenants.** That is what Advanced Access buys you — and the risk it carries:
if Meta restricts your app, every connected account goes down at once. Have a degradation plan.

Deep dive: [INSTAGRAM_API.md](./INSTAGRAM_API.md).

### WhatsApp

Two engines, pick per connection:

- **Cloud API through Kapso** (`KAPSO_API_URL`, `KAPSO_API_KEY`, `KAPSO_WEBHOOK_SECRET`) — the
  official path, with embedded signup for your customers' numbers. Point Kapso's webhook at
  `${PUBLIC_URL}/webhooks/kapso`. Meta's per-message fees apply.
- **Baileys through Evolution API** (`EVOLUTION_API_URL`, `EVOLUTION_API_KEY`,
  `EVOLUTION_WEBHOOK_TOKEN`) — unofficial, QR-based. Webhook:
  `${PUBLIC_URL}/webhooks/evolution`.

> **Read this before using the Baileys engine.** It talks to WhatsApp Web, which WhatsApp does
> not authorize for bots or unofficial clients. Numbers get banned. Treat it as a development
> and testing engine; do not resell it as a hosted service. Also pin Evolution to **v2.3.7** —
> from v2.4.0 every instance must activate against a third-party licence server before it will
> serve traffic, and non-activated instances answer `503 LICENSE_REQUIRED`.

### Slack

Create your own app at [api.slack.com/apps](https://api.slack.com/apps):

| | |
| --- | --- |
| Redirect URL | `${PUBLIC_URL}/oauth/slack/callback` |
| Event Request URL | `${PUBLIC_URL}/webhooks/slack/events` (the URL verification challenge is answered automatically) |
| Subscribe to | `message.channels`, `message.groups`, `message.im`, `message.mpim`, `app_mention` |
| Bot scopes | `chat:write`, `channels:history`, `groups:history`, `im:history`, `mpim:history`, `app_mention:read`, `users:read`, `channels:read`, `im:write`, `im:read`, `files:read` |
| Env | `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_SIGNING_SECRET` |

> **The Marketplace caveat.** Slack considers the Marketplace the only appropriate channel for
> commercially distributed apps — including unlisted ones. Since 29 May 2025, new commercially
> distributed apps that are **not** approved in the Marketplace are limited to **1 request per
> minute** (max 15 objects) on `conversations.history` and `conversations.replies`, versus 50+
> req/min and 1,000 objects for internal apps. Marketplace apps are exempt. For internal use
> this is irrelevant; if you plan to sell your product, budget for Marketplace review.

### Email

1. Add your inbound domain in Resend (e.g. `inbox.example.com`) and set `EMAIL_INBOUND_DOMAIN`.
2. DNS at your registrar: the `MX` record Resend gives you (e.g.
   `inbound-smtp.<region>.amazonaws.com`, priority 10) plus the `TXT`/DKIM records it asks for.
3. Resend → Webhooks → event `email.received` → `${PUBLIC_URL}/webhooks/email/resend`. Resend
   signs with Svix; copy that signing secret to `RESEND_WEBHOOK_SECRET`.
4. `RESEND_API_KEY` for sending, `EMAIL_FROM_NAME` for the default display name.

Addresses are derived from the customer name (`acme@inbox.example.com`), with reserved locals
(`postmaster`, `abuse`, `admin`, `support`, …) suffixed and collisions numbered. Reply
threading uses a token in the local part (`acme+<token>@…`) plus `In-Reply-To`/`References`.

---

## Reverse proxy and TLS

The essentials for any reverse proxy:

- Terminate TLS at the proxy; providers require a valid certificate.
- **Do not buffer or rewrite request bodies** on `/webhooks/*` — every provider signs the raw
  bytes, and so do we.
- Allow bodies up to your media limit (`client_max_body_size 25m` or higher).
- If you serve the gateway under a path (`https://example.com/api` → `:4200`), set `PUBLIC_URL`
  to the full public prefix, including the path.

---

## Backups

| What | Where | Policy |
| --- | --- | --- |
| Everything transactional — connections, encrypted credentials, contacts, messages, deliveries | MySQL volume `channels-mysql` | `mysqldump` on a schedule, or volume snapshots. **Never** `docker compose down -v` in production. |
| `TOKEN_ENCRYPTION_KEY` | your secret manager | Back it up separately. A database restore without this key is useless — every connection would have to be reconnected. |
| Queues | Redis volume `channels-redis` (AOF on) | In-flight jobs only. A lost job is recoverable: replay deliveries, resend messages. |
| Media | gateway disk / object storage | Kept for `RETENTION_DAYS` (default 30). |

---

## Upgrading

```bash
git pull
docker compose build
docker compose up -d
docker compose exec api npx prisma migrate deploy    # if the release ships migrations
```

Migrations are additive within a major version. Read the release notes before jumping a major:
webhook payloads are versioned (`webhook-version: v1`), and v2 will remove the legacy
`X-Channels-*` headers that v1 still sends in parallel.

Roll back by checking out the previous tag and rebuilding; if a release included a destructive
migration it says so explicitly, and then you restore from a dump instead.

---

## Operations

| Task | How |
| --- | --- |
| Is a provider configured? | `GET /admin/providers` |
| Is a connection healthy? | `channels connections health conn_…` — token validity/expiry, webhook subscription, permissions, account type |
| Why did a delivery fail? | `channels events list --connection conn_…`, or the console's delivery view |
| Endpoint auto-paused | `channels webhook resume` |
| Re-deliver after an outage | `channels events replay --since <iso>` |
| Logs | `docker compose logs -f api worker` (JSON, pino) |
| Token about to expire | Watch `connection.token_expiring`; a maintenance job refreshes Instagram tokens daily |

Something not covered here? Open a
[discussion](https://github.com/melonhelp/channels/discussions). Security issues go to
**security@melonhelp.com** — see [SECURITY.md](../SECURITY.md).
