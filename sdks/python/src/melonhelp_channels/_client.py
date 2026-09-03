"""Synchronous Channels client, built on httpx."""

from __future__ import annotations

import os
import random
import time
import uuid
from typing import Any, Dict, Iterator, List, Mapping, Optional, Union

import httpx

from ._errors import ConnectionFailedError, error_from_response
from ._webhooks import verify_webhook

__all__ = ["Channels", "DEFAULT_BASE_URL"]

DEFAULT_BASE_URL = "http://localhost:4200"
DEFAULT_TIMEOUT = 60.0
DEFAULT_MAX_RETRIES = 2

_INITIAL_RETRY_DELAY = 0.5
_MAX_RETRY_DELAY = 8.0

DateLike = Union[str, None]


def _iso(value: Any) -> Optional[str]:
    """Accepts a string or anything with ``isoformat()`` (``datetime``, ``date``)."""
    if value is None:
        return None
    isoformat = getattr(value, "isoformat", None)
    return isoformat() if callable(isoformat) else str(value)


def _clean(params: Mapping[str, Any]) -> Dict[str, Any]:
    return {key: value for key, value in params.items() if value is not None}


class _Resource:
    def __init__(self, client: "Channels") -> None:
        self._client = client


# ── resources ────────────────────────────────────────────────────────────────


class Customers(_Resource):
    def list(self, *, limit: Optional[int] = None, cursor: Optional[str] = None) -> Dict[str, Any]:
        """One page of customers. See :meth:`iterate` to walk them all."""
        return self._client.request("GET", "/v1/customers", params={"limit": limit, "cursor": cursor})

    def iterate(self, *, limit: Optional[int] = None) -> Iterator[Dict[str, Any]]:
        return self._client.paginate("GET", "/v1/customers", "customers", params={"limit": limit})

    def get(self, ref: str) -> Dict[str, Any]:
        """Looks the customer up by **your** ``external_customer_id``."""
        return self._client.request("GET", f"/v1/customers/{self._client.quote(ref)}")["customer"]

    def update(self, ref: str, **fields: Any) -> Dict[str, Any]:
        return self._client.request("PATCH", f"/v1/customers/{self._client.quote(ref)}", json=fields)["customer"]


class SetupLinks(_Resource):
    def create(
        self,
        *,
        channel: str,
        customer: Mapping[str, Any],
        return_url: Optional[str] = None,
        failure_url: Optional[str] = None,
        theme: Optional[Mapping[str, Any]] = None,
        language: Optional[str] = None,
        reconnect_connection_id: Optional[str] = None,
        options: Optional[Mapping[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Creates a hosted onboarding link. Redirect the customer to ``url``."""
        body = _clean(
            {
                "channel": channel,
                "customer": dict(customer),
                "returnUrl": return_url,
                "failureUrl": failure_url,
                "theme": dict(theme) if theme else None,
                "language": language,
                "reconnectConnectionId": reconnect_connection_id,
                "options": dict(options) if options else None,
            }
        )
        return self._client.request("POST", "/v1/setup-links", json=body)

    def get(self, setup_link_id: str) -> Dict[str, Any]:
        return self._client.request("GET", f"/v1/setup-links/{self._client.quote(setup_link_id)}")

    def update(self, setup_link_id: str, **fields: Any) -> Dict[str, Any]:
        if "expires_at" in fields:
            fields["expiresAt"] = _iso(fields.pop("expires_at"))
        if "return_url" in fields:
            fields["returnUrl"] = fields.pop("return_url")
        if "failure_url" in fields:
            fields["failureUrl"] = fields.pop("failure_url")
        return self._client.request("PATCH", f"/v1/setup-links/{self._client.quote(setup_link_id)}", json=fields)

    def revoke(self, setup_link_id: str) -> Dict[str, Any]:
        return self._client.request("POST", f"/v1/setup-links/{self._client.quote(setup_link_id)}/revoke")


class Connections(_Resource):
    def list(
        self,
        *,
        customer: Optional[str] = None,
        channel: Optional[str] = None,
        status: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self._client.request(
            "GET",
            "/v1/connections",
            params={"customer": customer, "channel": channel, "status": status, "limit": limit, "cursor": cursor},
        )

    def iterate(
        self, *, customer: Optional[str] = None, channel: Optional[str] = None, limit: Optional[int] = None
    ) -> Iterator[Dict[str, Any]]:
        """Yields every connection, following ``nextCursor``."""
        return self._client.paginate(
            "GET", "/v1/connections", "connections", params={"customer": customer, "channel": channel, "limit": limit}
        )

    def get(self, connection_id: str) -> Dict[str, Any]:
        return self._client.request("GET", f"/v1/connections/{self._client.quote(connection_id)}")["connection"]

    def update(self, connection_id: str, **fields: Any) -> Dict[str, Any]:
        if "display_name" in fields:
            fields["displayName"] = fields.pop("display_name")
        return self._client.request(
            "PATCH", f"/v1/connections/{self._client.quote(connection_id)}", json=fields
        )["connection"]

    def disconnect(self, connection_id: str) -> Dict[str, Any]:
        return self._client.request(
            "POST", f"/v1/connections/{self._client.quote(connection_id)}/disconnect"
        )["connection"]

    def remove(self, connection_id: str) -> Dict[str, Any]:
        return self._client.request("POST", f"/v1/connections/{self._client.quote(connection_id)}/remove")

    def resubscribe(self, connection_id: str) -> Dict[str, Any]:
        return self._client.request(
            "POST", f"/v1/connections/{self._client.quote(connection_id)}/resubscribe"
        )["connection"]

    def health(self, connection_id: str) -> Dict[str, Any]:
        return self._client.request("POST", f"/v1/connections/{self._client.quote(connection_id)}/health")["health"]


class Contacts(_Resource):
    def list(
        self, connection_id: str, *, limit: Optional[int] = None, cursor: Optional[str] = None
    ) -> Dict[str, Any]:
        return self._client.request(
            "GET",
            f"/v1/connections/{self._client.quote(connection_id)}/contacts",
            params={"limit": limit, "cursor": cursor},
        )

    def iterate(self, connection_id: str, *, limit: Optional[int] = None) -> Iterator[Dict[str, Any]]:
        return self._client.paginate(
            "GET",
            f"/v1/connections/{self._client.quote(connection_id)}/contacts",
            "contacts",
            params={"limit": limit},
        )

    def get(self, connection_id: str, peer_id: str) -> Dict[str, Any]:
        """Contact plus its service window — check it before sending."""
        path = f"/v1/connections/{self._client.quote(connection_id)}/contacts/{self._client.quote(peer_id)}"
        return self._client.request("GET", path)["contact"]


class Messages(_Resource):
    def send(
        self,
        *,
        connection_id: str,
        to: str,
        idempotency_key: Optional[str] = None,
        **payload: Any,
    ) -> Dict[str, Any]:
        """Queues an outbound message.

        Exactly one payload keyword must be present: ``text``, ``media``,
        ``template``, ``action``, ``reaction``, ``quick_replies``, ``buttons`` or
        ``generic``. Snake-case keywords are converted to the API's camelCase.

        An ``Idempotency-Key`` is generated automatically when retries are enabled
        and you did not pass one, so a network hiccup cannot duplicate a message.

        :raises WindowExpiredError: 422 when the 24 h window is closed.
        """
        body: Dict[str, Any] = {"connectionId": connection_id, "to": to}
        for key, value in payload.items():
            if value is None:
                continue
            body[_camel(key)] = value

        key = idempotency_key
        if key is None and self._client.max_retries > 0:
            key = str(uuid.uuid4())
        return self._client.request("POST", "/v1/messages", json=body, idempotency_key=key)

    def get(self, message_id: str) -> Dict[str, Any]:
        return self._client.request("GET", f"/v1/messages/{self._client.quote(message_id)}")

    def list(
        self,
        connection_id: str,
        *,
        peer_id: Optional[str] = None,
        direction: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self._client.request(
            "GET",
            f"/v1/connections/{self._client.quote(connection_id)}/messages",
            params={"peerId": peer_id, "direction": direction, "limit": limit, "cursor": cursor},
        )

    def iterate(
        self, connection_id: str, *, peer_id: Optional[str] = None, limit: Optional[int] = None
    ) -> Iterator[Dict[str, Any]]:
        return self._client.paginate(
            "GET",
            f"/v1/connections/{self._client.quote(connection_id)}/messages",
            "messages",
            params={"peerId": peer_id, "limit": limit},
        )


class Media(_Resource):
    def download(self, media_id: str) -> Dict[str, Any]:
        """Downloads an attachment.

        Returns ``{"bytes", "content_type", "filename", "size"}``. Provider URLs
        expire (7 days on Instagram), so store anything you need to keep.
        """
        response = self._client.raw("GET", f"/v1/media/{self._client.quote(media_id)}")
        content_type = response.headers.get("content-type", "application/octet-stream")
        filename = media_id
        disposition = response.headers.get("content-disposition", "")
        if "filename=" in disposition:
            filename = disposition.split("filename=", 1)[1].strip().strip('"').split(";")[0]
        return {
            "bytes": response.content,
            "content_type": content_type,
            "filename": filename,
            "size": len(response.content),
        }


class Events(_Resource):
    def list(
        self,
        *,
        since: Any = None,
        until: Any = None,
        type: Optional[str] = None,  # noqa: A002 - mirrors the query parameter name
        connection_id: Optional[str] = None,
        status: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self._client.request(
            "GET",
            "/v1/events",
            params={
                "since": _iso(since),
                "until": _iso(until),
                "type": type,
                "connectionId": connection_id,
                "status": status,
                "limit": limit,
                "cursor": cursor,
            },
        )

    def iterate(self, **params: Any) -> Iterator[Dict[str, Any]]:
        query = {
            "since": _iso(params.get("since")),
            "until": _iso(params.get("until")),
            "type": params.get("type"),
            "connectionId": params.get("connection_id"),
            "limit": params.get("limit"),
        }
        return self._client.paginate("GET", "/v1/events", "events", params=query)

    def replay(
        self, *, since: Any, until: Any = None, connection_id: Optional[str] = None, type: Optional[str] = None
    ) -> Dict[str, Any]:  # noqa: A002
        """Re-delivers a range. The ``dlv_`` ids repeat, so dedupe and replay freely."""
        body = _clean({"since": _iso(since), "until": _iso(until), "connectionId": connection_id, "type": type})
        return self._client.request("POST", "/v1/events/replay", json=body)


class Routes(_Resource):
    def create(
        self,
        *,
        connection_id: str,
        debounce_seconds: Optional[int] = None,
        webhook_url: Optional[str] = None,
        events: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        body = _clean(
            {
                "connectionId": connection_id,
                "debounceSeconds": debounce_seconds,
                "webhookUrl": webhook_url,
                "events": events,
            }
        )
        return self._client.request("POST", "/v1/routes", json=body)["route"]

    def delete(self, connection_id: str) -> Dict[str, Any]:
        return self._client.request("DELETE", f"/v1/routes/{self._client.quote(connection_id)}")


class Webhook(_Resource):
    def test(self) -> Dict[str, Any]:
        """Sends a signed ``ping`` to your webhook URL."""
        return self._client.request("POST", "/v1/webhook/test")

    def resume(self) -> Dict[str, Any]:
        """Lifts an auto-pause and releases the queued deliveries."""
        return self._client.request("POST", "/v1/webhook/resume")


class InstagramComments(_Resource):
    def list(
        self,
        account_id: str,
        *,
        since: Any = None,
        media_id: Optional[str] = None,
        limit: Optional[int] = None,
        cursor: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self._client.request(
            "GET",
            f"/v1/instagram/accounts/{self._client.quote(account_id)}/comments",
            params={"since": _iso(since), "mediaId": media_id, "limit": limit, "cursor": cursor},
        )

    def reply(self, account_id: str, comment_id: str, message: str) -> Dict[str, Any]:
        path = (
            f"/v1/instagram/accounts/{self._client.quote(account_id)}"
            f"/comments/{self._client.quote(comment_id)}/reply"
        )
        return self._client.request("POST", path, json={"message": message})

    def hide(self, account_id: str, comment_id: str) -> Dict[str, Any]:
        path = (
            f"/v1/instagram/accounts/{self._client.quote(account_id)}"
            f"/comments/{self._client.quote(comment_id)}/hide"
        )
        return self._client.request("POST", path)

    def unhide(self, account_id: str, comment_id: str) -> Dict[str, Any]:
        path = (
            f"/v1/instagram/accounts/{self._client.quote(account_id)}"
            f"/comments/{self._client.quote(comment_id)}/unhide"
        )
        return self._client.request("POST", path)

    def private_reply(self, account_id: str, comment_id: str, text: str) -> Dict[str, Any]:
        """Opens a DM from a comment. Meta allows one private reply per comment."""
        path = (
            f"/v1/instagram/accounts/{self._client.quote(account_id)}"
            f"/comments/{self._client.quote(comment_id)}/private-reply"
        )
        return self._client.request("POST", path, json={"text": text})


class InstagramAccounts(_Resource):
    def __init__(self, client: "Channels") -> None:
        super().__init__(client)
        self.comments = InstagramComments(client)

    def list(self, *, customer: Optional[str] = None, limit: Optional[int] = None) -> Dict[str, Any]:
        return self._client.request(
            "GET", "/v1/instagram/accounts", params={"customer": customer, "limit": limit}
        )

    def get(self, account_id: str) -> Dict[str, Any]:
        return self._client.request("GET", f"/v1/instagram/accounts/{self._client.quote(account_id)}")["account"]

    def refresh_token(self, account_id: str) -> Dict[str, Any]:
        path = f"/v1/instagram/accounts/{self._client.quote(account_id)}/refresh-token"
        return self._client.request("POST", path)["account"]

    def resubscribe(self, account_id: str) -> Dict[str, Any]:
        return self._client.request("POST", f"/v1/instagram/accounts/{self._client.quote(account_id)}/resubscribe")

    def health(self, account_id: str) -> Dict[str, Any]:
        return self._client.request(
            "POST", f"/v1/instagram/accounts/{self._client.quote(account_id)}/health"
        )["health"]

    def remove(self, account_id: str) -> None:
        self._client.request("DELETE", f"/v1/instagram/accounts/{self._client.quote(account_id)}")

    def profile(self, account_id: str) -> Dict[str, Any]:
        return self._client.request(
            "GET", f"/v1/instagram/accounts/{self._client.quote(account_id)}/profile"
        )["profile"]

    def contact(self, account_id: str, igsid: str) -> Dict[str, Any]:
        path = f"/v1/instagram/accounts/{self._client.quote(account_id)}/contacts/{self._client.quote(igsid)}"
        return self._client.request("GET", path)["contact"]

    def send(self, account_id: str, *, to: str, idempotency_key: Optional[str] = None, **payload: Any) -> Dict[str, Any]:
        body: Dict[str, Any] = {"to": to}
        for key, value in payload.items():
            if value is not None:
                body[_camel(key)] = value
        path = f"/v1/instagram/accounts/{self._client.quote(account_id)}/messages"
        return self._client.request("POST", path, json=body, idempotency_key=idempotency_key)


class Instagram(_Resource):
    def __init__(self, client: "Channels") -> None:
        super().__init__(client)
        self.accounts = InstagramAccounts(client)

    def setup_link(self, **params: Any) -> Dict[str, Any]:
        body = {_camel(key): value for key, value in params.items() if value is not None}
        return self._client.request("POST", "/v1/instagram/setup-links", json=body)


def _camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(part[:1].upper() + part[1:] for part in rest)


# ── client ───────────────────────────────────────────────────────────────────


class Channels:
    """The Melonhelp Channels client.

    ::

        from melonhelp_channels import Channels

        channels = Channels()  # reads CHANNELS_API_KEY
        channels.messages.send(connection_id=conn, to=peer, text="hola")

    Retries: ``429``, ``5xx`` and network failures are retried with exponential
    backoff, honouring ``Retry-After``. ``POST`` is only retried when the request
    carries an ``Idempotency-Key`` — which ``messages.send`` sets for you.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: Optional[str] = None,
        webhook_secret: Optional[str] = None,
        timeout: float = DEFAULT_TIMEOUT,
        max_retries: int = DEFAULT_MAX_RETRIES,
        transport: Optional[httpx.BaseTransport] = None,
        http_client: Optional[httpx.Client] = None,
        default_headers: Optional[Mapping[str, str]] = None,
    ) -> None:
        key = api_key or os.environ.get("CHANNELS_API_KEY")
        if not key:
            raise ValueError(
                "Missing API key: pass Channels(api_key=...) or set the CHANNELS_API_KEY environment variable."
            )
        self.api_key = key
        self.webhook_secret = webhook_secret or os.environ.get("CHANNELS_WEBHOOK_SECRET")
        self.base_url = (base_url or os.environ.get("CHANNELS_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        self.max_retries = max_retries

        headers = {
            "accept": "application/json",
            "authorization": f"Bearer {self.api_key}",
            "user-agent": "melonhelp-channels-python",
        }
        if default_headers:
            headers.update({k.lower(): v for k, v in default_headers.items()})

        self._owns_client = http_client is None
        self._http = http_client or httpx.Client(
            base_url=self.base_url, headers=headers, timeout=timeout, transport=transport
        )

        self.customers = Customers(self)
        self.setup_links = SetupLinks(self)
        self.connections = Connections(self)
        self.contacts = Contacts(self)
        self.messages = Messages(self)
        self.media = Media(self)
        self.events = Events(self)
        self.routes = Routes(self)
        self.webhook = Webhook(self)
        self.instagram = Instagram(self)

    # ── lifecycle ────────────────────────────────────────────────────────────

    def close(self) -> None:
        if self._owns_client:
            self._http.close()

    def __enter__(self) -> "Channels":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    # ── plumbing ─────────────────────────────────────────────────────────────

    @staticmethod
    def quote(segment: str) -> str:
        """Percent-encodes a path segment (peer ids can be email addresses)."""
        from urllib.parse import quote as _quote

        return _quote(str(segment), safe="")

    def me(self) -> Dict[str, Any]:
        """Your project, its webhook URL and usage."""
        return self.request("GET", "/v1/me")

    def verify_webhook(self, headers: Any, body: Any, *, secret: Optional[str] = None, **kwargs: Any) -> Dict[str, Any]:
        """Verifies a webhook using the client's ``webhook_secret`` by default."""
        key = secret or self.webhook_secret
        if not key:
            raise ValueError(
                "Missing webhook secret: pass secret=..., set webhook_secret on the client, "
                "or export CHANNELS_WEBHOOK_SECRET."
            )
        return verify_webhook(key, headers, body, **kwargs)

    def request(
        self,
        method: str,
        path: str,
        *,
        params: Optional[Mapping[str, Any]] = None,
        json: Any = None,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Performs the request and returns the parsed JSON body."""
        response = self.raw(method, path, params=params, json=json, idempotency_key=idempotency_key)
        if not response.content:
            return {}
        try:
            return response.json()
        except ValueError:
            return {"raw": response.text}

    def raw(
        self,
        method: str,
        path: str,
        *,
        params: Optional[Mapping[str, Any]] = None,
        json: Any = None,
        idempotency_key: Optional[str] = None,
    ) -> httpx.Response:
        """Performs the request, retries as configured, and returns the response."""
        headers = {"idempotency-key": idempotency_key} if idempotency_key else None
        query = _clean(params or {})
        retryable = method.upper() != "POST" or idempotency_key is not None

        last_error: Optional[Exception] = None
        for attempt in range(self.max_retries + 1):
            try:
                response = self._http.request(
                    method, path, params=query or None, json=json, headers=headers
                )
            except httpx.HTTPError as exc:
                last_error = ConnectionFailedError(
                    f"Could not reach the Channels API ({method} {path}): {exc}",
                    code="timeout" if isinstance(exc, httpx.TimeoutException) else "connection_error",
                )
                if attempt >= self.max_retries or not retryable:
                    raise last_error from exc
                time.sleep(_retry_delay(attempt, None))
                continue

            if response.is_success:
                return response

            if attempt < self.max_retries and retryable and _should_retry(response.status_code):
                time.sleep(_retry_delay(attempt, response.headers.get("retry-after")))
                continue

            raise error_from_response(response.status_code, _safe_json(response), response.headers)

        raise last_error or ConnectionFailedError(f"Request failed: {method} {path}")

    def paginate(
        self, method: str, path: str, data_key: str, *, params: Optional[Mapping[str, Any]] = None
    ) -> Iterator[Dict[str, Any]]:
        """Yields every item across pages, following ``nextCursor``."""
        query = dict(_clean(params or {}))
        while True:
            body = self.request(method, path, params=query)
            for item in body.get(data_key) or []:
                yield item
            cursor = body.get("nextCursor")
            if not cursor:
                return
            query["cursor"] = cursor


def _safe_json(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return response.text


def _should_retry(status: int) -> bool:
    return status in (408, 429) or status >= 500


def _retry_delay(attempt: int, retry_after: Optional[str]) -> float:
    if retry_after:
        try:
            return min(float(retry_after), 60.0)
        except ValueError:
            pass
    ceiling = min(_INITIAL_RETRY_DELAY * (2**attempt), _MAX_RETRY_DELAY)
    return ceiling * (0.5 + random.random() / 2)
