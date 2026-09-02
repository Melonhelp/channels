# Integration guide

Everything you need to receive and send messages through Melonhelp Channels. This document
describes the **v1** contract; the normative source is [CONTRACT.md](./CONTRACT.md) and
`spec/openapi.yaml`.

- [1. Authentication](#1-authentication)
- [2. Receiving events](#2-receiving-events)
- [3. Verify the signature](#verify-the-signature)
- [4. Idempotency and ordering](#4-idempotency-and-ordering)
- [5. Event catalog](#5-event-catalog)
- [6. Replying](#6-replying)
- [7. The messaging window](#7-the-messaging-window)
- [8. Setup links](#8-setup-links)
- [9. Routes: debounce, filters, per-connection URLs](#9-routes-debounce-filters-per-connection-urls)
- [10. Media](#10-media)
- [11. Delivery, retries, replay](#11-delivery-retries-replay)
- [12. Testing](#12-testing)
- [13. Errors](#13-errors)

---

## 1. Authentication

```
Authorization: Bearer chk_<prefix>_<secret>
```

One key per **project**. `/webhooks/*` (provider ingest), `/oauth/*` and `/connect/*` are public
— they authenticate with the provider's own signature or a single-use token.

```bash
curl -s $CHANNELS_API_URL/v1/me -H "authorization: Bearer $CHANNELS_API_KEY"
```

```jsonc
{
  "project": { "id": "sub_kq3…", "name": "Acme", "keyPrefix": "chk_ab12cd34" },
  "webhookUrl": "https://app.example.com/webhooks/channels",
  "usage": { "messages": 12488, "connections": 2, "periodEnd": "2026-10-01T00:00:00.000Z" }
}
```

Keys are shown once. Rotate from the console; the old key keeps working for a grace period so
you can deploy without downtime.

**Vocabulary** (internals differ, see [CONTRACT.md](./CONTRACT.md#vocabulario-público)):

| Term | Id | What it is |
| --- | --- | --- |
| project | `sub_…` | you, the API consumer |
| customer | `ten_…` | one of *your* tenants. `external_customer_id` is your own id for them |
| connection | `conn_…` | one connected account: a number, an IG account, a Slack workspace, an address |
| contact | `ct_…` | the person on the other side, identified by `peerId` |
| message | `msg_…` in, `out_…` out | |
| event delivery | `dlv_…` | one attempt to POST an event to you — **the idempotency key** |
| setup link | `setup_…` | the hosted connect page |

---

## 2. Receiving events

You register one webhook URL per project (plus optional per-connection overrides, §9). Every
event is a `POST` with a JSON envelope and [Standard Webhooks](https://www.standardwebhooks.com/)
headers.

```http
POST /webhooks/channels HTTP/1.1
content-type: application/json
webhook-id: dlv_8fk21ba9
webhook-timestamp: 1788436800
webhook-signature: v1,K5o2s8Ff3mS1p9Q7yZ+n0hFbW2eXcVtA1uY3rL8mJ4k=
webhook-version: v1
x-channels-event: message.received
```

```jsonc
{
  "id": "dlv_8fk21ba9",
  "type": "message.received",
  "timestamp": "2026-09-03T12:00:00.000Z",
  "version": "v1",
  "data": {
    "connection": {
      "id": "conn_7hq2", "channel": "instagram", "provider": "INSTAGRAM",
      "externalId": "17841400000000000", "displayName": "@acme", "status": "ACTIVE"
    },
    "customer": { "id": "ten_4b1", "ref": "acme-inc", "name": "Acme Inc" },
    "contact": { "id": "ct_9z2", "peerId": "1782934…", "name": "Ana", "handle": "ana.p" },
    "message": {
      "id": "msg_2kd8", "direction": "inbound", "origin": "customer", "kind": "text",
      "providerMessageId": "aWdfZG…",
      "from": { "id": "1782934…", "name": "Ana" }, "to": { "id": "17841400000000000" },
      "text": "hi, is this available?",
      "media": [], "thread": null,
      "timestamp": "2026-09-03T11:59:58.000Z"
    },
    "window": {
      "state": "open", "open": true,
      "expiresAt": "2026-09-04T11:59:58.000Z",
      "humanAgentExpiresAt": null,
      "lastInboundAt": "2026-09-03T11:59:58.000Z"
    }
  }
}
```

`data.connection` and `data.customer` are present on **every** event type. `x-channels-event`
duplicates `body.type` so a router can dispatch without parsing.

During v1 we also send the legacy headers `X-Channels-Delivery` and
`X-Channels-Signature: t=…,v1=<hex>`. They are removed in v2 — use the `webhook-*` ones.

---

## Verify the signature

**Rules, in order of how often they are broken:**

1. Verify the **raw bytes** of the body. `JSON.stringify(JSON.parse(body))` is not
   byte-identical to `body` and the HMAC will not match.
2. The signed content is `` `${webhook-id}.${webhook-timestamp}.${rawBody}` ``.
3. The key is the secret **after** `whsec_`, **base64-decoded**.
4. Reject when `|now − webhook-timestamp| > 300s`.
5. `webhook-signature` may hold several space-separated signatures during a rotation
   (`v1,<b64> v1,<b64>`). Any match is enough.
6. Compare in constant time.

### Node — the package

```bash
npm i @melonhelp/channels-webhooks     # zero dependencies
```

```ts
import express from 'express';
import { express as channelsWebhook } from '@melonhelp/channels-webhooks';

app.post(
  '/webhooks/channels',
  express.raw({ type: 'application/json' }),      // keep the bytes
  channelsWebhook(process.env.CHANNELS_WEBHOOK_SECRET!),
  (req, res) => {
    const event = req.channelsEvent!;             // verified
    res.json({ received: true });                 // ack first
    void handle(event);                           // then work
  },
);
```

Next.js App Router, Hono, Workers, Deno, Bun:

```ts
import { next as channelsWebhook } from '@melonhelp/channels-webhooks';

const verify = channelsWebhook(process.env.CHANNELS_WEBHOOK_SECRET!);

export async function POST(request: Request) {
  const event = await verify(request);            // throws WebhookVerificationError
  return Response.json({ received: true });
}
```

Anywhere else: `verifyWebhook({ secret, headers, body })` (sync) or `verifyWebhookAsync(…)` on
runtimes with only Web Crypto.

### Node — by hand

```js
const crypto = require('node:crypto');

function verify(secret, headers, rawBody) {
  const id = headers['webhook-id'];
  const timestamp = headers['webhook-timestamp'];
  const header = headers['webhook-signature'];
  if (!id || !timestamp || !header) throw new Error('missing headers');

  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) throw new Error('stale');

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto
    .createHmac('sha256', key)
    .update(`${id}.${timestamp}.`)
    .update(rawBody)                                  // Buffer, never a re-encoded string
    .digest('base64');

  const ok = header
    .split(' ')
    .map((part) => part.split(',').pop())
    .some((sig) => sig && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig)));
  if (!ok) throw new Error('invalid signature');

  return JSON.parse(rawBody.toString('utf8'));
}
```

### Python

```python
import base64, hashlib, hmac, time

def verify(secret: str, headers, raw_body: bytes) -> dict:
    wid, ts, sig_header = headers["webhook-id"], headers["webhook-timestamp"], headers["webhook-signature"]
    if abs(int(time.time()) - int(ts)) > 300:
        raise ValueError("stale delivery")

    key = base64.b64decode(secret.removeprefix("whsec_") + "==")
    signed = f"{wid}.{ts}.".encode() + raw_body
    expected = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()

    candidates = [p.split(",", 1)[-1] for p in sig_header.split()]
    if not any(hmac.compare_digest(expected, c) for c in candidates):
        raise ValueError("invalid signature")

    import json
    return json.loads(raw_body)
```

The official package is `melonhelp-channels`:
`from melonhelp_channels import verify_webhook`.

### Go (pseudo-code — same six rules)

```go
func Verify(secret string, h http.Header, raw []byte) error {
    id, ts, sigHeader := h.Get("webhook-id"), h.Get("webhook-timestamp"), h.Get("webhook-signature")
    sent, err := strconv.ParseInt(ts, 10, 64)
    if err != nil || math.Abs(float64(time.Now().Unix()-sent)) > 300 {
        return errors.New("stale or invalid timestamp")
    }

    key, _ := base64.StdEncoding.DecodeString(strings.TrimPrefix(secret, "whsec_"))
    mac := hmac.New(sha256.New, key)
    mac.Write([]byte(id + "." + ts + "."))
    mac.Write(raw)                                    // raw body, untouched
    expected := base64.StdEncoding.EncodeToString(mac.Sum(nil))

    for _, part := range strings.Fields(sigHeader) {  // "v1,<b64> v1,<b64>"
        if i := strings.IndexByte(part, ','); i >= 0 {
            if hmac.Equal([]byte(expected), []byte(part[i+1:])) {
                return nil
            }
        }
    }
    return errors.New("invalid signature")
}
```

---

## 4. Idempotency and ordering

**Inbound (events → you).** `webhook-id` (`dlv_…`) is the idempotency key. Store it with a
unique index and drop repeats. You *will* see duplicates: we retry on any non-2xx, on a
timeout, and providers themselves redeliver.

```sql
CREATE TABLE channels_delivery (
  id          VARCHAR(64) PRIMARY KEY,   -- webhook-id
  type        VARCHAR(64) NOT NULL,
  received_at DATETIME    NOT NULL
);
```

**Ordering is not guaranteed.** Deliveries are queued in parallel and retried independently.
Order by `data.message.timestamp` (or `event.timestamp`), never by arrival.

**Outbound (you → the API).** `POST /v1/messages` accepts `Idempotency-Key`:

```bash
curl -X POST $CHANNELS_API_URL/v1/messages \
  -H "authorization: Bearer $CHANNELS_API_KEY" \
  -H "idempotency-key: reply-msg_2kd8" \
  -H "content-type: application/json" \
  -d '{"connectionId":"conn_7hq2","to":"1782934…","text":"On it!"}'
```

The first response is cached for 24h and replayed verbatim; reusing the key with a different
body is an error. The TS SDK generates one per call unless you pass your own — a good key is
derived from the inbound message you are answering.

---

## 5. Event catalog

| `type` | Fires when | `data` beyond `connection` + `customer` |
| --- | --- | --- |
| `message.received` | a customer sends you a message | `contact`, `message`, `window` |
| `message.echo` | your customer's team writes from the native app (`origin: business_app`) | same as above |
| `message.reaction` | someone reacts to a message | `contact`, `reaction { messageId, providerMessageId, action, emoji }` |
| `message.read` | the contact read your message | `contact`, `read { providerMessageId, at }` |
| `message.postback` | a quick reply, button, ice breaker or menu entry was tapped | `contact`, `postback { title, payload, providerMessageId }` |
| `message.status` | an outbound message was sent or failed | `delivery { outboundMessageId, providerMessageId?, status, error? }` |
| `comment.received` | Instagram comment, mention or live comment | `comment { id, providerCommentId, mediaId, parentId, from, text, kind, receivedAt }` |
| `conversation.window_expiring` | ~2h before the window closes (configurable per route) | `contact`, `window` |
| `conversation.window_closed` | the window closed | `contact`, `window` |
| `connection.updated` | status changed | `change { status, previous?, reason? }` |
| `connection.token_expiring` | 7 days before a provider token dies | `token { expiresAt, daysLeft }` |
| `connection.token_expired` | it died — the connection needs reconnecting | `token { expiredAt }` |
| `setup.completed` | a customer finished a hosted connect flow | `setupLink { id, status, setupStatus }` |
| `ping` | you ran `channels webhook test` | `{}` |

### `message`

```jsonc
{
  "id": "msg_…",
  "direction": "inbound | echo",
  "origin": "customer | business_app | api | backfill",
  "kind": "text | media | reaction | postback | story_reply | story_mention | referral | unsupported | deleted",
  "providerMessageId": "…",
  "from": { "id": "<peerId>", "name": "Ana" },
  "to":   { "id": "<connection externalId>" },
  "text": "…",
  "media": [{ "id": "med_…", "kind": "image", "mime": "image/jpeg", "filename": null, "size": 84213, "url": "…" }],
  "thread": null,
  "extra": { "replyTo": "…", "quickReply": {}, "story": {}, "referral": {} },
  "timestamp": "2026-09-03T11:59:58.000Z",
  "parts": []
}
```

- **`direction: "echo"`** means the message was not written by the contact. Never auto-reply to
  it — that is how you build a loop.
- **`thread`** carries the channel-specific context: `{ channelId, threadTs }` on Slack,
  `{ subject, inReplyTo, references, cc }` on email. Pass it back in `options.thread` to reply
  in the same thread.
- **`parts`** appears when a burst was debounced into one event (§9).

### `window`

```jsonc
{ "state": "open | human_agent | closed", "open": true,
  "expiresAt": "…", "humanAgentExpiresAt": null, "lastInboundAt": "…" }
```

---

## 6. Replying

```
POST /v1/messages
```

```jsonc
{
  "connectionId": "conn_7hq2",
  "to": "1782934…",                 // data.message.from.id from the event
  "text": "Sure — it ships tomorrow.",
  "options": { "humanAgent": false, "replyTo": "aWdfZG…", "thread": { "channelId": "C01", "threadTs": "1788…" } }
}
```

Exactly one payload field: `text`, `media`, `template`, `action`, `reaction`, `quickReplies`,
`buttons` or `generic`.

| Field | Shape | Channels |
| --- | --- | --- |
| `text` | `string` | all |
| `media` | `{ url, kind, filename?, caption?, mime? }` | all (email = attachment) |
| `template` | `{ name, language, components? }` | WhatsApp — the only way to reopen a closed window |
| `action` | `"mark_seen" \| "typing_on" \| "typing_off"` | Instagram, WhatsApp |
| `reaction` | `{ providerMessageId, emoji? }` (omit `emoji` to remove) | WhatsApp, Instagram |
| `quickReplies` | `[{ title, payload, imageUrl? }]` — max 13 | Instagram |
| `buttons` | `[{ type: 'postback' \| 'web_url', title, payload?, url? }]` | Instagram, WhatsApp |
| `generic` | `[{ title, subtitle?, imageUrl?, defaultActionUrl?, buttons? }]` | Instagram |

`options`:

| Option | Meaning |
| --- | --- |
| `humanAgent` | Instagram: send under the 7-day human-agent tag. **Only** for messages a person actually wrote — using it for bot traffic is an enforcement risk with Meta. |
| `thread` | Reply inside a Slack thread or an email chain. |
| `fromName` | Email: display name of the sender. |
| `replyTo` | Quote the given provider message id. |
| `replyToken` | Instagram: one-shot token from a comment private reply. |

The response is `202 { id: "out_…", status: "QUEUED" }`. The provider outcome arrives later as
`message.status`.

```ts
const sent = await channels.messages.send({ connectionId, to, text: 'On it!' });
```

```bash
channels messages send --connection conn_7hq2 --to 1782934… --text "On it!"
```

---

## 7. The messaging window

Platforms limit *when* a business may write. Channels models it per contact and tells you
before the provider rejects you.

| Channel | Window | Reopen with |
| --- | --- | --- |
| **WhatsApp** | 24h since the customer's last message | An approved **template** (`template`). Meta charges for it. |
| **Instagram** | 24h, plus a **7-day human-agent** window | `options.humanAgent: true` — human-written replies only. Private replies to a comment: 1 message, 7 days, and they do **not** open a conversation. |
| **Slack** | none | — |
| **Email** | none | — |

Three ways to stay ahead of it:

1. `window` on every `message.received`. `open: false` means don't bother.
2. `conversation.window_expiring` ≈2h before closing (tune per route), then
   `conversation.window_closed`.
3. `GET /v1/connections/:id/contacts/:peerId` returns the current window on demand.

If it closes between the event and your send you get `422 window_expired` with the window in
the body — no partial sends, no charge.

```ts
try {
  await channels.messages.send({ connectionId, to, text });
} catch (error) {
  if (error instanceof WindowExpiredError) {
    await channels.messages.send({
      connectionId, to,
      template: { name: 'order_update', language: 'en_US' },   // WhatsApp
    });
  }
}
```

---

## 8. Setup links

A **setup link** is a hosted page your customer opens to connect their own account. You never
see their credentials.

```ts
const link = await channels.setupLinks.create({
  channel: 'instagram',                             // whatsapp | instagram | slack | email
  customer: { ref: 'acme-inc', name: 'Acme Inc' },  // ref = your external_customer_id
  returnUrl: 'https://app.example.com/settings',
  failureUrl: 'https://app.example.com/settings?connect=failed',
  language: 'en',
  theme: { primaryColor: '#16a34a', logoUrl: 'https://…/logo.svg' },
  reconnectConnectionId: 'conn_7hq2',               // optional: re-auth this exact account
  options: { connectionTypes: ['coexistence'] },    // WhatsApp only
});
// → 201 { id: "setup_…", url, status: "active", setupStatus: "pending", expiresAt }
```

Links live **30 days**, are single-use, and there is at most one active link per customer and
channel. `PATCH /v1/setup-links/:id` updates `returnUrl`, `failureUrl`, `theme`, `language` and
`expiresAt`; `POST …/revoke` kills it.

Two independent states:

| Field | Values | Means |
| --- | --- | --- |
| `status` | `active` · `expired` · `revoked` | the **link** |
| `setupStatus` | `pending` · `in_progress` · `completed` · `failed` | the **connection attempt** |

### Return parameters

Success → `returnUrl`:

```
?channels=connected&channel=instagram&connectionId=conn_7hq2&setupLinkId=setup_9fk2
```

Failure → `failureUrl` (falling back to `returnUrl`):

```
?channels=failed&channel=instagram&reason=not_professional_account&setupLinkId=setup_9fk2
```

In React, `useChannelsReturn()` parses this, fires your callback and cleans the URL.

### Failure slugs

| Slug | Meaning |
| --- | --- |
| `user_denied` | The account owner cancelled at the consent screen. |
| `instagram_auth_failed` | Instagram rejected the authorization. |
| `not_professional_account` | The account is personal — it must be Business or Creator. |
| `token_exchange_failed` | The provider refused to exchange the code for a token. |
| `link_expired` | Older than 30 days. |
| `already_used` | Single-use link, already completed. |
| `account_already_connected` | That account belongs to another customer already. |
| `reconnect_mismatch` | `reconnectConnectionId` was set and the user logged in with a different account. |
| `facebook_auth_failed` | The Facebook leg of the WhatsApp signup failed. |
| `phone_verification_failed` | The WhatsApp number could not be verified. |
| `number_not_registered` | The number is not registered with WhatsApp. |
| `setup_abandoned` | The flow was closed before finishing. |

### Detecting the result

| Mechanism | Use it for |
| --- | --- |
| **Webhook** `setup.completed` / `connection.updated` | **Persisting.** The only source of truth. |
| Return redirect | Immediate UX ("you're connected!"). The tab can be closed — never rely on it alone. |
| Polling `GET /connect/:channel/:token/status` (public) or `setupLinks.get(id)` (API key) | A spinner while the customer is in another tab. |

### Reconnecting

Instagram long-lived tokens last **60 days**. Watch `connection.token_expiring` (7 days out)
and issue a link with `reconnectConnectionId` — it forces re-auth of that exact account and
fails with `reconnect_mismatch` if the user picks another one.

---

## 9. Routes: debounce, filters, per-connection URLs

A **route** binds one connection to your project's delivery settings.

```bash
channels webhook routes set --connection conn_7hq2 \
  --debounce 5 \
  --events "message.*,conversation.window_expiring" \
  --webhook-url https://app.example.com/webhooks/acme
```

```ts
await channels.routes.create({
  connectionId: 'conn_7hq2',
  debounceSeconds: 5,
  events: ['message.received', 'message.postback'],
  webhookUrl: null,                 // null = the project default
});
```

- **`debounceSeconds`** coalesces a burst ("hi" / "sorry" / "one more thing") into a single
  `message.received` whose `message.parts[]` holds each original. `0` disables it.
- **`events`** filters what is delivered for that connection. Empty or absent = everything.
  Globs are accepted by the CLI. Meta does not offer per-account webhook filtering; this layer
  does.
- **`webhookUrl`** overrides the project URL, e.g. to route one big customer to their own
  endpoint.

`DELETE /v1/routes/:connectionId` returns the connection to the project defaults.

---

## 10. Media

Inbound attachments arrive as references, already fetched and stored by the gateway — provider
URLs expire (Instagram's in 7 days, story media in 24h), so we download on receipt.

```jsonc
"media": [{ "id": "med_1kd0", "kind": "image", "mime": "image/jpeg", "filename": null, "size": 84213,
            "url": "https://channels.example.com/v1/media/med_1kd0" }]
```

That URL is **not public** — it needs your API key:

```bash
curl -L $CHANNELS_API_URL/v1/media/med_1kd0 \
  -H "authorization: Bearer $CHANNELS_API_KEY" -o photo.jpg
```

```ts
const { bytes, contentType, filename } = await channels.media.download('med_1kd0');
```

Outbound, you give a URL the provider can fetch:

```jsonc
{ "connectionId": "conn_7hq2", "to": "1782934…",
  "media": { "url": "https://cdn.example.com/invoice.pdf", "kind": "document",
             "filename": "invoice.pdf", "caption": "Your invoice" } }
```

Size and type limits are the provider's (WhatsApp caps documents at 100 MB and images at 5 MB;
Instagram is stricter still). Anything we cannot forward comes back as `422 invalid_media`.

---

## 11. Delivery, retries, replay

| | |
| --- | --- |
| Success | any `2xx` |
| Do not retry | `410 Gone` |
| Retry | everything else, and timeouts (~30s) |
| Schedule | immediate, then `min(2^n × 5s, 6h)` up to 14 attempts ≈ 3 days |
| Auto-pause | 10 consecutive failures, or >85% failures in 15 min over ≥40 deliveries |

When an endpoint is paused you get a `webhook.paused` notification (console + email) and
deliveries queue as `PENDING` instead of being dropped. Resume with:

```bash
channels webhook resume          # POST /v1/webhook/resume
```

Audit what happened:

```bash
channels events list --since 2026-09-03T00:00:00Z --type message.received --connection conn_7hq2
```

```ts
const page = await channels.events.list({ since: '2026-09-03', type: 'message.received' });
for (const delivery of page.data) console.log(delivery.id, delivery.status, delivery.attempts);
```

Re-deliver a window of history after an outage:

```ts
await channels.events.replay({ since: '2026-09-03T00:00:00Z', connectionId: 'conn_7hq2' });
// → { count: 218 }
```

Replayed events keep their original `webhook-id`, so a correct consumer deduplicates them for
free.

---

## 12. Testing

**Signed ping.** `channels webhook test` (or `POST /v1/webhook/test`) sends a real signed
`ping` to your configured URL and reports the status code it got back. First thing to run when
"nothing arrives".

**Local development without a tunnel.**

```bash
channels listen --forward-to http://localhost:3000/webhooks/channels --events "message.*"
```

`listen` polls `/v1/events` and re-signs each one with your secret before posting it locally —
same headers, same bytes as production. `--replay` starts 24h in the past; `--print-only`
just watches; `--since` picks an exact point.

**Synthetic events.**

```bash
channels trigger message.received
channels trigger conversation.window_closed --connection conn_7hq2
channels trigger message.received --data '{"message":{"text":"custom"}}'
```

**Whole flows, no real accounts.** Set `FAKE_PROVIDERS=1` on a self-hosted gateway: providers
return fake ids without calling out, so setup links, sends and retries all work end to end.

**Unit tests.** `signWebhook({ secret, id, timestamp, body })` from
`@melonhelp/channels-webhooks` produces a valid signature so you can assert your handler
without network.

---

## 13. Errors

```jsonc
{ "error": "window_expired", "detail": "the 24h service window closed at 2026-09-03T11:59:58Z" }
```

| HTTP | Slug | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Malformed body or parameters. |
| 401 | `unauthorized` | Missing, wrong or revoked API key. |
| 404 | `not_found` | Unknown id, or it belongs to another project. |
| 409 | `idempotency_conflict` | Same `Idempotency-Key`, different body. |
| 422 | `window_expired` | Outside the messaging window — the body includes `window`. |
| 422 | `invalid_media` | The provider will not accept that attachment. |
| 429 | `rate_limited` | Slow down; `Retry-After` says how long. |
| 502/503 | `provider_error` | The upstream platform failed. Safe to retry. |

Webhook verification failures on **your** side should answer `401` (bad signature) or `400`
(malformed); both make us retry, which is what you want for a transient misconfiguration.

---

## Where to go next

- [QUICKSTART.md](./QUICKSTART.md) — get to the first message.
- [INSTAGRAM_API.md](./INSTAGRAM_API.md) — Instagram specifics: comments, private replies,
  ice breakers, token lifecycle, rate limits.
- [CONTRACT.md](./CONTRACT.md) — the normative v1 contract.
- Examples: [Next.js](../examples/next-app) · [Express](../examples/express-webhook) ·
  [FastAPI](../examples/python-fastapi).
