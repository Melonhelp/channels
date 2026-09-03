# `@melonhelp/channels-mcp`

Model Context Protocol server for [Melonhelp Channels](https://github.com/melonhelp/channels) —
one API for WhatsApp, Instagram, Slack and Email. It lets an agent inspect connections, check a
messaging window, send a message, replay events and read the documentation.

## Install

### Claude Code

```bash
claude mcp add channels --env CHANNELS_API_KEY=chk_… -- npx -y @melonhelp/channels-mcp
```

### Claude Desktop

`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "channels": {
      "command": "npx",
      "args": ["-y", "@melonhelp/channels-mcp"],
      "env": { "CHANNELS_API_KEY": "chk_…" }
    }
  }
}
```

### Cursor

`.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```json
{
  "mcpServers": {
    "channels": {
      "command": "npx",
      "args": ["-y", "@melonhelp/channels-mcp"],
      "env": { "CHANNELS_API_KEY": "chk_…" }
    }
  }
}
```

The server talks to `http://localhost:4200` by default. Point it at your gateway with `"CHANNELS_API_URL": "https://channels.example.com"` in `env`.

### HTTP mode

```bash
npx @melonhelp/channels-mcp --http --port 8765
# → Streamable HTTP at http://127.0.0.1:8765/mcp, health check at /healthz
```

Stateless: one server instance per request, so several clients can share the process. The API
key comes from the caller's `Authorization: Bearer <key>` header (or `X-API-Key`), falling back
to `CHANNELS_API_KEY`. Bind with `--host 0.0.0.0` only behind something that terminates TLS.

```bash
claude mcp add --transport http channels http://127.0.0.1:8765/mcp
```

## Tool design

Twelve grouped tools instead of one per endpoint, so the tool list stays cheap in context.
Every tool takes `{ action, params }`, and **`action: "help"` returns that tool's parameter
schema plus worked examples** — the model discovers what it needs instead of carrying 60 tool
definitions around.

| Tool | Actions | Read-only |
|---|---|---|
| `channels_status` | `get` | ✅ |
| `channels_docs` | `search`, `get`, `list` | ✅ |
| `customers` | `list`, `get` | ✅ |
| `setup_links` | `create`, `get`, `revoke` | — |
| `connections` | `list`, `get`, `health`, `resubscribe`, `disconnect`, `remove` | — |
| `contacts` | `list`, `get` | ✅ |
| `messages` | `send`, `list`, `get` | — |
| `events` | `list`, `replay`, `trigger` | — |
| `instagram` | `accounts`, `comments`, `private_reply`, `comment_action`, `ice_breakers`, `persistent_menu`, `profile` | — |
| `whatsapp` | `templates`, `resolve` | — |
| `routes` | `set`, `delete` | — |
| `webhook` | `test`, `resume` | — |

Every tool also answers `help`. Read-only tools are annotated with
`annotations.readOnlyHint: true`, so a client can auto-approve them; individual actions say
`(read-only)` or `(writes)` in their help output.

```jsonc
// Discover
{ "name": "messages", "arguments": { "action": "help" } }

// Act
{ "name": "messages", "arguments": {
    "action": "send",
    "params": { "connectionId": "conn_x1y2", "to": "6789012345678901", "text": "On its way!" }
} }
```

## Resources

| URI | Contents |
|---|---|
| `channels://docs/contract` | `docs/CONTRACT.md` — API surface, webhook envelope, full event catalogue |
| `channels://docs/instagram` | `docs/INSTAGRAM_API.md` — setup links, the 24h window, media, comments |

Both are bundled into the build (`scripts/bundle-docs.mjs`), so `channels_docs` answers
offline with no API key. Prefer `channels_docs` with a keyword over reading a whole resource.

## What the server teaches the model

The instructions shipped with the handshake state the two rules the platforms enforce, because
they are the most common source of failed sends:

- **Instagram has no templates.** Outside the 24h window you cannot write first.
- **`humanAgent` (Meta's `HUMAN_AGENT` tag)** extends the window to 7 days and is legitimate
  **only when a real person is replying**. Using it from a bot is grounds for losing the app.

API errors come back as the slug plus an actionable hint, e.g. `422 window_expired` explains
the template/`humanAgent` fork rather than just failing.

## Development

```bash
pnpm --filter @melonhelp/channels-mcp build   # bundles the docs, then tsup
pnpm --filter @melonhelp/channels-mcp test    # registry + help + docs search, no network
```

> The server talks to the API through a small internal `fetch` client (`src/api.ts`). Once
> `@melonhelp/channels-sdk` ships, that file is the only thing that needs to change.
