# `@melonhelp/channels-webhooks`

Verify [Melonhelp Channels](https://github.com/melonhelp/channels) webhooks.
**Zero runtime dependencies.** Node ≥ 18, Bun, Deno, Cloudflare Workers, or any
other Web Crypto runtime.

```bash
npm i @melonhelp/channels-webhooks
```

> Already using `@melonhelp/channels-sdk`? Everything here is re-exported from
> it — you do not need both.

## What it does

- Verifies **Standard Webhooks** (`webhook-id` / `webhook-timestamp` /
  `webhook-signature`) *and* the legacy `X-Channels-Signature: t=…,v1=<hex>`
  header that Channels keeps sending throughout `v1`.
- Case-insensitive header lookup: plain objects, Node's `IncomingHttpHeaders`,
  `Headers`, `Map`.
- Constant-time comparison, 300 s replay tolerance, multiple signatures for
  secret rotation.
- Typed envelope plus a discriminated union of every event in the catalog.

---

## Express

The HMAC covers the **raw** bytes, so keep them: `JSON.stringify(JSON.parse(x))`
is not byte-identical to `x` and the signature will not match.

```js
const express = require('express');
const { verifyWebhook, WebhookVerificationError } = require('@melonhelp/channels-webhooks');

const app = express();

app.post('/webhooks/channels', express.raw({ type: 'application/json' }), (req, res) => {
  let event;
  try {
    event = verifyWebhook({
      secret: process.env.CHANNELS_WEBHOOK_SECRET,
      headers: req.headers,
      body: req.body, // Buffer, straight from express.raw()
    });
  } catch (err) {
    if (err instanceof WebhookVerificationError) return res.status(err.status).json({ error: err.code });
    throw err;
  }

  // Answer fast: 2xx marks the event delivered, a timeout triggers a retry.
  res.sendStatus(200);

  if (event.type === 'message.received') {
    const { connection, message } = event.data;
    queue.add({ connectionId: connection.id, from: message.from.id, text: message.text });
  }
});
```

Or let the bundled middleware do it — it reads `req.rawBody`, falls back to
buffering the stream, and answers `401`/`400` itself:

```js
const { express: channelsWebhook } = require('@melonhelp/channels-webhooks');

app.post('/webhooks/channels', channelsWebhook(process.env.CHANNELS_WEBHOOK_SECRET), (req, res) => {
  handle(req.channelsEvent);
  res.sendStatus(200);
});
```

## Next.js (App Router)

```ts
// app/api/webhooks/channels/route.ts
import { verifyWebhookAsync, WebhookVerificationError } from '@melonhelp/channels-webhooks';

export async function POST(req: Request) {
  const body = await req.text(); // raw, before any parsing

  try {
    const event = await verifyWebhookAsync({
      secret: process.env.CHANNELS_WEBHOOK_SECRET!,
      headers: req.headers,
      body,
    });

    if (event.type === 'message.received') {
      await handleMessage(event.data); // fully typed
    }
    return Response.json({ received: true });
  } catch (err) {
    if (err instanceof WebhookVerificationError) {
      return Response.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}
```

Shorter, with the same behaviour:

```ts
import { fetchHandler } from '@melonhelp/channels-webhooks';

export const POST = fetchHandler(process.env.CHANNELS_WEBHOOK_SECRET!, async (event) => {
  if (event.type === 'message.received') await handleMessage(event.data);
});
```

## Python

Same verification, standard library only:

```python
from melonhelp_channels import verify_webhook

event = verify_webhook(secret, request.headers, request.body)
```

See [`sdks/python`](../../sdks/python).

---

## API

### `verifyWebhook({ secret, headers, body, toleranceSeconds?, now? })`

Returns the parsed `ChannelsWebhookEvent`. Synchronous everywhere.

| Option | Default | |
|---|---|---|
| `secret` | — | `whsec_…` from the console |
| `headers` | — | object, `Headers`, `Map`, or `[key, value]` pairs |
| `body` | — | `string`, `Uint8Array`/`Buffer` or `ArrayBuffer` — **raw** |
| `toleranceSeconds` | `300` | replay window; `0` disables the check |
| `now` | `Date.now()` | clock override, for tests |

`constructEvent` is an alias, for people arriving from Stripe.

**`verifyWebhookAsync(...)`** is the same, as a promise. Both work on every
runtime; the async one uses `node:crypto` when available and the Web Crypto
`subtle` API otherwise, so prefer it inside Workers and Next.js route handlers.

### `WebhookVerificationError`

`code` is one of:

| `code` | Meaning | Suggested response |
|---|---|---|
| `missing_headers` | No usable signature headers | 401 |
| `invalid_timestamp` | Timestamp absent or not an integer | 401 |
| `timestamp_out_of_range` | Outside the tolerance — replay | 401 |
| `invalid_signature` | Nothing matched the secret | 401 |
| `invalid_body` | Not JSON, or not an event envelope | 400 |

`err.status` already carries that suggestion. Never answer `2xx` on a failure:
that marks the event delivered and stops the retries.

### `signWebhook({ secret, id, timestamp?, body })`

Signs a body the way the gateway does — both schemes — and returns
`{ id, timestamp, signature, legacySignature, headers }`. For tests and local
fakes; the real sender lives in the gateway.

```ts
const signed = signWebhook({ secret, id: 'dlv_test', body });
await fetch('http://localhost:3000/webhooks/channels', {
  method: 'POST',
  headers: signed.headers,
  body,
});
```

### Framework helpers

| Export | For |
|---|---|
| `express(secret, options?)` (alias `expressMiddleware`) | Express / Connect middleware |
| `next(secret, options?)` (alias `nextRouteHandler`) | `Request` → `Promise<event>` |
| `fetchHandler(secret, handler, options?)` | A whole `fetch`-style endpoint |

### Types

`ChannelsWebhookEvent` is a discriminated union — narrowing on `type` gives you
the right `data`:

```ts
import type { ChannelsWebhookEvent } from '@melonhelp/channels-webhooks';

function handle(event: ChannelsWebhookEvent) {
  switch (event.type) {
    case 'message.received':
      return reply(event.data.message.text);        // EventMessage
    case 'message.status':
      return track(event.data.delivery.status);     // 'sent' | 'failed'
    case 'conversation.window_closed':
      return warn(event.data.window.expiresAt);     // Window
  }
}
```

`WEBHOOK_EVENT_TYPES` lists every type, and `isEventType(event, 'ping')` narrows
without a `switch`.

---

## The contract in one screen

```
POST {your webhookUrl}
webhook-id: dlv_…                 ← idempotency key: process each id once
webhook-timestamp: 1725300000     ← unix seconds; reject if >300 s off
webhook-signature: v1,<base64>    ← may list several, space-separated
webhook-version: v1
X-Channels-Event: message.received
```

Signed content is `{id}.{timestamp}.{body}`, keyed with the **decoded** bytes of
`whsec_<base64>`.

The legacy pair (`X-Channels-Delivery`, `X-Channels-Signature: t=…,v1=<hex>`) is
sent in parallel through all of `v1` and removed in `v2`. It keys the HMAC with
the secret **string** verbatim, over `{t}.{body}`. This package accepts either.

**Retries**: immediately, then `min(2^n × 5s, 6h)`, up to 14 attempts (~3 days).
`2xx` = delivered, `410` = stop without recording a failure, anything else
retries. Ten consecutive failures pause the webhook — resume with
`POST /v1/webhook/resume`.

Full details: [`docs/CONTRACT.md`](../../docs/CONTRACT.md) and
[`spec/webhooks.yaml`](../../spec/webhooks.yaml).

## Licence

Apache-2.0
