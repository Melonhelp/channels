"""Melonhelp Channels — Python client.

One API for WhatsApp, Instagram, Slack and Email::

    from melonhelp_channels import Channels, verify_webhook

    channels = Channels()  # reads CHANNELS_API_KEY

    link = channels.setup_links.create(
        channel="instagram",
        customer={"ref": "workspace_42", "name": "Acme"},
        return_url="https://app.acme.com/settings/channels",
    )
    # redirect the customer to link["url"]

    event = verify_webhook(secret, request.headers, request.body)
    if event["type"] == "message.received":
        data = event["data"]
        channels.messages.send(
            connection_id=data["connection"]["id"],
            to=data["message"]["from"]["id"],
            text="¡Gracias por escribir!",
        )
"""

from ._client import DEFAULT_BASE_URL, Channels
from ._errors import (
    AuthenticationError,
    ChannelsError,
    ConnectionFailedError,
    IdempotencyError,
    InvalidRequestError,
    NotFoundError,
    RateLimitError,
    ServerError,
    WebhookVerificationError,
    WindowExpiredError,
)
from ._webhooks import (
    DEFAULT_TOLERANCE_SECONDS,
    sign_webhook,
    verify_webhook,
    webhook_secret_bytes,
)

__version__ = "0.1.0"

#: Every event type in the v1 catalog (docs/CONTRACT.md).
WEBHOOK_EVENT_TYPES = (
    "message.received",
    "message.echo",
    "message.reaction",
    "message.read",
    "message.postback",
    "message.status",
    "comment.received",
    "conversation.window_expiring",
    "conversation.window_closed",
    "connection.updated",
    "connection.token_expiring",
    "connection.token_expired",
    "setup.completed",
    "ping",
)

__all__ = [
    "Channels",
    "DEFAULT_BASE_URL",
    "DEFAULT_TOLERANCE_SECONDS",
    "WEBHOOK_EVENT_TYPES",
    "__version__",
    "verify_webhook",
    "sign_webhook",
    "webhook_secret_bytes",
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
]
