"""Error hierarchy for the Channels API and for webhook verification."""

from __future__ import annotations

from typing import Any, Mapping, Optional

__all__ = [
    "ChannelsError",
    "AuthenticationError",
    "NotFoundError",
    "InvalidRequestError",
    "IdempotencyError",
    "RateLimitError",
    "WindowExpiredError",
    "ServerError",
    "ConnectionFailedError",
    "WebhookVerificationError",
    "error_from_response",
]


class ChannelsError(Exception):
    """Base class for every failed API call.

    ``code`` is the stable slug the gateway returned (``window_expired``,
    ``connection_not_found``, ...); branch on it rather than on the message.
    """

    def __init__(
        self,
        message: str,
        *,
        status: int = 0,
        code: str = "error",
        detail: Any = None,
        request_id: Optional[str] = None,
        body: Any = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.detail = detail
        self.request_id = request_id
        self.body = body


class AuthenticationError(ChannelsError):
    """401/403 — missing, malformed or revoked API key."""


class NotFoundError(ChannelsError):
    """404 — unknown, or not routed to your project."""


class InvalidRequestError(ChannelsError):
    """400/422 that is not ``window_expired``."""


class IdempotencyError(ChannelsError):
    """409 — the same ``Idempotency-Key`` was replayed with a different body."""


class RateLimitError(ChannelsError):
    """429 — slow down. ``retry_after`` is in seconds when the gateway sent it."""

    def __init__(self, message: str, *, retry_after: Optional[float] = None, **kwargs: Any) -> None:
        super().__init__(message, **kwargs)
        self.retry_after = retry_after


class WindowExpiredError(ChannelsError):
    """422 ``window_expired`` — the 24 h service window is closed.

    WhatsApp reopens it with an approved template; Instagram cannot, you have to
    wait for the customer to write again. ``window`` holds the current state.
    """

    def __init__(self, message: str, *, window: Optional[dict] = None, **kwargs: Any) -> None:
        super().__init__(message, **kwargs)
        self.window = window


class ServerError(ChannelsError):
    """5xx from the gateway."""


class ConnectionFailedError(ChannelsError):
    """No HTTP response at all: DNS, TLS, socket or timeout."""


class WebhookVerificationError(Exception):
    """Raised by :func:`melonhelp_channels.verify_webhook`.

    ``code`` is one of ``missing_headers``, ``invalid_timestamp``,
    ``timestamp_out_of_range``, ``invalid_signature`` or ``invalid_body``.
    """

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.status = 400 if code == "invalid_body" else 401


_FALLBACK_CODES = {
    400: "bad_request",
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    422: "unprocessable",
    429: "rate_limited",
}


def _window_of(body: Mapping[str, Any]) -> Optional[dict]:
    # The gateway has carried `window` both at the top level and inside `detail`.
    window = body.get("window")
    if isinstance(window, dict):
        return window
    detail = body.get("detail")
    if isinstance(detail, dict) and isinstance(detail.get("window"), dict):
        return detail["window"]
    return None


def error_from_response(status: int, body: Any, headers: Mapping[str, str]) -> ChannelsError:
    """Maps an HTTP response onto the right exception class."""
    parsed: Mapping[str, Any] = body if isinstance(body, dict) else {}
    code = parsed.get("error")
    if not isinstance(code, str):
        code = _FALLBACK_CODES.get(status, "internal_error" if status >= 500 else "error")

    detail = parsed.get("detail")
    request_id = headers.get("x-request-id")
    message = f"Channels API error {status} {code}"
    if isinstance(detail, str):
        message = f"{message}: {detail}"

    kwargs: dict = {
        "status": status,
        "code": code,
        "detail": detail,
        "request_id": request_id,
        "body": body,
    }

    if status in (401, 403):
        return AuthenticationError(message, **kwargs)
    if status == 404:
        return NotFoundError(message, **kwargs)
    if status == 409:
        return IdempotencyError(message, **kwargs)
    if status == 429:
        raw = headers.get("retry-after")
        retry_after: Optional[float]
        try:
            retry_after = float(raw) if raw is not None else None
        except ValueError:
            retry_after = None
        return RateLimitError(message, retry_after=retry_after, **kwargs)
    if status == 422 and code == "window_expired":
        return WindowExpiredError(message, window=_window_of(parsed), **kwargs)
    if status >= 500:
        return ServerError(message, **kwargs)
    return InvalidRequestError(message, **kwargs)
