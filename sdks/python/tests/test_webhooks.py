import base64
import hashlib
import hmac
import json
import os
import time

import pytest

from melonhelp_channels import (
    WebhookVerificationError,
    sign_webhook,
    verify_webhook,
    webhook_secret_bytes,
)

SECRET = "whsec_" + base64.b64encode(os.urandom(24)).decode("ascii")

PING = {"id": "dlv_abc123", "type": "ping", "timestamp": "2026-09-03T12:00:00.000Z", "version": "v1", "data": {}}
BODY = json.dumps(PING)


def standard_only(headers):
    """`sign_webhook` emits both schemes; drop the legacy pair to isolate one."""
    return {k: v for k, v in headers.items() if not k.startswith("x-channels-")}


def legacy_headers(secret, body, timestamp=None):
    timestamp = int(time.time()) if timestamp is None else timestamp
    digest = hmac.new(secret.encode(), f"{timestamp}.{body}".encode(), hashlib.sha256).hexdigest()
    return {
        "X-Channels-Delivery": PING["id"],
        "X-Channels-Event": "ping",
        "X-Channels-Signature": f"t={timestamp},v1={digest}",
    }


class TestSecret:
    def test_base64_secret_is_decoded(self):
        secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"
        assert webhook_secret_bytes(secret) == base64.b64decode(secret[6:])

    def test_base64url_secret_is_decoded(self):
        raw = os.urandom(24)
        secret = "whsec_" + base64.urlsafe_b64encode(raw).decode().rstrip("=")
        assert webhook_secret_bytes(secret) == raw

    def test_non_prefixed_secret_is_utf8(self):
        assert webhook_secret_bytes("plain") == b"plain"


class TestStandardWebhooks:
    def test_round_trip(self):
        headers = sign_webhook(SECRET, PING["id"], BODY)
        event = verify_webhook(SECRET, headers, BODY)
        assert event["type"] == "ping"
        assert event["id"] == "dlv_abc123"

    def test_matches_the_reference_signature(self):
        timestamp = 1_725_300_000
        headers = sign_webhook(SECRET, PING["id"], BODY, timestamp)
        expected = base64.b64encode(
            hmac.new(
                webhook_secret_bytes(SECRET),
                f"{PING['id']}.{timestamp}.{BODY}".encode(),
                hashlib.sha256,
            ).digest()
        ).decode()
        assert headers["webhook-signature"] == f"v1,{expected}"

    def test_accepts_bytes_body_and_case_insensitive_headers(self):
        headers = sign_webhook(SECRET, PING["id"], BODY)
        upper = {k.upper(): v for k, v in headers.items()}
        assert verify_webhook(SECRET, upper, BODY.encode())["id"] == PING["id"]

    def test_accepts_header_pairs(self):
        headers = sign_webhook(SECRET, PING["id"], BODY)
        assert verify_webhook(SECRET, list(headers.items()), BODY)["id"] == PING["id"]

    def test_rotation_multiple_signatures(self):
        good = sign_webhook(SECRET, PING["id"], BODY)
        other_secret = "whsec_" + base64.b64encode(os.urandom(24)).decode()
        other = sign_webhook(other_secret, PING["id"], BODY, int(good["webhook-timestamp"]))

        headers = standard_only(good)
        headers["webhook-signature"] = f"{other['webhook-signature']} {good['webhook-signature']}"
        assert verify_webhook(SECRET, headers, BODY)["id"] == PING["id"]

        headers["webhook-signature"] = f"{other['webhook-signature']} {other['webhook-signature']}"
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, headers, BODY)
        assert exc.value.code == "invalid_signature"

    def test_rejects_tampered_body(self):
        headers = sign_webhook(SECRET, PING["id"], BODY)
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, headers, BODY + " ")
        assert exc.value.code == "invalid_signature"

    def test_rejects_wrong_secret_and_tampered_id(self):
        headers = standard_only(sign_webhook(SECRET, PING["id"], BODY))
        other = "whsec_" + base64.b64encode(os.urandom(24)).decode()
        with pytest.raises(WebhookVerificationError):
            verify_webhook(other, headers, BODY)

        headers["webhook-id"] = "dlv_other"
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, headers, BODY)
        assert exc.value.code == "invalid_signature"

    def test_rejects_stale_timestamp(self):
        stale = int(time.time()) - 3600
        headers = sign_webhook(SECRET, PING["id"], BODY, stale)
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, headers, BODY)
        assert exc.value.code == "timestamp_out_of_range"
        assert exc.value.status == 401

        # Tolerance off, or a clock pinned to the signing moment, both pass.
        assert verify_webhook(SECRET, headers, BODY, tolerance_seconds=0)["id"] == PING["id"]
        assert verify_webhook(SECRET, headers, BODY, now=stale)["id"] == PING["id"]

    def test_reports_missing_and_malformed_headers(self):
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, {}, BODY)
        assert exc.value.code == "missing_headers"

        headers = standard_only(sign_webhook(SECRET, PING["id"], BODY))
        del headers["webhook-id"]
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, headers, BODY)
        assert exc.value.code == "missing_headers"

        headers = standard_only(sign_webhook(SECRET, PING["id"], BODY))
        headers["webhook-timestamp"] = "not-a-number"
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, headers, BODY)
        assert exc.value.code == "invalid_timestamp"

    @pytest.mark.parametrize("body", ["not json", "[]", '{"nope":1}'])
    def test_rejects_non_envelope_bodies(self, body):
        headers = sign_webhook(SECRET, "dlv_x", body)
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, headers, body)
        assert exc.value.code == "invalid_body"
        assert exc.value.status == 400


class TestLegacyHeader:
    def test_verifies_legacy_signature(self):
        assert verify_webhook(SECRET, legacy_headers(SECRET, BODY), BODY)["id"] == PING["id"]

    def test_rejects_tampered_legacy_body(self):
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, legacy_headers(SECRET, BODY), BODY + " ")
        assert exc.value.code == "invalid_signature"

    def test_rejects_stale_legacy_timestamp(self):
        stale = int(time.time()) - 3600
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, legacy_headers(SECRET, BODY, stale), BODY)
        assert exc.value.code == "timestamp_out_of_range"

    def test_accepts_uppercase_hex(self):
        headers = legacy_headers(SECRET, BODY)
        t, _, v1 = headers["X-Channels-Signature"].partition(",")
        headers["X-Channels-Signature"] = f"{t},{v1.upper().replace('V1=', 'v1=')}"
        assert verify_webhook(SECRET, headers, BODY)["id"] == PING["id"]

    def test_falls_back_to_legacy_when_standard_is_wrong(self):
        timestamp = int(time.time())
        other = "whsec_" + base64.b64encode(os.urandom(24)).decode()
        headers = standard_only(sign_webhook(other, PING["id"], BODY, timestamp))
        headers.update(legacy_headers(SECRET, BODY, timestamp))
        assert verify_webhook(SECRET, headers, BODY)["id"] == PING["id"]

    def test_reports_malformed_legacy_header(self):
        with pytest.raises(WebhookVerificationError) as exc:
            verify_webhook(SECRET, {"x-channels-signature": "garbage"}, BODY)
        assert exc.value.code == "missing_headers"
