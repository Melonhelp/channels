# Melonhelp Channels — contrato público v1

> Fuente de verdad para el gateway, los SDKs, la CLI, el MCP y los docs. Cualquier cambio
> acá es un cambio de versión. Se materializa en
> `spec/openapi.yaml` + `spec/webhooks.yaml`.

## Vocabulario público

| Interno (DB/código) | Público (API, SDK, docs) |
|---|---|
| Subscriber | **project** (`sub_…` se mantiene como id) |
| Tenant + TenantRef | **customer** (`ten_…`), `external_customer_id` = `tenantRef` |
| Connection | **connection** (`conn_…`) — una cuenta de IG, un número de WhatsApp, un workspace Slack, una dirección |
| Contact | **contact** (`ct_…`) |
| InboundMessage / OutboundMessage | **message** (`msg_…` entrante, `out_…` saliente) |
| Delivery | **event delivery** (`dlv_…`) |
| SetupSession | **setup link** (`setup_…`) |

## Autenticación

`Authorization: Bearer chk_<prefix>_<secret>` (API key del proyecto). Las rutas `/webhooks/*`
(providers), `/oauth/*` y `/connect/*` son públicas (firma/token del provider).

## Webhooks salientes (Channels → tu servidor) — Standard Webhooks

```
POST {webhookUrl}
Content-Type: application/json
webhook-id: dlv_…                       # idempotencia: procesá cada id UNA vez
webhook-timestamp: 1725300000           # unix seconds
webhook-signature: v1,<base64 hmac_sha256(secret_bytes, "{id}.{timestamp}.{body}")>
webhook-version: v1                     # versión del contrato del payload
X-Channels-Event: message.received      # = body.type (conveniencia para routers)
```

- `secret` es `whsec_<base64>`; se firma con los bytes decodificados (spec Standard Webhooks).
  Rechazar si |now − timestamp| > 300 s. Puede haber varias firmas separadas por espacio
  (rotación): basta que una coincida.
- Compatibilidad: durante v1 se envían TAMBIÉN `X-Channels-Delivery` y
  `X-Channels-Signature: t=…,v1=<hex>` (contrato anterior). Se retiran en v2.
- Reintentos: inmediato, luego backoff exponencial `min(2^n × 5s, 6h)` hasta 14 intentos
  (~3 días). 2xx = entregado; 410 = no reintentar; resto = reintento.
- Auto-pausa: 10 fallos consecutivos o >85 % de fallos en 15 min (≥40 entregas) →
  `webhookPausedAt`, evento `webhook.paused` (a la consola/email), reanudar con
  `POST /v1/webhook/resume` o desde la consola. Mientras está pausado, las entregas quedan
  PENDING y se liberan al reanudar.
- Test: `POST /v1/webhook/test` envía un evento `ping` firmado a tu URL y devuelve el status.

### Envelope

```jsonc
{
  "id": "dlv_…",
  "type": "message.received",
  "timestamp": "2026-09-03T12:00:00.000Z",
  "version": "v1",
  "data": { …según type… }
}
```

### Catálogo de eventos (`type` → `data`)

Común a todos: `data.connection { id, channel, provider, externalId, displayName, status }`,
`data.customer { id, ref, name }` (`ref` = tu `external_customer_id`).

| type | data adicional |
|---|---|
| `message.received` | `contact`, `message`, `window` |
| `message.echo` | idem (mensaje escrito desde la app nativa; `message.origin = business_app`) |
| `message.reaction` | `contact`, `reaction { messageId, providerMessageId, action: react\|unreact, emoji }` |
| `message.read` | `contact`, `read { providerMessageId, at }` |
| `message.postback` | `contact`, `postback { title, payload, providerMessageId }` (quick replies, botones, ice breakers, menú) |
| `message.status` | `delivery { outboundMessageId, providerMessageId?, status: sent\|failed, error? }` |
| `comment.received` | `comment { id, providerCommentId, mediaId, parentId, from { id, username }, text, kind: comment\|mention\|live_comment, receivedAt }` |
| `conversation.window_expiring` | `contact`, `window` (se emite ~2 h antes de cerrar; configurable por ruta) |
| `conversation.window_closed` | `contact`, `window` |
| `connection.updated` | `change { status, previous?, reason? }` |
| `connection.token_expiring` | `token { expiresAt, daysLeft }` (7 días antes; reconectar con un setup link `reconnectConnectionId`) |
| `connection.token_expired` | `token { expiredAt }` |
| `setup.completed` | `setupLink { id, status, setupStatus }` |
| `ping` | `{}` (test) |

`message`:
```jsonc
{
  "id": "msg_…", "direction": "inbound|echo", "origin": "customer|business_app|api|backfill",
  "kind": "text|media|reaction|postback|story_reply|story_mention|referral|unsupported|deleted",
  "providerMessageId": "…", "from": { "id", "name" }, "to": { "id" },
  "text": "…", "media": [{ "id": "med_…", "kind", "mime", "filename", "size", "url" }],
  "thread": { … } | null, "extra": { "replyTo?", "quickReply?", "story?", "referral?" },
  "timestamp": "ISO", "parts?": [ … ]   // debounce
}
```
`window`: `{ state: "open"|"human_agent"|"closed", open, expiresAt, humanAgentExpiresAt, lastInboundAt }`.

Filtro por ruta: `Route.config.events: string[]` (vacío = todos). Meta no permite filtrar por
cuenta; Channels sí.

## API `/v1` (resumen; detalle en `spec/openapi.yaml`)

```
GET    /v1/me                                          → { project, webhookUrl, usage }
POST   /v1/webhook/test · POST /v1/webhook/resume · POST /v1/test/events (alias /v1/test/trigger) { type: ping|message.received, connectionId? }
GET    /v1/customers?limit&cursor · GET /v1/customers/:ref     (tenants del proyecto)
GET    /v1/connections?customer=<ref>&channel=
GET    /v1/connections/:id  → { connection (con customerId), health } · PATCH · POST …/disconnect | /remove | /resubscribe | /health
GET    /v1/connections/:id/contacts · GET …/contacts/:peerId (con window)
GET    /v1/connections/:id/messages?peerId=&limit=&cursor=
POST   /v1/messages   (Idempotency-Key opcional)
       { connectionId, to, text? | media? | template? | action? | reaction? | quickReplies? | buttons? | generic?,
         options?: { humanAgent?, thread?, fromName?, replyToken?, replyTo? } }
       → 202 { id, status }  · 422 window_expired { window }
GET    /v1/messages/:id · GET /v1/media/:id
GET    /v1/events?since=&type=&connectionId=&limit=&cursor= · POST /v1/events/replay
POST   /v1/routes { connectionId, debounceSeconds?, webhookUrl?, events? } · DELETE /v1/routes/:connectionId

# Setup links (todos los canales)
POST   /v1/setup-links   { channel, customer: { ref, name }, returnUrl?, failureUrl?, theme?, language?,
                           reconnectConnectionId?, options?: { connectionTypes? (whatsapp) } }
       → 201 { id, url, status: "active", setupStatus: "pending", expiresAt }
GET    /v1/setup-links/:id · PATCH (returnUrl, failureUrl, theme, language, expiresAt) · POST …/revoke
# Alias por canal (compat): POST /v1/whatsapp|instagram|slack/setup-links, POST /v1/email/addresses

# Instagram (además de lo genérico)
GET    /v1/instagram/accounts · GET /:id · POST /:id/refresh-token | /resubscribe | /health · DELETE /:id
GET    /v1/instagram/accounts/:id/contacts/:igsid
POST   /v1/instagram/accounts/:id/messages       (atajo de /v1/messages)
GET    /v1/instagram/accounts/:id/comments?since= · POST …/comments/:commentId/reply | /hide | /unhide | /private-reply
GET/PUT/DELETE /v1/instagram/accounts/:id/ice-breakers · …/persistent-menu
GET    /v1/instagram/accounts/:id/profile

# WhatsApp
POST   /v1/whatsapp/connections/:id/resolve · templates (examples/list/create) · backfill · evolution/*
```

Errores: `{ error: "<slug>", detail?, ...detail }` (el detalle también va aplanado al tope: ej. `window` en 422 window_expired). Redirect de setup link:
`{returnUrl}?channels=connected&channel=instagram&connectionId=conn_…&setupLinkId=setup_…`
o `{failureUrl ?? returnUrl}?channels=failed&reason=<slug>` con slugs:
`user_denied`, `instagram_auth_failed`, `not_professional_account`, `token_exchange_failed`,
`link_expired`, `already_used`, `account_already_connected`, `reconnect_mismatch`,
`facebook_auth_failed`, `phone_verification_failed`, `number_not_registered`, `setup_abandoned`.

## Retención

Los payloads de eventos, `raw` y salientes se guardan `RETENTION_DAYS` días (30 por defecto).
No hay cuotas de mensajes ni de conexiones.
