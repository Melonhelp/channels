"""Webhook signature verification — Standard Webhooks plus the legacy header.

Only the standard library is used here, so ``verify_webhook`` works even if you
never install ``httpx``.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import time
from typing import Any, Dict, Mapping, Optional, Sequence, Union

from ._errors import WebhookVerificationError

__all__ = ["verify_webhook", "sign_webhook", "webhook_secret_bytes", "DEFAULT_TOLERANCE_SECONDS"]

DEFAULT_TOLERANCE_SECONDS = 300

HEADER_ID = "webhook-id"
HEADER_TIMESTAMP = "webhook-timestamp"
HEADER_SIGNATURE = "webhook-signature"
HEADER_VERSION = "webhook-version"
HEADER_EVENT = "x-channels-event"
HEADER_LEGACY_ID = "x-channels-delivery"
HEADER_LEGACY_SIGNATURE = "x-channels-signature"

HeadersLike = Union[Mapping[str, Any], Sequence[Any]]
BodyLike = Union[str, bytes, bytearray]


def _get_header(headers: HeadersLike, name: str) -> Optional[str]:
    """Case-insensitive lookup across dicts, multidicts and ``(key, value)`` pairs."""
    wanted = name.lower()

    getter = getattr(headers, "get", None)
    if getter is not None and isinstance(headers, Mapping):
        for key in headers.keys():
            if str(key).lower() == wanted:
                value = headers[key]
                if value is None:
                    return None
                if isinstance(value, (list, tuple)):
                    return str(value[0]) if value else None
                return value if isinstance(value, str) else str(value)
        return None

    # httpx.Headers / Django HttpHeaders and friends: already case-insensitive.
    if getter is not None:
        value = getter(name)
        if value is None:
            value = getter(wanted)
        return value if value is None or isinstance(value, str) else str(value)

    try:
        for key, value in headers:  # type: ignore[misc]
            if str(key).lower() == wanted:
                return value if isinstance(value, str) else str(value)
    except TypeError:
        return None
    return None


def _as_bytes(body: BodyLike) -> bytes:
    if isinstance(body, str):
        return body.encode("utf-8")
    if isinstance(body, (bytes, bytearray)):
        return bytes(body)
    raise WebhookVerificationError("invalid_body", "body must be str or bytes")


def webhook_secret_bytes(secret: str) -> bytes:
    """``whsec_<base64>`` -> the decoded key bytes; anything else -> UTF-8 bytes."""
    if secret.startswith("whsec_"):
        raw = secret[len("whsec_") :]
        padded = raw + "=" * (-len(raw) % 4)
        try:
            # `altchars` accepts base64url, which is what the gateway generates.
            return base64.b64decode(padded.replace("-", "+").replace("_", "/"))
        except (binascii.Error, ValueError):
            pass
    return secret.encode("utf-8")


def _parse_timestamp(raw: Optional[str], tolerance: int, now: Optional[float]) -> int:
    try:
        timestamp = int(str(raw).strip())
    except (TypeError, ValueError):
        raise WebhookVerificationError("invalid_timestamp", f"invalid webhook timestamp: {raw!r}") from None
    if tolerance > 0:
        current = time.time() if now is None else now
        if abs(current - timestamp) > tolerance:
            raise WebhookVerificationError(
                "timestamp_out_of_range",
                f"webhook timestamp {timestamp} is outside the {tolerance}s tolerance",
            )
    return timestamp


def _v1_signatures(header: str) -> list:
    out = []
    for part in header.split():
        if "," not in part:
            out.append(part)
            continue
        version, _, value = part.partition(",")
        if version == "v1":
            out.append(value)
    return out


def _parse_legacy(header: str) -> Dict[str, str]:
    parsed: Dict[str, str] = {}
    for part in header.split(","):
        key, sep, value = part.partition("=")
        if sep:
            parsed[key.strip()] = value.strip()
    return parsed


def _parse_event(body: bytes) -> Dict[str, Any]:
    try:
        event = json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise WebhookVerificationError("invalid_body", "webhook body is not valid JSON") from None
    if not isinstance(event, dict) or not isinstance(event.get("id"), str) or not isinstance(event.get("type"), str):
        raise WebhookVerificationError("invalid_body", "webhook body is not a Channels event envelope")
    return event


def verify_webhook(
    secret: str,
    headers: HeadersLike,
    body: BodyLike,
    *,
    tolerance_seconds: int = DEFAULT_TOLERANCE_SECONDS,
    now: Optional[float] = None,
) -> Dict[str, Any]:
    """Verifies a webhook and returns the parsed event.

    Accepts both the Standard Webhooks headers (``webhook-id`` /
    ``webhook-timestamp`` / ``webhook-signature``) and the legacy
    ``X-Channels-Signature: t=...,v1=<hex>`` header that Channels still sends
    throughout v1.

    ``body`` must be the **raw** request body. Re-serialising the parsed JSON
    produces different bytes and the HMAC will not match::

        event = verify_webhook(secret, request.headers, request.body)
        if event["type"] == "message.received":
            print(event["data"]["message"]["text"])

    :raises WebhookVerificationError: with ``code`` in ``missing_headers``,
        ``invalid_timestamp``, ``timestamp_out_of_range``, ``invalid_signature``
        or ``invalid_body``.
    """
    raw = _as_bytes(body)

    std_signature = _get_header(headers, HEADER_SIGNATURE)
    legacy_signature = _get_header(headers, HEADER_LEGACY_SIGNATURE)
    if not std_signature and not legacy_signature:
        raise WebhookVerificationError(
            "missing_headers",
            f'missing signature headers (expected "{HEADER_SIGNATURE}" or "{HEADER_LEGACY_SIGNATURE}")',
        )

    attempts = []  # (payload, key, candidates, encoding)

    if std_signature:
        delivery_id = _get_header(headers, HEADER_ID)
        if not delivery_id:
            raise WebhookVerificationError("missing_headers", f'missing "{HEADER_ID}" header')
        timestamp = _parse_timestamp(_get_header(headers, HEADER_TIMESTAMP), tolerance_seconds, now)
        attempts.append(
            (
                f"{delivery_id}.{timestamp}.".encode("utf-8") + raw,
                webhook_secret_bytes(secret),
                _v1_signatures(std_signature),
                "base64",
            )
        )

    if legacy_signature:
        parsed = _parse_legacy(legacy_signature)
        if "v1" in parsed:
            timestamp = _parse_timestamp(parsed.get("t"), tolerance_seconds, now)
            attempts.append(
                (
                    f"{timestamp}.".encode("utf-8") + raw,
                    # Legacy signs with the secret string verbatim, prefix included.
                    secret.encode("utf-8"),
                    [parsed["v1"]],
                    "hex",
                )
            )
        elif not attempts:
            raise WebhookVerificationError(
                "missing_headers", f'malformed "{HEADER_LEGACY_SIGNATURE}" header (expected "t=...,v1=...")'
            )

    for payload, key, candidates, encoding in attempts:
        digest = hmac.new(key, payload, hashlib.sha256).digest()
        expected = digest.hex() if encoding == "hex" else base64.b64encode(digest).decode("ascii")
        for candidate in candidates:
            value = candidate.lower() if encoding == "hex" else candidate
            if hmac.compare_digest(value, expected):
                return _parse_event(raw)

    raise WebhookVerificationError("invalid_signature", "no webhook signature matched the secret")


def sign_webhook(
    secret: str,
    delivery_id: str,
    body: BodyLike,
    timestamp: Optional[int] = None,
) -> Dict[str, str]:
    """Signs a body the way the gateway does — both schemes. For tests and fixtures."""
    raw = _as_bytes(body)
    ts = int(time.time()) if timestamp is None else int(timestamp)

    std = hmac.new(
        webhook_secret_bytes(secret), f"{delivery_id}.{ts}.".encode("utf-8") + raw, hashlib.sha256
    ).digest()
    legacy = hmac.new(secret.encode("utf-8"), f"{ts}.".encode("utf-8") + raw, hashlib.sha256).hexdigest()

    headers = {
        "content-type": "application/json",
        HEADER_ID: delivery_id,
        HEADER_TIMESTAMP: str(ts),
        HEADER_SIGNATURE: "v1," + base64.b64encode(std).decode("ascii"),
        HEADER_VERSION: "v1",
        HEADER_LEGACY_ID: delivery_id,
        HEADER_LEGACY_SIGNATURE: f"t={ts},v1={legacy}",
    }

    try:
        event_type = json.loads(raw.decode("utf-8")).get("type")
        if isinstance(event_type, str):
            headers[HEADER_EVENT] = event_type
    except (ValueError, UnicodeDecodeError, AttributeError):
        pass

    return headers
