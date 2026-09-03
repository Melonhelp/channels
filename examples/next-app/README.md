# Next.js example

App Router app that does the two things every Channels integration needs:

1. **Connect an account** — `<ConnectButton>` calls a **server action** that creates a hosted
   setup link with `@melonhelp/channels-sdk`, then sends the user to it. On the way back the
   component reads `?channels=connected&…` and refreshes the connection list.
2. **Receive and reply** — `app/api/webhooks/channels/route.ts` verifies the signature with
   `@melonhelp/channels-webhooks` and answers every `message.received` with `messages.send`.

```
app/
  page.tsx                        server component — lists connections
  connect-panel.tsx               client component — three ConnectButtons + cards
  actions.ts                      'use server' — setupLinks.create / connections.disconnect
  api/webhooks/channels/route.ts  verify + auto-reply
lib/channels.ts                   the SDK client (server-only)
```

## Run it

```bash
cp .env.example .env.local        # fill CHANNELS_API_KEY + CHANNELS_WEBHOOK_SECRET
pnpm install                      # from the repo root
pnpm --filter @melonhelp/example-next-app dev
```

The gateway has to be running — `docker compose up -d` at the repo root, then
`pnpm db:seed` prints an API key and a webhook secret. See
[docs/QUICKSTART.md](../../docs/QUICKSTART.md).

Point the events at this app while you develop — no tunnel needed, the CLI polls the gateway
and re-signs every event exactly like production does:

```bash
npx @melonhelp/channels-cli listen --forward-to http://localhost:3000/api/webhooks/channels
```

In another terminal, fire one:

```bash
npx @melonhelp/channels-cli trigger message.received
```

## Notes

- **The API key never leaves the server.** `lib/channels.ts` is only imported from server
  components, server actions and the route handler. `<ConnectButton>` receives a function, not
  a key.
- **The webhook body must stay raw.** The route handler reads `request.text()` inside the
  verifier; do not parse the body before verifying it — `JSON.stringify(JSON.parse(x))` is not
  byte-identical to `x` and the HMAC will not match.
- **Idempotency** uses an in-memory `Set` here. In production, store `webhook-id` (`dlv_…`)
  with a unique index: Channels retries for ~3 days and the same delivery can arrive twice.
- **The redirect is a hint, not the truth.** `?channels=connected` is good for UX; persist the
  connection when `setup.completed` / `connection.updated` arrives on the webhook.
- **Windows.** The handler skips the reply when `window.open` is false. WhatsApp needs an
  approved template to reopen a closed conversation; Instagram has the 7-day human-agent
  window for replies actually written by a person.

See [docs/INTEGRATION.md](../../docs/INTEGRATION.md) for the full event catalog.
