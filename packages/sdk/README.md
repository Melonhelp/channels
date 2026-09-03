# `@melonhelp/channels-sdk`

Typed client for [Melonhelp Channels](https://github.com/melonhelp/channels) —
WhatsApp, Instagram, Slack and Email behind one `/v1` surface.

```bash
npm i @melonhelp/channels-sdk
```

ESM + CJS, Node ≥ 18. The only dependency is
[`@melonhelp/channels-webhooks`](../webhooks), which is re-exported here, so a
webhook handler needs nothing else.

## Quickstart

The whole product in four steps: create a setup link, redirect the customer,
receive their messages as webhooks, reply.

### 1. Create a setup link

```ts
import { Channels } from '@melonhelp/channels-sdk';

const channels = new Channels({ apiKey: process.env.CHANNELS_API_KEY });

const link = await channels.setupLinks.create({
  channel: 'instagram',
  customer: { ref: 'workspace_42', name: 'Acme SRL' }, // your own tenant id
  returnUrl: 'https://app.acme.com/settings/channels',
  theme: { primaryColor: '#0B5FFF' },
  language: 'es',
});
```

### 2. Redirect the customer to `link.url`

They connect their account on a page branded with your `theme`, and come back at

```
https://app.acme.com/settings/channels?channels=connected&channel=instagram&connectionId=conn_…&setupLinkId=setup_…
```

or `?channels=failed&reason=<slug>`. Do not rely only on the redirect — the tab
can be closed. The `setup.completed` webhook is the reliable signal, and
`channels.setupLinks.get(id)` lets you poll.

### 3. Receive messages

```ts
// app/api/webhooks/channels/route.ts
import { verifyWebhookAsync, WebhookVerificationError } from '@melonhelp/channels-sdk';

export async function POST(req: Request) {
  const body = await req.text(); // raw bytes — never re-serialize
  try {
    const event = await verifyWebhookAsync({
      secret: process.env.CHANNELS_WEBHOOK_SECRET!,
      headers: req.headers,
      body,
    });
    if (event.type === 'message.received') await enqueue(event.data);
    return Response.json({ received: true });
  } catch (err) {
    if (err instanceof WebhookVerificationError) {
      return Response.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}
```

Dedupe on `event.id` (`dlv_…`): retries and replays can deliver the same event
twice. `channels.webhooks.verify({ headers, body })` does the same thing using
the client's `webhookSecret` option.

### 4. Reply

```ts
await channels.messages.send({
  connectionId: event.data.connection.id,
  to: event.data.message.from.id,
  text: '¡Gracias por escribir! Ya te ayudo.',
});
```

## Errors

Every failure throws a `ChannelsError` subclass. Branch on the class, or on the
`code` slug.

```ts
import { RateLimitError, WindowExpiredError } from '@melonhelp/channels-sdk';

try {
  await channels.messages.send({ connectionId, to, text });
} catch (err) {
  if (err instanceof WindowExpiredError) {
    // The 24 h service window closed.
    // WhatsApp: reopen it with an approved template.
    if (connection.channel === 'whatsapp') {
      await channels.messages.send({
        connectionId,
        to,
        template: { name: 'order_update', language: 'es_AR' },
      });
    }
    // Instagram: there is no template. Wait for the customer to write again.
    console.log('closed since', err.window?.expiresAt);
  } else if (err instanceof RateLimitError) {
    await retryIn(err.retryAfter ?? 5);
  } else {
    throw err;
  }
}
```

| Class | Status | Typical `code` |
|---|---|---|
| `AuthenticationError` | 401 / 403 | `unauthorized` |
| `NotFoundError` | 404 | `connection_not_found` |
| `IdempotencyError` | 409 | `idempotency_key_reused` |
| `WindowExpiredError` | 422 | `window_expired` (exposes `.window`) |
| `InvalidRequestError` | 400 / 422 | anything else |
| `RateLimitError` | 429 | `rate_limited` (exposes `.retryAfter`) |
| `ServerError` | 5xx | `internal_error` |
| `ConnectionError` / `TimeoutError` | — | no response at all |

Every error carries `status`, `code`, `detail`, `requestId` and the raw `body`.
Quote `requestId` in support tickets.

## Retries and idempotency

`429`, `5xx` and network failures are retried with exponential backoff and full
jitter, honouring `Retry-After`. `maxRetries` defaults to `2`.

Only requests that are safe to repeat are retried: `GET`, `HEAD`, `PUT`,
`DELETE` always, and `POST` **only when it carries an `Idempotency-Key`**.

Because a duplicated message is one your customer sees and you pay for,
`messages.send()` generates an `Idempotency-Key` automatically whenever
`maxRetries > 0` and you did not pass one. The gateway caches the first response
for a key for 24 h and replays it verbatim; reusing a key with a different body
is a `409`.

An auto-generated key only survives within the process. Pass your own — derived
from something stable in your domain — to make it survive a restart or a
cross-process retry:

```ts
await channels.messages.send(
  { connectionId, to, text },
  { idempotencyKey: `reply:${ticketId}:${replyId}` },
);
```

Turn the safety net off (and the retries with it) with `maxRetries: 0`.

## Pagination

`list()` returns something that is both awaitable and async-iterable:

```ts
// One page.
const page = await channels.connections.list({ customer: 'workspace_42' });
console.log(page.data, page.nextCursor, page.hasNextPage());

// Every page, lazily.
for await (const connection of channels.connections.list({ channel: 'whatsapp' })) {
  console.log(connection.id, connection.displayName);
}

// Everything at once (careful with large accounts).
const events = await channels.events.list({ type: 'message.status' }).all();
```

## Configuration

```ts
new Channels({
  apiKey: process.env.CHANNELS_API_KEY,        // or CHANNELS_API_KEY
  baseUrl: 'http://localhost:4200',            // or CHANNELS_BASE_URL
  webhookSecret: process.env.CHANNELS_WEBHOOK_SECRET,
  timeoutMs: 60_000,                           // 0 disables
  maxRetries: 2,                               // 0 disables
  fetch: undiciFetch,                          // proxies, tests
  defaultHeaders: { 'x-tenant': 'acme' },
});
```

## Resources

| | |
|---|---|
| `me()` | project, webhook URL, usage |
| `webhook` | `test()`, `resume()` |
| `customers` | `list()`, `get(ref)`, `update(ref, params)` |
| `setupLinks` | `create()`, `get(id)`, `update(id, params)`, `revoke(id)` |
| `connections` | `list()`, `get(id)`, `update()`, `disconnect()`, `remove()`, `resubscribe()`, `health()` |
| `contacts` | `list(connectionId)`, `get(connectionId, peerId)` |
| `messages` | `send(input, options?)`, `get(id)`, `list(connectionId, params?)` |
| `media` | `download(id)` → `{ bytes, contentType, filename, size }` |
| `events` | `list(params?)`, `replay(params)` |
| `routes` | `create(params)`, `delete(connectionId)` |
| `test` | `trigger({ type })` |
| `instagram.accounts` | `list`, `get`, `refreshToken`, `resubscribe`, `health`, `remove`, `profile`, `contact`, `send`, `reconcile`, plus `comments`, `iceBreakers`, `persistentMenu` |
| `whatsapp` | `setupLink`, `resolve`, `templates.{examples,list,create}`, `backfill`, `evolution.{create,qr}` |
| `slack` | `setupLink`, `channels(connectionId)` |
| `email` | `createAddress`, `listAddresses` |
| `webhooks` | `verify`, `verifyAsync`, `constructEvent`, `sign` |

### Sending

Exactly one payload per call: `text`, `media`, `template`, `action`, `reaction`,
`quickReplies`, `buttons` or `generic`.

```ts
await channels.messages.send({ connectionId, to, text: 'hola' });

await channels.messages.send({
  connectionId,
  to,
  media: { url: 'https://cdn.acme.com/factura.pdf', kind: 'document', filename: 'factura.pdf' },
});

// Instagram quick replies — the tap arrives as a `message.postback` event.
await channels.messages.send({
  connectionId,
  to,
  text: '¿En qué te ayudo?',
  quickReplies: [
    { title: 'Envíos', payload: 'SHIPPING' },
    { title: 'Devoluciones', payload: 'RETURNS' },
  ],
});
```

Check the window before you send, if you would rather not catch:

```ts
const contact = await channels.contacts.get(connectionId, peerId);
if (contact.window.state === 'closed') { /* template, or wait */ }
```

### Media

Event attachments are references, not bytes, and the URL needs your API key:

```ts
for (const item of event.data.message.media) {
  const file = await channels.media.download(item.id);
  await bucket.put(file.filename, file.bytes, { contentType: file.contentType });
}
```

## Self-hosting

The client talks to any Channels gateway. Point `baseUrl` (or
`CHANNELS_BASE_URL`) at your deployment; without it the client uses
`http://localhost:4200`.

## Licence

Apache-2.0
