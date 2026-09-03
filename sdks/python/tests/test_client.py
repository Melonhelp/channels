"""Client tests, driven by an httpx MockTransport (no extra dependency)."""

import json

import httpx
import pytest

from melonhelp_channels import (
    AuthenticationError,
    Channels,
    NotFoundError,
    RateLimitError,
    WindowExpiredError,
)


def make_client(handler, **kwargs):
    """Builds a client whose transport is a scripted handler."""
    calls = []

    def wrapped(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return handler(request)

    kwargs.setdefault("max_retries", 0)
    client = Channels(
        api_key="chk_ab12_secret",
        base_url="https://api.test.local",
        transport=httpx.MockTransport(wrapped),
        **kwargs,
    )
    return client, calls


def json_handler(payload, status=200, headers=None):
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json=payload, headers=headers or {})

    return handler


def sequence_handler(responses):
    state = {"i": 0}

    def handler(_request: httpx.Request) -> httpx.Response:
        index = min(state["i"], len(responses) - 1)
        state["i"] += 1
        return responses[index]

    return handler


class TestPlumbing:
    def test_sends_bearer_token_to_the_right_url(self):
        client, calls = make_client(json_handler({"project": {"id": "sub_1"}, "usage": {}}))
        me = client.me()

        assert me["project"]["id"] == "sub_1"
        assert str(calls[0].url) == "https://api.test.local/v1/me"
        assert calls[0].headers["authorization"] == "Bearer chk_ab12_secret"

    def test_requires_an_api_key(self, monkeypatch):
        monkeypatch.delenv("CHANNELS_API_KEY", raising=False)
        with pytest.raises(ValueError, match="Missing API key"):
            Channels()

    def test_drops_none_query_params_and_encodes_paths(self):
        client, calls = make_client(json_handler({"contact": {"id": "ct_1"}}))
        client.contacts.get("conn_1", "ada@acme.com")
        assert str(calls[0].url) == "https://api.test.local/v1/connections/conn_1/contacts/ada%40acme.com"

        client, calls = make_client(json_handler({"connections": [], "nextCursor": None}))
        client.connections.list(customer="ws_42")
        assert str(calls[0].url) == "https://api.test.local/v1/connections?customer=ws_42"


class TestErrors:
    @pytest.mark.parametrize(
        "status,body,expected",
        [
            (401, {"error": "unauthorized"}, AuthenticationError),
            (404, {"error": "connection_not_found"}, NotFoundError),
        ],
    )
    def test_maps_status_codes(self, status, body, expected):
        client, _ = make_client(json_handler(body, status))
        with pytest.raises(expected) as exc:
            client.me()
        assert exc.value.status == status
        assert exc.value.code == body["error"]

    def test_rate_limit_exposes_retry_after(self):
        client, _ = make_client(json_handler({"error": "rate_limited"}, 429, {"retry-after": "12"}))
        with pytest.raises(RateLimitError) as exc:
            client.me()
        assert exc.value.retry_after == 12

    def test_window_expired_exposes_the_window(self):
        window = {"state": "closed", "open": False, "expiresAt": "2026-09-02T10:00:00Z", "lastInboundAt": None}

        client, _ = make_client(json_handler({"error": "window_expired", "window": window}, 422))
        with pytest.raises(WindowExpiredError) as exc:
            client.messages.send(connection_id="conn_1", to="peer", text="hola")
        assert exc.value.window["state"] == "closed"

        client, _ = make_client(json_handler({"error": "window_expired", "detail": {"window": window}}, 422))
        with pytest.raises(WindowExpiredError) as exc:
            client.messages.send(connection_id="conn_1", to="peer", text="hola")
        assert exc.value.window["expiresAt"] == window["expiresAt"]

    def test_keeps_the_request_id(self):
        client, _ = make_client(json_handler({"error": "internal_error"}, 500, {"x-request-id": "req_9"}))
        with pytest.raises(Exception) as exc:
            client.me()
        assert exc.value.request_id == "req_9"


class TestRetriesAndIdempotency:
    def test_retries_get_on_500(self):
        handler = sequence_handler(
            [httpx.Response(500, json={"error": "internal_error"}), httpx.Response(200, json={"project": {"id": "s"}})]
        )
        client, calls = make_client(handler, max_retries=2)
        assert client.me()["project"]["id"] == "s"
        assert len(calls) == 2

    def test_gives_up_after_max_retries(self):
        client, calls = make_client(json_handler({"error": "unavailable"}, 503), max_retries=2)
        with pytest.raises(Exception) as exc:
            client.me()
        assert exc.value.status == 503
        assert len(calls) == 3

    def test_messages_send_gets_an_automatic_idempotency_key(self):
        client, calls = make_client(json_handler({"id": "out_1", "status": "QUEUED"}, 202), max_retries=2)
        client.messages.send(connection_id="conn_1", to="peer", text="hola")

        assert calls[0].headers.get("idempotency-key")
        assert json.loads(calls[0].content) == {"connectionId": "conn_1", "to": "peer", "text": "hola"}

    def test_explicit_idempotency_key_is_reused_across_retries(self):
        handler = sequence_handler(
            [httpx.Response(500, json={"error": "boom"}), httpx.Response(202, json={"id": "out_1"})]
        )
        client, calls = make_client(handler, max_retries=2)
        client.messages.send(connection_id="conn_1", to="peer", text="hola", idempotency_key="key-42")

        assert [c.headers["idempotency-key"] for c in calls] == ["key-42", "key-42"]

    def test_no_key_when_retries_are_disabled(self):
        client, calls = make_client(json_handler({"id": "out_1"}, 202), max_retries=0)
        client.messages.send(connection_id="conn_1", to="peer", text="hola")
        assert "idempotency-key" not in calls[0].headers

    def test_plain_post_is_never_retried(self):
        client, calls = make_client(json_handler({"error": "boom"}, 500), max_retries=3)
        with pytest.raises(Exception):
            client.webhook.test()
        assert len(calls) == 1


class TestResources:
    def test_setup_links_create_posts_the_contract_body(self):
        client, calls = make_client(
            json_handler({"id": "setup_1", "url": "https://connect/x", "status": "active"}, 201)
        )
        link = client.setup_links.create(
            channel="instagram",
            customer={"ref": "ws_42", "name": "Acme"},
            return_url="https://app.acme.com/done",
        )

        assert link["id"] == "setup_1"
        assert json.loads(calls[0].content) == {
            "channel": "instagram",
            "customer": {"ref": "ws_42", "name": "Acme"},
            "returnUrl": "https://app.acme.com/done",
        }

    def test_send_converts_snake_case_payload_keys(self):
        client, calls = make_client(json_handler({"id": "out_1"}, 202))
        client.messages.send(
            connection_id="conn_1",
            to="peer",
            quick_replies=[{"title": "Sí", "payload": "yes"}],
        )
        body = json.loads(calls[0].content)
        assert body["quickReplies"] == [{"title": "Sí", "payload": "yes"}]

    def test_paginate_follows_next_cursor(self):
        pages = [
            httpx.Response(200, json={"connections": [{"id": "conn_1"}], "nextCursor": "conn_1"}),
            httpx.Response(200, json={"connections": [{"id": "conn_2"}], "nextCursor": None}),
        ]
        client, calls = make_client(sequence_handler(pages))

        ids = [c["id"] for c in client.connections.iterate()]
        assert ids == ["conn_1", "conn_2"]
        assert "cursor=conn_1" in str(calls[1].url)

    def test_media_download_returns_bytes_and_metadata(self):
        def handler(_request):
            return httpx.Response(
                200,
                content=b"\x01\x02\x03",
                headers={"content-type": "image/png", "content-disposition": 'inline; filename="photo.png"'},
            )

        client, _ = make_client(handler)
        media = client.media.download("med_1")
        assert media["bytes"] == b"\x01\x02\x03"
        assert media["content_type"] == "image/png"
        assert media["filename"] == "photo.png"
        assert media["size"] == 3

    def test_events_replay_serializes_datetimes(self):
        from datetime import datetime, timezone

        client, calls = make_client(json_handler({"count": 7}))
        result = client.events.replay(since=datetime(2026, 9, 1, tzinfo=timezone.utc), connection_id="conn_1")

        assert result["count"] == 7
        assert json.loads(calls[0].content) == {
            "since": "2026-09-01T00:00:00+00:00",
            "connectionId": "conn_1",
        }

    def test_instagram_comment_reply_path(self):
        client, calls = make_client(json_handler({"id": "c_1"}, 201))
        client.instagram.accounts.comments.reply("conn_1", "17900", "gracias!")
        assert str(calls[0].url) == "https://api.test.local/v1/instagram/accounts/conn_1/comments/17900/reply"
        assert json.loads(calls[0].content) == {"message": "gracias!"}

    def test_routes_delete_uses_delete(self):
        client, calls = make_client(json_handler({"ok": True}))
        client.routes.delete("conn_1")
        assert calls[0].method == "DELETE"


class TestWebhookHelper:
    def test_client_verify_uses_its_secret(self):
        from melonhelp_channels import sign_webhook

        secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"
        client, _ = make_client(json_handler({}), webhook_secret=secret)
        body = json.dumps({"id": "dlv_1", "type": "ping", "timestamp": "now", "version": "v1", "data": {}})
        headers = sign_webhook(secret, "dlv_1", body)

        assert client.verify_webhook(headers, body)["type"] == "ping"

    def test_explains_a_missing_secret(self, monkeypatch):
        monkeypatch.delenv("CHANNELS_WEBHOOK_SECRET", raising=False)
        client, _ = make_client(json_handler({}))
        with pytest.raises(ValueError, match="Missing webhook secret"):
            client.verify_webhook({}, "{}")
