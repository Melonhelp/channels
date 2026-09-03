# Security policy

Melonhelp Channels holds provider access tokens and message content for other people's
customers. We take reports seriously and we would rather hear from you than from an incident.

## Reporting a vulnerability

**Email security@melonhelp.com.** Do not open a public issue, discussion or pull request for a
security problem.

Include what you have:

- what the issue is and where (file, endpoint, package, version or commit),
- how to reproduce it — a minimal request, script or patch,
- what an attacker gets out of it,
- whether it is already public, and any disclosure deadline you have in mind.

If you want to encrypt the report, say so in a first plain email and we will send you a key.

### What happens next

| | |
| --- | --- |
| Acknowledgement | within **2 business days** |
| Initial assessment (severity, affected versions) | within **5 business days** |
| Fix for critical issues | as fast as we can — usually days, with an advisory |
| Fix for lower severity | in a scheduled release |
| Credit | your name (or handle) in the advisory, unless you prefer not |

We publish a GitHub Security Advisory for anything that affects self-hosted deployments, and we
will tell you before we publish. We ask for coordinated disclosure: give us a reasonable window
to ship a fix before going public. We will not threaten you with legal action for good-faith
research.

### Not eligible

Reports that are only a scanner output with no demonstrated impact; missing hardening headers
with no exploit path; rate limiting on unauthenticated endpoints without a demonstrated attack;
social engineering of our staff; DoS by brute volume; issues in a third-party service (report
those to Meta, Slack, Resend or the relevant vendor); vulnerabilities in a self-hoster's own
misconfiguration (see below).

We do not currently run a paid bounty programme.

## Supported versions

Security fixes go to the latest minor of the current major. When a major is superseded, its
previous minor keeps getting critical fixes for **90 days**. Pre-1.0 releases: latest only.

## What we do

- **Provider credentials are encrypted at rest** with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`).
- **API keys are stored hashed**, shown once, prefixed (`chk_<prefix>_…`) so they can be
  identified in logs without exposing the secret.
- **Every inbound provider webhook is verified fail-closed** — a missing secret is a `503`, a
  bad signature a `401`. Never a silent accept.
- **Every outbound delivery is signed** (HMAC-SHA256, Standard Webhooks) with a timestamp and a
  300-second replay window.
- **Secrets and message bodies are not logged.**
- **Tenant isolation** is enforced on every `/v1` path: a project can only reach its own
  customers, connections and messages.

## What you must do when self-hosting

The gateway is only as safe as the deployment around it.

- **Generate `TOKEN_ENCRYPTION_KEY` yourself** (`openssl rand -hex 32`), keep it in a secret
  manager, and back it up separately from the database. Never reuse a key across environments.
- **Serve everything over TLS.** Providers will not deliver to plain HTTP, and neither should
  you.
- **Do not expose MySQL or Redis** to the internet. The bundled compose file binds published
  ports to `127.0.0.1`; keep it that way.
- **Lock down `/admin`.** Set `PLATFORM_ADMIN_EMAILS` and use `AUTH_MODE=sso` in production —
  `dev` mode has no real login and is for local use only.
- **Rotate** API keys and webhook secrets on staff changes. Both support rotation without
  downtime (several signatures are accepted during the overlap).
- **Keep `FAKE_PROVIDERS=0`** in production, and never point a development gateway at a real
  customer's connection.
- **Patch.** Watch releases and advisories for this repository.

## Handling the data

Message content, contact profiles and media pass through the gateway and are retained for
`RETENTION_DAYS` (30 by default). If you operate this for third parties you are the data
processor for their conversations: publish a privacy policy, honour deletion requests, and wire
up the platform-side obligations (Meta requires a working Data Deletion Callback for apps that
handle Instagram data). Deleting a connection removes the stored provider credentials.

## Contact

**security@melonhelp.com** — security reports only.
General questions: [Discussions](https://github.com/melonhelp/channels/discussions) or
hello@melonhelp.com.
