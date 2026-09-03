# FastAPI webhook example

A Python receiver that verifies the signature, deduplicates deliveries and replies with
`POST /v1/messages` over `httpx`.

```bash
python -m venv .venv && . .venv/bin/activate     # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
set -a && . ./.env && set +a                      # or use direnv / python-dotenv
uvicorn main:app --reload --port 8000
```

Send it events without a tunnel:

```bash
npx @melonhelp/channels-cli listen --forward-to http://localhost:8000/webhooks/channels
npx @melonhelp/channels-cli trigger message.received
```

## Verification

The example calls `verify_webhook(secret=…, headers=…, body=…)` from the official
`melonhelp-channels` package when it is installed, and otherwise falls back to a ~30-line
stdlib implementation of the same check, so it runs today:

```
signed  = f"{webhook-id}.{webhook-timestamp}.".encode() + raw_body
expected = base64(hmac_sha256(base64_decode(secret[len("whsec_"):]), signed))
```

Rules that matter:

- **Raw bytes only.** `await request.body()` before anything parses it. A re-serialized JSON
  body will not match the HMAC.
- **Reject stale deliveries.** `|now - webhook-timestamp| > 300s` is a replay.
- **Accept any of the signatures** in `webhook-signature` — during a secret rotation the header
  carries several, space-separated, each prefixed `v1,`.
- **Constant-time compare** (`hmac.compare_digest`), never `==`.

## Reply semantics

`POST /v1/messages` answers **202** with the queued message; the real outcome arrives later as
a `message.status` event. One status code deserves its own branch:

| Status | Slug | Meaning |
| --- | --- | --- |
| 422 | `window_expired` | The 24h service window closed. WhatsApp: send an approved template. Instagram: the 7-day human-agent tag, for human-written replies only. |

`Idempotency-Key` makes a retry safe: the gateway caches the first response for 24h instead of
sending the message twice.

## Production notes

- Persist the envelope (keyed on `webhook-id`) **before** acting on it, and process
  asynchronously — the gateway waits ~30s and a slow 200 delays the whole queue.
- Non-2xx is retried for ~3 days with exponential backoff; 10 consecutive failures pause the
  endpoint (`webhook.paused`), resumed with `POST /v1/webhook/resume`.
- Media URLs in `message.media[].url` need your API key: `GET /v1/media/:id`.

Full contract: [docs/INTEGRATION.md](../../docs/INTEGRATION.md).
