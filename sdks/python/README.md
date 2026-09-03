# melonhelp-channels

Python client for [Melonhelp Channels](https://github.com/melonhelp/channels) —
WhatsApp, Instagram, Slack and Email behind one `/v1` API.

```bash
pip install melonhelp-channels
```

Python ≥ 3.9. Built on [httpx](https://www.python-httpx.org/); webhook
verification uses the standard library only.

## Quickstart

### 1. Create a setup link

```python
from melonhelp_channels import Channels

channels = Channels()  # reads CHANNELS_API_KEY

link = channels.setup_links.create(
    channel="instagram",
    customer={"ref": "workspace_42", "name": "Acme SRL"},  # your own tenant id
    return_url="https://app.acme.com/settings/channels",
    theme={"primaryColor": "#0B5FFF"},
    language="es",
)
```

### 2. Redirect the customer to `link["url"]`

They connect their account on a hosted page and come back at

```
https://app.acme.com/settings/channels?channels=connected&channel=instagram&connectionId=conn_…
```

or `?channels=failed&reason=<slug>`. The `setup.completed` webhook is the
reliable signal — the tab can be closed before the redirect fires.

### 3. Receive messages

The HMAC covers the **raw** body. Give the verifier the exact bytes; a
re-serialised JSON body will not match.

```python
# Flask
from flask import Flask, request
from melonhelp_channels import WebhookVerificationError, verify_webhook

app = Flask(__name__)

@app.post("/webhooks/channels")
def channels_webhook():
    try:
        event = verify_webhook(SECRET, request.headers, request.get_data())
    except WebhookVerificationError as err:
        return {"error": err.code}, err.status

    if event["type"] == "message.received":
        enqueue(event["data"])          # answer fast; a timeout means a retry
    return {"received": True}, 200
```

```python
# Django
def channels_webhook(request):
    try:
        event = verify_webhook(SECRET, request.headers, request.body)
    except WebhookVerificationError as err:
        return JsonResponse({"error": err.code}, status=err.status)
    ...
```

```python
# FastAPI
@app.post("/webhooks/channels")
async def channels_webhook(request: Request):
    try:
        event = verify_webhook(SECRET, request.headers, await request.body())
    except WebhookVerificationError as err:
        raise HTTPException(status_code=err.status, detail=err.code)
    ...
```

Dedupe on `event["id"]` (`dlv_…`): retries and replays deliver the same event
more than once.

### 4. Reply

```python
data = event["data"]
channels.messages.send(
    connection_id=data["connection"]["id"],
    to=data["message"]["from"]["id"],
    text="¡Gracias por escribir! Ya te ayudo.",
)
```

## Errors

```python
from melonhelp_channels import RateLimitError, WindowExpiredError

try:
    channels.messages.send(connection_id=conn, to=peer, text="hola")
except WindowExpiredError as err:
    # The 24 h service window closed.
    # WhatsApp: reopen it with an approved template.
    channels.messages.send(
        connection_id=conn, to=peer,
        template={"name": "order_update", "language": "es_AR"},
    )
    # Instagram: no template exists — wait for the customer.
    print("closed since", err.window["expiresAt"])
except RateLimitError as err:
    retry_in(err.retry_after or 5)
```

| Exception | Status |
|---|---|
| `AuthenticationError` | 401 / 403 |
| `NotFoundError` | 404 |
| `IdempotencyError` | 409 |
| `WindowExpiredError` | 422 `window_expired` (has `.window`) |
| `InvalidRequestError` | 400 / other 422 |
| `RateLimitError` | 429 (has `.retry_after`) |
| `ServerError` | 5xx |
| `ConnectionFailedError` | no response at all |

All inherit `ChannelsError` and carry `status`, `code`, `detail`, `request_id`
and `body`.

## Retries and idempotency

`429`, `5xx` and network failures are retried with exponential backoff,
honouring `Retry-After`. `max_retries` defaults to `2`.

`POST` is only retried when it carries an `Idempotency-Key`, so a socket
hang-up can never duplicate a message. `messages.send()` therefore generates one
automatically when retries are enabled. Pass your own to make the guarantee
survive a process restart:

```python
channels.messages.send(
    connection_id=conn, to=peer, text="hola",
    idempotency_key=f"reply:{ticket_id}:{reply_id}",
)
```

## Pagination

`list()` returns one page; `iterate()` walks them all, following `nextCursor`:

```python
page = channels.connections.list(customer="workspace_42")
print(page["connections"], page["nextCursor"])

for connection in channels.connections.iterate(channel="whatsapp"):
    print(connection["id"], connection["displayName"])
```

## Configuration

```python
channels = Channels(
    api_key=os.environ["CHANNELS_API_KEY"],        # or the env var
    base_url="http://localhost:4200",              # or CHANNELS_BASE_URL
    webhook_secret=os.environ["CHANNELS_WEBHOOK_SECRET"],
    timeout=60.0,
    max_retries=2,
)

with Channels() as channels:      # closes the httpx client on exit
    channels.me()
```

## Resources

| | |
|---|---|
| `me()` | project, webhook URL, usage |
| `webhook` | `test()`, `resume()` |
| `customers` | `list()`, `iterate()`, `get(ref)`, `update(ref, **fields)` |
| `setup_links` | `create()`, `get(id)`, `update(id, **fields)`, `revoke(id)` |
| `connections` | `list()`, `iterate()`, `get()`, `update()`, `disconnect()`, `remove()`, `resubscribe()`, `health()` |
| `contacts` | `list(connection_id)`, `iterate()`, `get(connection_id, peer_id)` |
| `messages` | `send()`, `get(id)`, `list(connection_id)`, `iterate()` |
| `media` | `download(id)` → `{"bytes", "content_type", "filename", "size"}` |
| `events` | `list()`, `iterate()`, `replay(since=...)` |
| `routes` | `create()`, `delete(connection_id)` |
| `instagram.accounts` | `list`, `get`, `refresh_token`, `resubscribe`, `health`, `remove`, `profile`, `contact`, `send`, plus `comments.{list,reply,hide,unhide,private_reply}` |

Keyword arguments are snake_case and converted for you
(`quick_replies` → `quickReplies`). Responses are plain dicts with the API's
camelCase keys, exactly as documented in
[`spec/openapi.yaml`](../../spec/openapi.yaml).

### Sending

Exactly one payload per call: `text`, `media`, `template`, `action`,
`reaction`, `quick_replies`, `buttons` or `generic`.

```python
channels.messages.send(connection_id=conn, to=peer, text="hola")

channels.messages.send(
    connection_id=conn, to=peer,
    media={"url": "https://cdn.acme.com/factura.pdf", "kind": "document", "filename": "factura.pdf"},
)

channels.messages.send(
    connection_id=conn, to=peer,
    text="¿En qué te ayudo?",
    quick_replies=[{"title": "Envíos", "payload": "SHIPPING"}],
)
```

Check the window first if you would rather not catch:

```python
contact = channels.contacts.get(conn, peer)
if contact["window"]["state"] == "closed":
    ...  # template, or wait
```

### Media

Attachments in events are references, and the URL needs your API key:

```python
for item in event["data"]["message"]["media"]:
    media = channels.media.download(item["id"])
    open(media["filename"], "wb").write(media["bytes"])
```

## Testing your own webhook handler

`sign_webhook` produces exactly what the gateway sends:

```python
from melonhelp_channels import sign_webhook

body = json.dumps({"id": "dlv_test", "type": "ping", "timestamp": "...", "version": "v1", "data": {}})
headers = sign_webhook(SECRET, "dlv_test", body)
client.post("/webhooks/channels", data=body, headers=headers)
```

## Development

```bash
cd sdks/python
python -m pytest
```

## Licence

Apache-2.0
