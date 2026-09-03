"""
Melonhelp Channels — FastAPI webhook receiver with auto-reply.

    POST /webhooks/channels   verify signature -> auto-reply -> 200
    GET  /health              liveness

Run:
    pip install -r requirements.txt
    cp .env.example .env && set -a && . ./.env && set +a
    uvicorn main:app --reload --port 8000
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
import time
from typing import Any

import httpx
from fastapi import FastAPI, Request, Response

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
log = logging.getLogger("channels")

API_URL = os.environ.get("CHANNELS_API_URL", "http://localhost:4200").rstrip("/")
API_KEY = os.environ["CHANNELS_API_KEY"]
WEBHOOK_SECRET = os.environ["CHANNELS_WEBHOOK_SECRET"]
TOLERANCE_SECONDS = 300

# ---------------------------------------------------------------------------
# Signature verification
#
# The official helper lives in the `melonhelp-channels` package:
#
#     from melonhelp_channels import verify_webhook
#
# Until you install it, the local implementation below does exactly the same
# thing in ~30 lines of stdlib — Standard Webhooks, HMAC-SHA256 over
# `{webhook-id}.{webhook-timestamp}.{raw body}`.
# ---------------------------------------------------------------------------

try:  # pragma: no cover - depends on what is installed
    from melonhelp_channels import verify_webhook as _sdk_verify_webhook
except ImportError:  # pragma: no cover
    _sdk_verify_webhook = None


class WebhookVerificationError(Exception):
    """Raised when a delivery cannot be trusted."""

    def __init__(self, code: str, message: str, status: int = 401) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


def _secret_bytes(secret: str) -> bytes:
    """`whsec_<base64>` -> the decoded key bytes; anything else -> raw utf-8."""
    if secret.startswith("whsec_"):
        raw = secret[len("whsec_") :]
        try:
            return base64.b64decode(raw + "=" * (-len(raw) % 4), validate=True)
        except Exception:  # noqa: BLE001 - fall through to the literal string
            pass
    return secret.encode("utf-8")


def _local_verify_webhook(*, secret: str, headers: Any, body: bytes) -> dict[str, Any]:
    import json

    def header(name: str) -> str | None:
        value = headers.get(name)
        return value if value else None

    webhook_id = header("webhook-id")
    timestamp = header("webhook-timestamp")
    signature_header = header("webhook-signature")
    if not webhook_id or not timestamp or not signature_header:
        raise WebhookVerificationError("missing_headers", "missing webhook-* headers", 400)

    try:
        sent_at = int(timestamp)
    except ValueError as exc:
        raise WebhookVerificationError("invalid_timestamp", f"bad timestamp: {timestamp}", 400) from exc

    if abs(int(time.time()) - sent_at) > TOLERANCE_SECONDS:
        raise WebhookVerificationError(
            "timestamp_out_of_range", f"timestamp outside the {TOLERANCE_SECONDS}s tolerance"
        )

    signed = f"{webhook_id}.{sent_at}.".encode("utf-8") + body
    expected = base64.b64encode(hmac.new(_secret_bytes(secret), signed, hashlib.sha256).digest()).decode()

    # The header may carry several space-separated signatures during a rotation:
    # `v1,<base64> v1,<base64>`. Any match is enough.
    candidates = [part.split(",", 1)[-1] for part in signature_header.split() if part]
    if not any(hmac.compare_digest(expected, candidate) for candidate in candidates):
        raise WebhookVerificationError("invalid_signature", "signature does not match")

    try:
        event = json.loads(body)
    except ValueError as exc:
        raise WebhookVerificationError("invalid_body", "body is not valid JSON", 400) from exc
    if not isinstance(event, dict) or "id" not in event or "type" not in event:
        raise WebhookVerificationError("invalid_body", "body is not a Channels envelope", 400)
    return event


def verify(headers: Any, body: bytes) -> dict[str, Any]:
    if _sdk_verify_webhook is not None:
        return _sdk_verify_webhook(secret=WEBHOOK_SECRET, headers=headers, body=body)
    return _local_verify_webhook(secret=WEBHOOK_SECRET, headers=headers, body=body)


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------

app = FastAPI(title="Channels webhook example")

# Deliveries already handled, keyed by `webhook-id` (dlv_…). Channels retries
# for ~3 days, so the same id can arrive twice. Use your database in production.
processed: set[str] = set()

client = httpx.AsyncClient(
    base_url=API_URL,
    headers={"authorization": f"Bearer {API_KEY}"},
    timeout=30.0,
)


@app.get("/health")
async def health() -> dict[str, bool]:
    return {"ok": True}


@app.post("/webhooks/channels")
async def receive(request: Request) -> Response:
    # The signature covers the exact bytes. Never re-serialize before verifying.
    body = await request.body()

    try:
        event = verify(request.headers, body)
    except WebhookVerificationError as error:
        log.warning("rejected delivery: %s", error)
        return _json({"error": error.code}, error.status)

    if event["id"] in processed:
        return _json({"received": True, "duplicate": True}, 200)
    processed.add(event["id"])

    try:
        await handle(event)
    except Exception:  # noqa: BLE001 - a 5xx makes Channels retry with backoff
        log.exception("handler failed for %s", event["type"])
        return _json({"error": "handler_failed"}, 500)

    return _json({"received": True}, 200)


async def handle(event: dict[str, Any]) -> None:
    kind = event["type"]
    data = event["data"]

    if kind == "message.received":
        connection = data["connection"]
        message = data["message"]
        window = data["window"]
        log.info("[%s] %s: %s", connection["channel"], message["from"].get("name"), message["text"])

        # Outside the 24h service window a plain reply is rejected with 422.
        if not window["open"]:
            log.warning("window is %s — not replying", window["state"])
            return

        await send_message(
            connection_id=connection["id"],
            to=message["from"]["id"],
            text=f'Thanks! We got: "{message["text"]}"',
        )
        return

    if kind == "conversation.window_expiring":
        log.warning("window for %s closes at %s", data["contact"]["peerId"], data["window"]["expiresAt"])
        return

    if kind == "message.status" and data["delivery"]["status"] == "failed":
        log.error("send failed: %s", data["delivery"].get("error"))
        return

    if kind == "connection.token_expiring":
        log.warning(
            "connection %s expires in %s days — issue a reconnect setup link",
            data["connection"]["id"],
            data["token"]["daysLeft"],
        )
        return

    log.info("%s", kind)


async def send_message(*, connection_id: str, to: str, text: str) -> None:
    """POST /v1/messages — 202 on success, 422 window_expired."""
    response = await client.post(
        "/v1/messages",
        json={"connectionId": connection_id, "to": to, "text": text},
        # Safe to retry: the gateway caches the first answer for 24h.
        headers={"idempotency-key": f"reply-{connection_id}-{to}-{int(time.time())}"},
    )

    if response.status_code == 422:
        log.warning("window_expired — a WhatsApp template is needed to reopen this conversation")
        return
    response.raise_for_status()
    log.info("queued %s", response.json().get("id"))


def _json(payload: dict[str, Any], status: int) -> Response:
    import json

    return Response(content=json.dumps(payload), media_type="application/json", status_code=status)


@app.on_event("shutdown")
async def shutdown() -> None:
    await client.aclose()
