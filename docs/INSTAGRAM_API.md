# Instagram by Melonhelp Channels

API de mensajería de Instagram para desarrolladores. Conectá las cuentas de tus
clientes con un link hospedado, recibí sus DMs y comentarios por webhook firmado
y respondé con una llamada HTTP, sin tokens que se te vencen en silencio.

> Este documento es el contrato público del canal Instagram. Lo general (auth,
> webhooks, setup links de cualquier canal) vive en [`CONTRACT.md`](CONTRACT.md).

**Base URL:** tu `PUBLIC_URL` (en local, `http://localhost:4200`)
**Auth:** `Authorization: Bearer chk_<prefix>_<secret>`
**Graph de Meta:** `graph.instagram.com` v25.0 (Instagram API **with Instagram Login**)

---

## 1. Qué resuelve

Instagram DM por API oficial es gratis (Meta no cobra por mensaje), pero llegar a
producción implica: app de tipo Business, Business Verification, App Review de
`instagram_business_basic` + `instagram_business_manage_messages` +
`instagram_business_manage_comments`, Data Use Checkup anual, callback de borrado
de datos, webhook verificado, y después **operar** tokens de 60 días por cuenta y
una API que pierde webhooks en silencio.

Channels te da todo eso hecho:

| Lo que duele en Meta | Lo que hacés acá |
|---|---|
| OAuth + tokens de 60 días por cuenta | Link hospedado; refresh automático al día ~45; eventos `connection.token_expiring` / `token_expired`; reconnect de un click |
| `POST /<IG_ID>/subscribed_apps` olvidado → cero eventos | Se suscribe y **se verifica** en cada onboarding; `POST …/resubscribe` para arreglarlo |
| 4 ids distintos por cuenta, con mismatches confirmados | Guardamos los tres y ruteamos por cualquiera |
| `mid` duplicados, sin orden, sin replay | Idempotencia por `mid`, orden por `timestamp`, outbox con reintentos de 3 días y `POST /v1/events/replay` |
| URLs de media que mueren en 7 días | Copiamos los bytes al recibir; `GET /v1/media/:id` sirve siempre |
| La ventana de 24 h y el tag HUMAN_AGENT | Window manager: estado por contacto, eventos de aviso, `422 window_expired` antes de llegar a Meta |
| Comentarios, menciones y private replies (7 días, 1 intento) | Tabla de comentarios + validación previa de las dos reglas |
| Un webhook único para todas las cuentas, sin filtro por evento | Un webhook por proyecto, con filtro por tipo de evento y por cuenta |

### Requisitos del cliente final

Decíselos antes de mandarle el link — son la causa nº1 de abandono:

1. Cuenta de Instagram **Business o Creator** (no personal).
   *Configuración → Tipo de cuenta → Cambiar a cuenta profesional.*
2. Cuenta **pública** si querés webhooks de comentarios y menciones.
3. **"Permitir acceso a los mensajes" encendido**:
   *Configuración → Mensajes y respuestas a historias → Herramientas conectadas → Permitir acceso a los mensajes.*
   **Se apaga solo cada vez que re-autoriza.** Apagado, la conexión existe pero
   Meta rechaza cada envío con `messages_access_disabled`.

No hace falta página de Facebook.

---

## 2. Quickstart

### Paso 0 — API key y webhook

```bash
curl http://localhost:4200/v1/me -H "Authorization: Bearer $CHANNELS_KEY"
# → { "project": {...}, "webhookUrl": "https://tu-app/webhooks/channels", "usage": {...} }

# Probá tu endpoint con un evento `ping` firmado:
curl -X POST http://localhost:4200/v1/webhook/test -H "Authorization: Bearer $CHANNELS_KEY"
```

### Paso 1 — Setup link para tu cliente

```bash
curl -X POST http://localhost:4200/v1/setup-links \
  -H "Authorization: Bearer $CHANNELS_KEY" -H "Content-Type: application/json" \
  -d '{
    "channel": "instagram",
    "customer": { "ref": "acme-123", "name": "Acme SA" },
    "returnUrl":  "https://tu-app.com/integraciones/instagram/ok",
    "failureUrl": "https://tu-app.com/integraciones/instagram/error",
    "language": "es",
    "theme": { "primaryColor": "#7c3aed", "brandName": "Acme Suite" }
  }'
# → 201 { "id": "setup_…", "url": "http://localhost:4200/connect/instagram/setup_…",
#          "status": "active", "setupStatus": "pending", "expiresAt": "…" }
```

Alias por canal equivalente: `POST /v1/instagram/setup-links` (acepta `customer`
o el viejo `tenantRef`).

- Vive **30 días**; solo hay **un link activo por (customer, canal)**: crear otro
  revoca el anterior.
- `status` es el ciclo de vida del LINK (`active|used|expired|revoked`);
  `setupStatus` es el progreso de la CONEXIÓN (`pending|processing|completed|failed`).
- `PATCH /v1/setup-links/:id` cambia redirects, tema, idioma y vencimiento;
  `POST …/revoke` lo mata.

### Paso 2 — El cliente conecta

Abre la `url`: página hospedada con tu marca y tu idioma → botón → pantalla de
permisos de Instagram → vuelta a tu `returnUrl`:

```
https://tu-app.com/integraciones/instagram/ok
  ?channels=connected&channel=instagram&connectionId=conn_…&setupLinkId=setup_…
```

Si algo falla vuelve a `failureUrl` (o a `returnUrl`) con
`?channels=failed&reason=<slug>`:

| `reason` | Qué pasó |
|---|---|
| `user_denied` | Rechazó los permisos |
| `not_professional_account` | La cuenta es personal |
| `reconnect_mismatch` | Link de reconexión, pero entró con otra cuenta |
| `account_already_connected` | Esa cuenta ya pertenece a otro customer |
| `token_exchange_failed` | Meta rechazó el canje del código |
| `instagram_auth_failed` | Error genérico del OAuth |
| `link_expired` · `already_used` | El link ya no sirve |

**Tres formas de enterarte de que conectó** (usá las tres, para lo que sirve cada una):

| Método | Para qué |
|---|---|
| Webhook `setup.completed` + `connection.updated` | Backend. Es la fuente de verdad |
| Query params del redirect | Frontend. Feedback inmediato al usuario |
| `GET /v1/setup-links/:id` | Reconciliación / polling si perdiste el webhook |

### Paso 3 — Recibir los DMs

Channels hace `POST` a tu `webhookUrl` con firma **Standard Webhooks**:

```
POST https://tu-app.com/webhooks/channels
Content-Type: application/json
webhook-id: dlv_9f2c…            # idempotencia: procesá cada id UNA vez
webhook-timestamp: 1788700000     # unix seconds
webhook-signature: v1,ZGVmZ2hp…   # base64( hmac_sha256(secret_bytes, "{id}.{ts}.{body}") )
webhook-version: v1
X-Channels-Event: message.received
```

```jsonc
{
  "id": "dlv_9f2c…",
  "type": "message.received",
  "timestamp": "2026-09-03T12:00:00.000Z",
  "version": "v1",
  "data": {
    "connection": { "id": "conn_…", "channel": "instagram", "provider": "INSTAGRAM",
                    "externalId": "17841400000000", "displayName": "@acme", "status": "ACTIVE" },
    "customer": { "id": "ten_…", "ref": "acme-123", "name": "Acme SA" },
    "contact": { "id": "ct_…", "peerId": "6789012345678901", "name": "Ana", "handle": "ana.ok" },
    "message": {
      "id": "msg_…", "direction": "inbound", "origin": "customer", "kind": "text",
      "providerMessageId": "aWdfZG…",
      "from": { "id": "6789012345678901", "name": "Ana" },
      "to": { "id": "17841400000000" },
      "text": "hola, ¿hacen envíos?",
      "media": [], "thread": null, "extra": {},
      "timestamp": "2026-09-03T11:59:58.000Z"
    },
    "window": { "state": "open", "open": true, "expiresAt": "2026-09-04T11:59:58.000Z",
                "humanAgentExpiresAt": null, "lastInboundAt": "2026-09-03T11:59:58.000Z" }
  }
}
```

#### Verificar la firma (Node, sin dependencias)

```js
const crypto = require('node:crypto');

// secret = "whsec_<base64>" — se firma con los BYTES decodificados.
function verify(secret, headers, rawBody) {
  const id = headers['webhook-id'];
  const ts = headers['webhook-timestamp'];
  const sigHeader = headers['webhook-signature'] ?? '';
  if (!id || !ts) return false;

  // Anti-replay: 5 minutos de tolerancia.
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest('base64');

  // Puede haber varias firmas separadas por espacio (rotación de secreto).
  return sigHeader.split(' ').some((part) => {
    const value = part.startsWith('v1,') ? part.slice(3) : '';
    return (
      value.length === expected.length &&
      crypto.timingSafeEqual(Buffer.from(value), Buffer.from(expected))
    );
  });
}
```

`rawBody` tiene que ser **el string exacto** que llegó: si lo pasás por
`JSON.stringify(req.body)` la firma no va a coincidir nunca.

Respondé **2xx rápido** y procesá async. `410` = no reintentar; cualquier otra
cosa se reintenta con backoff `min(2^n × 5s, 6h)` hasta 14 intentos (~3 días).
Diez fallos seguidos (o >85 % de fallos en 15 min con ≥40 entregas) pausan tu
webhook: llega `webhook.paused` y se reanuda con `POST /v1/webhook/resume`.

### Paso 4 — Responder

```bash
curl -X POST http://localhost:4200/v1/instagram/accounts/conn_abc/messages \
  -H "Authorization: Bearer $CHANNELS_KEY" -H "Content-Type: application/json" \
  -d '{ "to": "6789012345678901", "text": "¡Hola Ana! Sí, hacemos envíos a todo el país." }'
# → 202 { "id": "out_…", "status": "QUEUED" }
```

---

## 3. Catálogo de eventos

Todos llevan `data.connection` y `data.customer`.

| `type` | `data` adicional | Cuándo |
|---|---|---|
| `message.received` | `contact`, `message`, `window` | DM entrante (texto, media, story reply/mention, referral, postback) |
| `message.echo` | idem, `message.origin = business_app` | El equipo respondió desde la app de Instagram |
| `message.reaction` | `contact`, `reaction { providerMessageId, action, emoji, reaction }` | Reaccionaron a un mensaje |
| `message.read` | `contact`, `read { providerMessageId, at }` | Leyeron el DM |
| `message.postback` | `contact`, `postback { title, payload, providerMessageId }` | Quick reply, botón, ice breaker o menú persistente |
| `message.status` | `delivery { outboundMessageId, providerMessageId?, status, error? }` | Resultado de un envío tuyo |
| `comment.received` | `comment { id, providerCommentId, mediaId, parentId, from, text, kind, receivedAt }` | Comentario, mención o comentario de live |
| `conversation.window_expiring` | `contact`, `window` | ~2 h antes de cerrar la ventana |
| `conversation.window_closed` | `contact`, `window` | Se cerró |
| `connection.updated` | `change { status, previous?, reason? }` | Conectada, desconectada, `policy_enforcement`, `handover` |
| `connection.token_expiring` | `token { expiresAt, daysLeft }` | 7 días antes |
| `connection.token_expired` | `token { expiredAt }` | Hay que reconectar |
| `setup.completed` | `setupLink { id, status, setupStatus }` | El cliente terminó el flujo |
| `ping` | `{}` | `POST /v1/webhook/test` |

Filtrá lo que querés recibir por conexión:
`POST /v1/routes { connectionId, events: ["message.received", "comment.received"] }`.
Meta no permite filtrar por cuenta ni por campo; nosotros sí.

### `message.kind`

`text` · `media` · `story_reply` · `story_mention` · `referral` · `postback` ·
`deleted` · `unsupported`

`extra` según el caso:

```jsonc
{ "replyTo": "<mid citado>" }
{ "story": { "id": "…", "url": "https://cdn…", "linkStickerUrl": "https://…" } }
{ "quickReply": { "payload": "ENVIOS" } }
{ "postback": { "title": "Ver catálogo", "payload": "CATALOG", "providerMessageId": "…" } }
{ "referral": { "ref": "promo-verano", "source": "ADS", "type": "OPEN_THREAD" } }
```

`unsupported` cubre mensajes de voz, GIPHYs, shares de Reels/IGTV y media de
cuentas privadas: Instagram no nos deja verlos. Mostralo como "mensaje no
soportado" y ofrecé abrir Instagram.

---

## 4. Tipos de mensaje y límites

`POST /v1/instagram/accounts/:id/messages` (o el genérico `POST /v1/messages`
con `connectionId`).

| Campo | Qué manda | Límite de Meta |
|---|---|---|
| `text` | Texto o link | **1000 bytes UTF-8** (no caracteres) |
| `attachment { type: "image", url }` | Imagen | JPEG/PNG, **8 MB** |
| `attachment { type: "audio"\|"video", url }` | Audio / video | **25 MB**, 10 llamadas/s |
| `attachment { type: "file", url }` | PDF | **25 MB** |
| `reaction { providerMessageId, emoji, action }` | Reacción | `action`: `react` (default) \| `unreact` |
| `quickReplies [{ title, payload }]` | Texto + opciones | **13 máx.**, `title` ≤ **20 chars**. No se ven en desktop |
| `buttons [{ type, title, url\|payload }]` | Button template | texto ≤ **640 chars**, **1–3 botones** |
| `generic [{ title, subtitle, imageUrl, defaultActionUrl, buttons }]` | Carrusel | **10 elementos**, 3 botones c/u, títulos 80 chars. No en desktop |
| `action` | `mark_seen` \| `typing_on` \| `typing_off` | — |
| `humanAgent: true` | Tag HUMAN_AGENT | **solo respuestas de humano real** (§5) |
| `replyTo: "<mid>"` | Cita un mensaje del hilo | — |

La URL del adjunto la descarga **Meta**: tiene que ser pública y estable unos
minutos. No subimos bytes.

```bash
# Quick replies
curl -X POST .../accounts/conn_abc/messages -H "$AUTH" -H "$JSON" -d '{
  "to": "6789012345678901",
  "text": "¿Qué necesitás?",
  "quickReplies": [
    { "title": "Estado del envío", "payload": "TRACK" },
    { "title": "Hablar con alguien", "payload": "HUMAN" }
  ]
}'

# Carrusel
curl -X POST .../accounts/conn_abc/messages -H "$AUTH" -H "$JSON" -d '{
  "to": "6789012345678901",
  "generic": [{
    "title": "Zapatillas Runner",
    "subtitle": "$89.900 — envío gratis",
    "imageUrl": "https://cdn.acme.com/runner.jpg",
    "defaultActionUrl": "https://acme.com/runner",
    "buttons": [{ "type": "web_url", "title": "Comprar", "url": "https://acme.com/runner" }]
  }]
}'

# Reacción
curl -X POST .../accounts/conn_abc/messages -H "$AUTH" -H "$JSON" \
  -d '{ "to": "6789012345678901", "reaction": { "providerMessageId": "aWdfZG…", "emoji": "❤️" } }'
```

`text`, `attachment` y `action` responden **202** y se despachan en cola (después
llega `message.status`). `reaction`, `quickReplies`, `buttons` y `generic` se
despachan de forma **síncrona**: el 202 ya trae el estado final (`SENT`) o el
error tipado.

**No existe en Instagram:** plantillas tipo WhatsApp, broadcasts, mensajería
proactiva, mensajes de grupo, One-Time Notifications, Sponsored Messages.
No busques un workaround: no hay.

---

## 5. La ventana de mensajería

Solo podés escribirle a quien te escribió primero, y solo por un rato.

```jsonc
"window": {
  "state": "open" | "human_agent" | "closed",
  "open": true,
  "expiresAt": "2026-09-04T11:59:58.000Z",
  "humanAgentExpiresAt": null,
  "lastInboundAt": "2026-09-03T11:59:58.000Z"
}
```

| Ventana | Duración | Regla |
|---|---|---|
| **Estándar** | **24 h** desde el último mensaje del cliente | Se reinicia con cada entrante. Contenido promocional permitido **dentro** |
| **HUMAN_AGENT** | **7 días** | `humanAgent: true`. **Solo respuestas de un humano real** |
| **Private reply** | 7 días desde el comentario | 1 mensaje, y **no** abre la ventana |

Fuera de ventana: **422**

```json
{ "error": "window_expired", "detail": { "window": { "state": "closed", "expiresAt": "…" } } }
```

Consultá antes de responder:

```bash
curl .../v1/instagram/accounts/conn_abc/contacts/6789012345678901 -H "$AUTH"
# → { "contact": {...}, "window": { "state": "open", "expiresAt": "…" } }
```

### `humanAgent` — leé esto antes de usarlo

`humanAgent: true` agrega `tag: HUMAN_AGENT` y extiende la ventana a 7 días.
Meta lo aprueba **para respuestas de agentes humanos**. Aplicarlo automáticamente
a mensajes de bot es motivo de `messaging_policy_enforcement`: tu cliente pierde
la mensajería de su cuenta y tenés 7 días para corregir tras la notificación.
Atalo a una acción explícita de una persona en tu inbox, nunca a un flujo
automático. Si Meta lo aplica, te llega `connection.updated` con
`reason: "policy_enforcement"` y la conexión queda en `ERROR`.

Y no uses tags para promociones: *"Message Tags may not be used to send
promotional content"*.

---

## 6. Comentarios, menciones y private replies

El webhook `comments` cubre comentarios, **menciones** (con Instagram Login no
hay campo `mentions` aparte) y comentarios de lives. Guardamos cada uno y te lo
mandamos como `comment.received`.

```bash
# Últimos comentarios almacenados
curl ".../v1/instagram/accounts/conn_abc/comments?since=2026-09-01T00:00:00Z&limit=50" -H "$AUTH"
# → { "comments": [ { "id":"cmt_…", "providerCommentId":"1789…", "mediaId":"1780…",
#                     "from": { "id":"…", "username":"ana.ok" }, "text":"¿hacen envíos?",
#                     "kind":"comment", "hidden":false, "privateReplySentAt":null,
#                     "receivedAt":"…" } ], "nextCursor": null, "source": "channels" }

# Comentarios de un post puntual, directo de Instagram
curl ".../v1/instagram/accounts/conn_abc/comments?mediaId=1780…" -H "$AUTH"

# Responder en el hilo (público)
curl -X POST .../accounts/conn_abc/comments/1789…/reply -H "$AUTH" -H "$JSON" \
  -d '{ "text": "¡Sí! Te escribimos por privado 👇" }'

# Ocultar / mostrar
curl -X POST .../accounts/conn_abc/comments/1789…/hide   -H "$AUTH"
curl -X POST .../accounts/conn_abc/comments/1789…/unhide -H "$AUTH"

# Borrar (solo comentarios que escribió la propia cuenta)
curl -X DELETE .../accounts/conn_abc/comments/1789… -H "$AUTH"

# Abrir/cerrar comentarios de un post
curl -X POST .../accounts/conn_abc/media/1780…/comments-enabled -H "$AUTH" -H "$JSON" \
  -d '{ "enabled": false }'
```

### Private reply (comentario → DM)

Es la **única forma legal de iniciar una conversación** en Instagram.

```bash
curl -X POST .../accounts/conn_abc/comments/1789…/private-reply -H "$AUTH" -H "$JSON" \
  -d '{ "text": "¡Hola Ana! Sí, hacemos envíos. ¿A qué ciudad?" }'
```

Tres reglas, validadas **antes** de gastar el intento (Meta da uno solo):

| Regla | Error si no se cumple |
|---|---|
| Máximo **7 días** desde el comentario (en Live: solo durante la emisión) | `422 private_reply_invalid` |
| **Un solo mensaje** por comentario | `422 already_replied` |
| **No abre la ventana de 24 h** — hasta que conteste, no podés seguir | `422 window_expired` en el siguiente envío |

Rate limit de Meta: **750 private replies por hora** (posts y reels); 100/s en
comentarios de live.

Aceptamos tanto el `providerCommentId` de Meta como nuestro `cmt_…` en la URL.

---

## 7. Ice breakers y menú persistente

Ice breakers: hasta **4 preguntas por idioma**, visibles **antes** del primer
mensaje. Menú persistente: hasta **5 ítems**, sin anidar. Las respuestas de ambos
llegan como `message.postback` (y como `message.received` con `kind: "postback"`).

```bash
curl -X PUT .../accounts/conn_abc/ice-breakers -H "$AUTH" -H "$JSON" -d '{
  "iceBreakers": [
    { "locale": "es_LA", "callToActions": [
      { "question": "¿Hacen envíos?",        "payload": "ENVIOS" },
      { "question": "¿Dónde está mi pedido?", "payload": "TRACK" }
    ]},
    { "callToActions": [ { "question": "Do you ship abroad?", "payload": "SHIPPING" } ] }
  ]
}'
curl .../accounts/conn_abc/ice-breakers -H "$AUTH"
curl -X DELETE .../accounts/conn_abc/ice-breakers -H "$AUTH"

curl -X PUT .../accounts/conn_abc/persistent-menu -H "$AUTH" -H "$JSON" -d '{
  "persistentMenu": [ { "callToActions": [
    { "type": "postback", "title": "Hablar con una persona", "payload": "HUMAN" },
    { "type": "web_url",  "title": "Ver catálogo", "url": "https://acme.com" }
  ] } ]
}'
```

El menú **no se refresca en tiempo real** en conversaciones ya abiertas, y no se
puede personalizar por usuario. Es de Instagram, no nuestro.

---

## 8. Contactos y perfil

```bash
curl .../accounts/conn_abc/contacts/6789012345678901 -H "$AUTH"
# → contact { name, handle, profile { profilePic, followerCount, followsBusiness,
#             followedByBusiness, verified }, profileFetchedAt, lastInboundAt, … }
#   window  { state, open, expiresAt, humanAgentExpiresAt, lastInboundAt }
```

- El webhook **no trae nombre ni username**: solo el IGSID. Lo resolvemos con la
  User Profile API y lo cacheamos en el primer mensaje.
- Solo hay perfil **después de que el usuario mandó un DM** (o tocó un ice
  breaker / el menú). Para alguien que solo comentó, no hay datos.
- `profile.profilePic` es una URL de CDN de Meta que **expira en días**:
  re-hospedala vos o volvé a pedir el contacto (`profileFetchedAt` te dice cuándo
  se resolvió).
- El **IGSID es distinto por cada cuenta de negocio**: la misma persona tiene un
  id diferente en cada cliente tuyo.

Perfil de la cuenta conectada:

```bash
curl .../accounts/conn_abc/profile -H "$AUTH"
# → { "profile": { "igUserId": "17841…", "appScopedId": "2803…", "username": "acme",
#                  "accountType": "BUSINESS", "followersCount": 12043, "mediaCount": 318, … } }
```

---

## 9. Media

**Entrante.** Las URLs firmadas de Instagram **viven 7 días** (24 h las de
historias). Copiamos los bytes al media store apenas llega el webhook, así que
`GET /v1/media/:id` funciona después, y el `url` del evento apunta siempre a
nosotros:

```jsonc
"media": [{ "id": "med_…", "kind": "image", "mime": "image/jpeg",
            "filename": "foto.jpg", "size": 184320,
            "url": "http://localhost:4200/v1/media/med_…" }]
```

Las historias son la excepción: se guarda `extra.story.url` y el id, pero los
bytes de una story pueden desaparecer en 24 h.

**Saliente.** Pasás una URL pública; la descarga Meta.

---

## 10. Reconciliación y salud

### Reconciliación

La pérdida silenciosa de webhooks de Instagram está **confirmada** (reportes de
entregas parciales desde feb-2026, sin fix de Meta). La red de seguridad es la
Conversations API:

```bash
curl -X POST .../accounts/conn_abc/reconcile -H "$AUTH" -H "$JSON" -d '{ "limit": 20 }'
# → { "conversations": 20, "scanned": 214, "ingested": 3 }
```

Los mensajes recuperados entran al pipeline normal con `origin: "backfill"` (tu
webhook los recibe como `message.received`). Corre también de noche, automático.
Limitaciones de Meta: 2 llamadas/segundo, ~20 mensajes recientes por
conversación y **sin adjuntos** (solo texto).

### Health check

```bash
curl -X POST .../accounts/conn_abc/health -H "$AUTH"
```

```jsonc
{ "health": {
  "ok": false,
  "checks": [
    { "name": "token_valid",     "passed": true },
    { "name": "account_type",    "passed": true,  "detail": "BUSINESS" },
    { "name": "token_expiry",    "passed": true,  "detail": "2026-11-01T…" },
    { "name": "subscribed_apps", "passed": true,  "detail": "messages,messaging_postbacks,…" },
    { "name": "permissions",     "passed": true,  "detail": "instagram_business_basic,…" },
    { "name": "messages_access", "passed": false,
      "detail": "la cuenta tiene apagado Configuración → Mensajes → Herramientas conectadas → Permitir acceso a los mensajes" }
  ],
  "igUserId": "17841…", "username": "acme", "tokenExpiresAt": "…", "checkedAt": "…"
} }
```

`GET /accounts/:id` devuelve el último health guardado sin pegarle a Meta.

**"Conectó pero no me llegan DMs"** — en este orden:

1. `POST …/health` → mirá `subscribed_apps` y `messages_access`.
2. `POST …/resubscribe` (arregla el 80 % de los casos).
3. Pedile al cliente que prenda *Permitir acceso a los mensajes*.
4. `POST …/reconcile` para recuperar lo perdido mientras tanto.

---

## 11. Tokens y reconexión

El token de Instagram dura **60 días** y solo se puede renovar si tiene >24 h de
vida y **no venció**. Vencido, no hay refresh: hay que re-autorizar.

- Renovamos automáticamente al día **~45** (15 días de margen).
- 7 días antes te llega `connection.token_expiring { expiresAt, daysLeft }`.
- Si vence o Meta lo invalida (cambio de contraseña, app revocada → error `190`),
  la conexión pasa a `EXPIRED` y llega `connection.token_expired`. **No
  reintentes en loop**: mostrá "reconectar".

Reconexión de un click, acotada a esa cuenta:

```bash
curl -X POST http://localhost:4200/v1/setup-links -H "$AUTH" -H "$JSON" -d '{
  "channel": "instagram",
  "customer": { "ref": "acme-123" },
  "reconnectConnectionId": "conn_abc",
  "returnUrl": "https://tu-app.com/integraciones/instagram/ok"
}'
```

Si el cliente entra con **otra** cuenta, el flujo falla con `reconnect_mismatch`
en vez de crear una conexión nueva (y forzamos re-auth para que el navegador no
lo mande con la sesión equivocada).

Renovación manual: `POST .../accounts/conn_abc/refresh-token`.

---

## 12. Rate limits y errores

Límites de Meta, **por cuenta profesional**:

| Superficie | Límite |
|---|---|
| Send API (texto, links, reacciones, stickers) | **100 llamadas/s** |
| Send API (audio / video) | **10 llamadas/s** |
| Conversations API (reconciliación) | **2 llamadas/s** |
| Private replies (posts y reels) | **750/hora** |
| Private replies (comentarios de live) | 100 llamadas/s |
| Endpoints generales (BUC) | `4800 × impresiones` en 24 h rodantes |

Además: desde oct-2024 Meta limita **mensajes automatizados a 200/hora por
cuenta**. Si tu producto es un bot, marcá el ritmo vos.

Leemos `X-App-Usage` y `X-Business-Use-Case-Usage` en cada respuesta y los
logueamos; cuando Meta sugiere una espera, viaja en `detail.retryAfter` (segundos).

### Slugs de error

`{ "error": "<slug>", "detail": { … } }`

| Slug | HTTP | Qué hacer |
|---|---|---|
| `window_expired` | 422 | Esperá un mensaje del cliente, o usá `humanAgent` si contesta una persona |
| `messages_access_disabled` | 422 | El cliente tiene apagado *Permitir acceso a los mensajes* |
| `instagram_token_invalid` | 401 | Reconectar (setup link con `reconnectConnectionId`) |
| `private_reply_invalid` | 422 | Comentario de más de 7 días, borrado o con privacidad |
| `already_replied` | 422 | Ya mandaste la única private reply de ese comentario |
| `rate_limited` | 429 | Backoff. Con `detail.retryAfter` cuando Meta lo informa |
| `not_thread_owner` | 422 | El evento se ruteó a la cuenta equivocada |
| `thread_controlled_by_other_app` | 422 | El cliente tiene ManyChat/Chatfuel tomando el hilo |
| `text_too_long` | 422 | Máx. 1000 bytes UTF-8 |
| `too_many_quick_replies` · `quick_reply_title_too_long` · `too_many_buttons` · `too_many_elements` | 422 | Ajustá al límite |
| `connection_not_active` | 422 | La conexión está `EXPIRED`/`DISCONNECTED`/`ERROR` |
| `connection_not_found` · `contact_not_found` · `comment_not_found` | 404 | — |

Los errores `4`, `368` y `1404169` de Meta significan bloqueo por velocidad:
**insistir prolonga el bloqueo**. Pausá 5–10 min (o 24–48 h en el caso de `368`)
y volvé con rampa.

---

## 13. Cumplimiento

Esto no es letra chica: es lo que te deja adentro de la plataforma.

- **Divulgación de automatización — obligatoria.** Al inicio de la conversación,
  tras un lapso significativo, o al pasar de humano a bot. Sirve un
  *"Estás interactuando con una experiencia automatizada"*. Es **requisito legal**
  para usuarios de California y Alemania.
- **Escalada a un humano — obligatoria.** *"Apps that use the Instagram Messaging
  APIs must have an escalation path to a human agent."* Tu producto tiene que
  poder pasarle la conversación a una persona.
- **Responder en menos de 30 segundos** a cualquier input, si sos un bot.
- **Opt-in** legalmente suficiente antes de contactar a alguien.
- **Nada promocional fuera de la ventana**, y **nunca** vía message tags.
- **Borrado de datos.** Exponemos el Data Deletion Callback de Meta
  (`POST /webhooks/instagram/data-deletion`, con verificación de `signed_request`)
  y borramos contactos, mensajes, comentarios y adjuntos de ese usuario en todas
  las conexiones. El deauthorize callback deja la conexión `DISCONNECTED`.
  Si tu producto guarda copia, honrá el borrado también de tu lado.

---

## 14. Referencia de endpoints

Genéricos (cualquier canal, ver `CONTRACT.md`):

```
GET    /v1/me
POST   /v1/webhook/test · POST /v1/webhook/resume
POST   /v1/setup-links · GET /v1/setup-links/:id · PATCH · POST …/revoke
GET    /v1/connections?customer=&channel=instagram · GET /v1/connections/:id
POST   /v1/connections/:id/disconnect | /remove | /resubscribe | /health
GET    /v1/connections/:id/contacts · /contacts/:peerId · /messages
POST   /v1/messages · GET /v1/messages/:id · GET /v1/media/:id
GET    /v1/events · POST /v1/events/replay
POST   /v1/routes · DELETE /v1/routes/:connectionId
```

Instagram:

| Método | Ruta | Qué hace |
|---|---|---|
| `POST` | `/v1/instagram/setup-links` | Link hospedado (alias por canal) |
| `GET` | `/v1/instagram/accounts?customer=` | Cuentas conectadas y ruteadas a tu proyecto |
| `GET` | `/v1/instagram/accounts/:id` | Detalle + último health |
| `POST` | `/v1/instagram/accounts/:id/health` | Diagnóstico fresco contra Meta |
| `GET` | `/v1/instagram/accounts/:id/profile` | Perfil de la cuenta (username, tipo, seguidores) |
| `POST` | `/v1/instagram/accounts/:id/refresh-token` | Renueva el long-lived token |
| `POST` | `/v1/instagram/accounts/:id/resubscribe` | Re-suscribe los webhooks de la cuenta |
| `POST` | `/v1/instagram/accounts/:id/reconcile` | Recupera mensajes perdidos (Conversations API) |
| `DELETE` | `/v1/instagram/accounts/:id` | Desuscribe en Meta y borra la conexión |
| `GET` | `/v1/instagram/accounts/:id/contacts/:igsid` | Contacto + ventana |
| `POST` | `/v1/instagram/accounts/:id/messages` | Envío (texto, media, acción, reacción, quick replies, botones, carrusel) |
| `GET` | `/v1/instagram/accounts/:id/comments` | Comentarios (`?since=&limit=&cursor=&mediaId=`) |
| `POST` | `…/comments/:commentId/reply` | Responder en el hilo público |
| `POST` | `…/comments/:commentId/hide` · `/unhide` | Moderar |
| `DELETE` | `…/comments/:commentId` | Borrar (solo propios) |
| `POST` | `…/comments/:commentId/private-reply` | Comentario → DM |
| `POST` | `…/media/:mediaId/comments-enabled` | Abrir/cerrar comentarios de un post |
| `GET/PUT/DELETE` | `…/accounts/:id/ice-breakers` | Ice breakers (máx. 4 por idioma) |
| `GET/PUT/DELETE` | `…/accounts/:id/persistent-menu` | Menú persistente (máx. 5 ítems) |

Públicos (Meta ↔ Channels, sin API key):

```
GET  /webhooks/instagram                        # verificación (hub.challenge)
POST /webhooks/instagram                        # eventos (X-Hub-Signature-256)
POST /webhooks/instagram/data-deletion          # signed_request
GET  /webhooks/instagram/data-deletion/status   # seguimiento
POST /webhooks/instagram/deauthorize            # signed_request
GET  /oauth/instagram/authorize/:token · GET /oauth/instagram/callback
GET  /connect/instagram/:token                  # página hospedada (?go=1 salta al OAuth)
```

---

## 15. Walkthrough completo

```bash
AUTH="Authorization: Bearer $CHANNELS_KEY"; JSON="Content-Type: application/json"
API=http://localhost:4200

# 0) ¿Estoy bien autenticado?
curl $API/v1/me -H "$AUTH"

# 1) Link para mi cliente
curl -X POST $API/v1/setup-links -H "$AUTH" -H "$JSON" \
  -d '{"channel":"instagram","customer":{"ref":"acme-123","name":"Acme SA"},
       "returnUrl":"https://acme.app/ok","failureUrl":"https://acme.app/error","language":"es"}'
#    (el cliente abre la url y autoriza)

# 2) ¿Quedó conectada?
curl "$API/v1/instagram/accounts?customer=acme-123" -H "$AUTH"

# 3) Diagnóstico
curl -X POST $API/v1/instagram/accounts/conn_abc/health -H "$AUTH"

# 4) ¿Puedo responderle?
curl $API/v1/instagram/accounts/conn_abc/contacts/6789012345678901 -H "$AUTH"

# 5) "Escribiendo…" y respuesta
curl -X POST $API/v1/instagram/accounts/conn_abc/messages -H "$AUTH" -H "$JSON" \
  -d '{"to":"6789012345678901","action":"typing_on"}'
curl -X POST $API/v1/instagram/accounts/conn_abc/messages -H "$AUTH" -H "$JSON" \
  -d '{"to":"6789012345678901","text":"Sí, hacemos envíos 📦"}'

# 6) Con opciones
curl -X POST $API/v1/instagram/accounts/conn_abc/messages -H "$AUTH" -H "$JSON" \
  -d '{"to":"6789012345678901","text":"¿Qué necesitás?",
       "quickReplies":[{"title":"Envíos","payload":"SHIP"},{"title":"Un humano","payload":"HUMAN"}]}'

# 7) Comentario → DM
curl $API/v1/instagram/accounts/conn_abc/comments -H "$AUTH"
curl -X POST $API/v1/instagram/accounts/conn_abc/comments/1789.../private-reply \
  -H "$AUTH" -H "$JSON" -d '{"text":"¡Hola! Te cuento por acá 👋"}'

# 8) "No me llegan los DMs"
curl -X POST $API/v1/instagram/accounts/conn_abc/resubscribe -H "$AUTH"
curl -X POST $API/v1/instagram/accounts/conn_abc/reconcile   -H "$AUTH" -H "$JSON" -d '{"limit":20}'

# 9) Desconectar
curl -X DELETE $API/v1/instagram/accounts/conn_abc -H "$AUTH"
```

---

## 16. Tu propia app de Meta

Para conectar cuentas reales de Instagram necesitás una app de Meta propia.

### 16.1 Crear la app

1. [developers.facebook.com](https://developers.facebook.com/apps) → **Create App**
   → tipo **Business** (no Consumer).
2. Conectala a tu **business portfolio** y arrancá la **Business Verification**
   (1–2 semanas; los documentos son los del registro legal). Es lo primero
   porque es lo más lento.
3. Agregá el producto **Instagram → Instagram API setup with Instagram login**
   (NO "with Facebook Login": ese track exige que cada cliente tenga una página
   de Facebook vinculada).

### 16.2 OAuth

En *Instagram → API setup with Instagram login → Business login settings*:

- **Redirect URI:** `${PUBLIC_URL}/oauth/instagram/callback` — tiene que coincidir
  **carácter por carácter** con lo que manda el gateway, incluida la barra final.
- **Deauthorize callback URL:** `${PUBLIC_URL}/webhooks/instagram/deauthorize`
- **Data deletion request URL:** `${PUBLIC_URL}/webhooks/instagram/data-deletion`
  (solo HTTPS; usá el *callback*, no el *instructions URL*, si sos multi-tenant).
- Anotá **Instagram App ID** y **Instagram App Secret** (los de Instagram, no los
  de la app de Facebook).
- Scopes que pide el gateway: `instagram_business_basic`,
  `instagram_business_manage_messages`, `instagram_business_manage_comments`.
  Los nombres cortos legacy (`business_basic`, …) están **deprecados desde el
  27-ene-2025**: con ellos vas a ver 403 silenciosos.

### 16.3 Webhook

En *Instagram → Webhooks*:

- **Callback URL:** `${PUBLIC_URL}/webhooks/instagram`
- **Verify token:** el mismo valor que `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`.
- **Campos a suscribir:** `messages`, `messaging_postbacks`, `messaging_seen`,
  `message_reactions`, `messaging_referral`, `comments`.
  **NO** marques `message_echoes` en el flujo de suscripción por cuenta: en esta
  API los echoes vienen dentro de `messages` con `is_echo: true`, y la llamada de
  suscripción es atómica — un nombre inválido deja la cuenta suscrita a **nada**.
  Ojo con la inconsistencia de la doc de Meta: la guía de *Send Messages* los
  lista como `messaging_reactions`/`messaging_referrals` (plural); los válidos
  son los de la **referencia de webhooks** (singular).
- El toggle gris que dice "Unsubscribe" significa **inactivo**. Azul = activo.
  El label no indica el estado.
- La app tiene que estar en **Live** para recibir eventos de producción.
  `comments` y `live_comments` requieren **Advanced Access**, y la cuenta del
  cliente tiene que ser **pública**.

### 16.4 Variables de entorno

```bash
INSTAGRAM_APP_ID=...
INSTAGRAM_APP_SECRET=...
INSTAGRAM_WEBHOOK_VERIFY_TOKEN=<cadena larga que elegís vos>
INSTAGRAM_REDIRECT_URI=https://tu-dominio/oauth/instagram/callback   # opcional
PUBLIC_URL=https://tu-dominio
FAKE_PROVIDERS=1   # solo desarrollo: recorre el onboarding sin cuenta real
```

### 16.5 Testers y App Review

1. *App roles → Roles → Add People → **Instagram Tester*** → usuario de IG. Queda
   **Pending** hasta que el tester acepte en instagram.com
   (*Perfil → Editar perfil → Apps and Websites → Tester Invites → Accept*).
2. Con Standard Access **ambos lados** de la conversación necesitan rol en la app.
   La cuenta tester tiene que ser **Professional y pública**.
3. Hacé al menos **una llamada exitosa por permiso** antes de enviar.
4. Screencast **en inglés con subtítulos**: consentimiento → concesión de
   permisos → DM entrante → respuesta por API.
5. Enviá `instagram_business_basic` + `instagram_business_manage_messages` +
   `instagram_business_manage_comments` + **Human Agent** en una sola submission
   coherente (~20 días). En las notas, decí explícitamente que hay **escalada a
   un agente humano** y **divulgación de automatización**: son requisitos de
   política, y decirlo acelera.
6. **Data Use Checkup** anual, obligatorio para seguir en Live. Si te seleccionan
   para el **Data Protection Assessment**, tenés 60 días.

**Riesgo a tener presente:** si Meta revoca la app, **todos** tus clientes pierden
acceso a la vez. Tené un plan de degradación.
