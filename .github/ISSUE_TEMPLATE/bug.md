---
name: Bug report
about: Something behaves differently from the documented contract
title: 'bug: '
labels: bug
assignees: ''
---

<!--
Security issue? Do NOT open an issue — email security@melonhelp.com. See SECURITY.md.
Never paste an API key (chk_…), a webhook secret (whsec_…) or a provider token.
Ids like conn_…, dlv_…, msg_… are fine and help a lot.
-->

## What happened

<!-- One or two sentences. -->

## What you expected

<!-- Link the doc or the line in docs/CONTRACT.md if the behaviour contradicts it. -->

## Reproduction

<!-- The smallest thing that shows it: a curl, a snippet, or numbered steps. -->

```bash

```

## Environment

| | |
| --- | --- |
| Gateway version or commit | |
| Package + version | e.g. `@melonhelp/channels-sdk@0.1.0` |
| Node / runtime | |
| Channel | whatsapp / instagram / slack / email |
| Provider engine | e.g. Kapso, Evolution, Instagram Login |

## Logs and ids

<!--
Redact secrets. Useful: the delivery id (dlv_…), connection id (conn_…), the error slug
("error": "window_expired"), the HTTP status, and the response body.
-->

```

```

## Checked already

- [ ] Reproduced with `FAKE_PROVIDERS=1` (self-hosted) or with `channels trigger`
- [ ] Verified against the raw request body (if it is a signature problem)
- [ ] Searched existing issues
