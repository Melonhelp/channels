# @melonhelp/channels-react

React components and hooks for [Melonhelp Channels](https://github.com/melonhelp/channels) —
the open-source messaging channels gateway for WhatsApp, Instagram DMs, Slack and email.

The package is deliberately small: it renders the **connect** flow (a button that sends the
user to the hosted onboarding page and reads the result when they come back) and a couple of
presentational pieces. It never talks to the API itself, so your API key stays on the server.

```bash
npm i @melonhelp/channels-react
# peer: react >= 18
```

- ESM + CJS, `"use client"` banner (drop it straight into the Next.js App Router).
- No CSS framework, no stylesheet import: inline styles plus a `className` on every element.
- Zero runtime dependencies beyond React.

---

## The one rule

**`chk_…` API keys never reach the browser.** `<ConnectButton>` takes a `createSetupLink`
function that you implement on the server (a Next.js server action, a route handler, your own
`POST /api/connect`). The component only calls it and follows the URL it returns.

---

## Quick start (Next.js App Router)

```tsx
// app/connect/actions.ts
'use server';

import { Channels } from '@melonhelp/channels-sdk';

const channels = new Channels({ apiKey: process.env.CHANNELS_API_KEY! });

export async function createInstagramSetupLink() {
  const link = await channels.setupLinks.create({
    channel: 'instagram',
    customer: { ref: 'acme-inc', name: 'Acme Inc' },
    returnUrl: 'https://app.example.com/connect',
    failureUrl: 'https://app.example.com/connect?failed=1',
  });
  return link.url; // the component also accepts the whole SetupLink object
}
```

```tsx
// app/connect/page.tsx
'use client';

import { ConnectButton, failureMessage } from '@melonhelp/channels-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { createInstagramSetupLink } from './actions';

export default function ConnectPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      <ConnectButton
        channel="instagram"
        createSetupLink={createInstagramSetupLink}
        onConnected={({ connectionId }) => {
          console.log('connected', connectionId);
          router.refresh();
        }}
        onFailed={({ reason }) => setError(failureMessage(reason))}
      />
      {error ? <p role="alert">{error}</p> : null}
    </>
  );
}
```

That is the whole flow:

1. the user clicks, your server action creates a setup link (`POST /v1/setup-links`),
2. the browser goes to the hosted page (`/connect/instagram/setup_…`) and the user authorizes
   the account with Meta / Slack,
3. Channels sends them back to your `returnUrl` with
   `?channels=connected&channel=instagram&connectionId=conn_…&setupLinkId=setup_…`,
4. `<ConnectButton>` (or `useChannelsReturn`) reads that, fires your callback, and removes the
   parameters from the address bar so a refresh does not replay them.

---

## Components

### `<ConnectButton>`

| Prop | Type | Notes |
| --- | --- | --- |
| `channel` | `'whatsapp' \| 'instagram' \| 'slack' \| 'email'` | required |
| `createSetupLink` | `() => Promise<string \| SetupLink>` | required, **server-side** |
| `onConnected` | `(result) => void` | fires on the return leg |
| `onFailed` | `(result, error?) => void` | return leg **and** a failing `createSetupLink()` |
| `label` | `ReactNode` | default `Connect Instagram` |
| `loadingLabel` | `ReactNode` | default `Redirecting…` |
| `theme` | `ChannelsTheme` | `accent`, `radius`, `fontFamily`… |
| `hideIcon` | `boolean` | drop the glyph |
| `navigate` | `(url) => void` | escape hatch; defaults to `window.location.assign` |

Every other prop is forwarded to the `<button>` (`className`, `style`, `disabled`, `id`, …).
Keep the button mounted on the page you set as `returnUrl` — that is where the callbacks fire.

### `<ConnectionCard>`

Presentational card for one connection: icon, name, status pill, optional window badge, and an
optional **Disconnect** button. It never calls the API — you pass the data and the handler.

```tsx
<ConnectionCard
  connection={connection}          // from channels.connections.list()
  window={contact.window}          // optional
  onDisconnect={async (c) => { await disconnectAction(c.id); }}
>
  <small>Last inbound: {connection.lastInboundAt}</small>
</ConnectionCard>
```

### `<WindowBadge>`

Shows whether you can still reply, with a live countdown: `Open · 3h 12m left`,
`Human agent · 6d 4h left`, `Closed`.

```tsx
<WindowBadge window={event.data.window} />
```

`state` comes straight from the event: `open` (inside the 24 h service window),
`human_agent` (Instagram's 7-day handover) or `closed`. Slack and email have no window and
always arrive as `open` with `expiresAt: null`, so the badge shows no countdown.

### `<ChannelIcon>`

Inline SVG glyphs for the four channels — no icon font, no network request.

```tsx
<ChannelIcon channel="whatsapp" size={24} />
<ChannelIcon channel="slack" color="currentColor" title={null} />
```

---

## Hooks

### `useChannelsReturn(options?)`

Parses `window.location`, fires `onConnected` / `onFailed` **once**, and cleans the URL. Use it
directly when your connect button lives somewhere else (or is not a button at all).

```tsx
const result = useChannelsReturn({
  channel: 'whatsapp',      // optional: ignore returns for other channels
  cleanUrl: true,           // default
  onConnected: (r) => refetch(),
  onFailed: (r) => toast.error(failureMessage(r.reason)),
});
```

Also exported: `parseChannelsReturn(search)`, `stripChannelsParams(href)`,
`failureMessage(reason)` and `FAILURE_MESSAGES` — the documented failure slugs
(`user_denied`, `not_professional_account`, `link_expired`, `already_used`,
`account_already_connected`, `reconnect_mismatch`, …) with English copy.

### `useSetupLinkStatus(statusUrl, options?)`

Polls the **public** `GET /connect/:channel/:token/status` endpoint. Useful when you open the
hosted page in a popup or a new tab instead of navigating away, or to show "waiting for the
customer to finish…" in your own UI.

```tsx
const { status, setupStatus, connectionId, done, error } = useSetupLinkStatus(
  `${gatewayUrl}/connect/instagram/${setupLinkId}/status`,
  { intervalMs: 2000, onCompleted: () => router.refresh() },
);
```

Polling stops on the first terminal state (`completed`, `failed`, `expired`, `revoked`).
No API key is involved — the endpoint is public and scoped to that one token.

> Webhooks are still the source of truth. Polling is a UI convenience; `setup.completed` and
> `connection.updated` are what you should persist.

---

## Theming

```tsx
<ConnectButton
  channel="slack"
  createSetupLink={createSlackSetupLink}
  theme={{ accent: '#4A154B', accentForeground: '#fff', radius: 12 }}
  className="my-button"      // replaces the default class, keeps inline styles
  style={{ width: '100%' }}  // merged last, so it always wins
/>
```

Tokens: `accent`, `accentForeground`, `background`, `foreground`, `muted`, `border`, `radius`,
`fontFamily`. To restyle the **hosted** page instead (the one your customer sees at Meta/Slack
consent time), pass `theme` and `language` to `setupLinks.create()` — see
[docs/INTEGRATION.md](../../docs/INTEGRATION.md).

---

## Development

```bash
pnpm --filter @melonhelp/channels-react build      # tsup → dist (ESM + CJS + d.ts)
pnpm --filter @melonhelp/channels-react test       # vitest + @testing-library/react
pnpm --filter @melonhelp/channels-react typecheck
```

Apache-2.0 · part of the [Melonhelp Channels](https://github.com/melonhelp/channels) monorepo.
