# Contributing

Thanks for being here. Bug reports, docs fixes and new channel providers are all welcome.

- **Bug or feature?** Open an [issue](https://github.com/melonhelp/channels/issues) using the
  templates.
- **Question or idea?** Use [Discussions](https://github.com/melonhelp/channels/discussions).
  Spanish is fine — we answer in both languages.
- **Security problem?** Do **not** open an issue. Email **security@melonhelp.com** —
  see [SECURITY.md](./SECURITY.md).

## Getting set up

```bash
git clone https://github.com/melonhelp/channels && cd channels
pnpm install                       # pnpm 9, Node 20+
cp .env.example .env               # then: openssl rand -hex 32 → TOKEN_ENCRYPTION_KEY
docker compose up -d mysql redis   # or bring your own on :3306 / :6379

pnpm db:push
pnpm db:seed                       # prints an API key and a webhook secret
pnpm dev                           # gateway on :4200
pnpm dev:console                   # console on :3200
```

Set `FAKE_PROVIDERS=1` in `.env`. Providers then return fake ids instead of calling Meta, Slack
or Resend, so you can exercise onboarding, sending and retries without any real account.
**Never develop against a customer's real connection.**

```bash
pnpm typecheck                                     # everything
pnpm test                                          # everything
pnpm --filter @melonhelp/channels-react test       # one package
pnpm --filter './packages/*' build                 # build the publishable packages
```

CI runs install → typecheck → test on Node 20 and 22. Keep it green.

## Repository layout

```
apps/gateway        Express + Prisma (MySQL) + BullMQ. The service and the worker share an image.
apps/console        Next.js console.
packages/sdk        @melonhelp/channels-sdk      typed TS client
packages/webhooks   @melonhelp/channels-webhooks zero-dependency verifier
packages/react      @melonhelp/channels-react    <ConnectButton/> and friends
packages/cli        @melonhelp/channels-cli      channels listen / trigger / send
packages/mcp        @melonhelp/channels-mcp      MCP server
sdks/python         melonhelp-channels           PyPI client
spec/               openapi.yaml + webhooks.yaml — the machine-readable contract
examples/           next-app, express-webhook, python-fastapi
docs/               docs (English; CONTRACT.md in Spanish)
```

## House rules

- **`docs/CONTRACT.md` is the source of truth.** API shapes, event names, headers.
  Changing anything there is a contract change: update `spec/`, the SDK types, the docs and the
  examples in the same PR, and say so in the description.
- **TypeScript, strict.** No `any` that could be a type. Relative imports, no `@/` alias in the
  gateway.
- **Ids are prefixed and short** (`conn_`, `msg_`, `dlv_`, `setup_`) via `shared/ids.ts`. Never
  expose a raw CUID in a URL.
- **Never log secrets, tokens or message bodies.** Credentials are encrypted at rest with
  `TOKEN_ENCRYPTION_KEY`; keep it that way.
- **Verify raw bytes.** Every provider signs the exact body. If you touch webhook ingestion,
  do not let a body parser near it.
- **Webhook payload changes are versioned.** Additive fields are fine; renaming or removing one
  is a v2 change.
- **Public docs are in English**, design docs stay in Spanish, code and comments in English.
- **No dependencies in `packages/webhooks`.** That is the point of it.

## Commits and PRs

Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`), scoped where it
helps: `feat(instagram): private replies`.

A good PR: one concern, tests for the behaviour you changed, docs updated when the public
surface moved, and a description that says what breaks. Draft PRs are welcome early — ask
before building something large, especially a new provider.

## Adding a channel provider

The most useful contribution. Telegram, Discord, SMS, LINE and Messenger are all unclaimed.

A provider implements `ChannelProvider` (`apps/gateway/src/core/providers/registry.ts`):
`enabled()`, `sendText`, and optionally `sendMedia`, `sendTemplate`, `sendAction`, `fetchMedia`,
`fetchPeerProfile`, `disconnect`, `remove`, `resubscribe`, `health`.

A complete one includes:

1. **Ingest** — a route under `/webhooks/<provider>` that verifies the provider's signature
   **fail-closed** (503 when unconfigured, 401 when it does not match) and normalizes into
   `InboundInput`.
2. **Demux** — route the payload to a `Connection` by a stable provider-side id
   (`Connection.externalId`).
3. **Onboarding** — a `/connect/:channel/:token` starter, so customers connect their own
   account through a setup link.
4. **Window semantics** — declare whether the channel has a reply window and how it reopens.
5. **Idempotency** — dedupe on the provider's message id; assume redelivery.
6. **Tests** — signature verification, normalization, and one end-to-end send with a fake client.
7. **Docs** — a row in the README channel table and a section in `docs/INTEGRATION.md`.

Deliberate constraints: providers live in this monorepo (no separate npm packages before v2),
and a provider must never bypass the outbox — everything goes through the queue so retries,
replay and the window checks apply uniformly.

## Licensing of contributions

The core is **Apache 2.0**. By contributing you agree your contribution is licensed the same
way (Apache 2.0 §5 — no separate CLA).

## Code of conduct

Be decent. Assume good faith, keep it technical, and remember that people are reading in their
second language. Harassment gets you removed; conduct concerns go to **hello@melonhelp.com**.
