# Protocolo de chats de Kommo

Este documento sale de capturar el tráfico real de la web de Kommo (diciembre 2026, `stand=v16`) al:

1. recibir el mensaje de un cliente por un canal de mensajería conectado a Kommo;
2. escribir una respuesta, que genera el evento de escribiendo;
3. enviar esa respuesta y recibir la confirmación de entrega.

Los identificadores se han sustituido por marcadores:

| Marcador | Significado | Dónde se obtiene |
|---|---|---|
| `{subdomain}` | Subdominio de la cuenta (`micuenta.kommo.com`) | — |
| `{account_id}` | ID numérico de la cuenta | `GET /api/v4/account` → `id` |
| `{amojo_account}` | UUID de la cuenta en amojo (servidor de chats) | `GET /api/v4/account?with=amojo_id` → `amojo_id` |
| `{amojo_user}` | UUID del usuario de Kommo en amojo | `AMOCRM.constant('user').amojo_id` / respuesta de la sesión |
| `{user_id}` | ID numérico del usuario de Kommo | `GET /api/v4/account` → `current_user_id` |
| `{chat_id}` | UUID de la conversación en amojo | `GET /api/v4/talks/{talk_id}` → `chat_id` |
| `{talk_id}` | ID numérico de la conversación en el CRM (aparece en `/chats/{talk_id}/…`) | eventos `inbox:talks` |
| `{recipient_id}` | UUID del cliente en amojo | historial del chat → `author.id` del cliente |

---

## 0. Inicio de sesión (capturado el 2026-12-06)

El flujo de la página `https://www.kommo.com/es/login/`:

```http
POST https://www.kommo.com/oauth2/authorize
Accept: application/json
Content-Type: application/json

{
  "username": "u***@dominio.com",
  "password": "…",
  "csrf_token": "…",                 // del formulario de la página de acceso
  "temporary_auth": "N",
  "g-recaptcha-response": "…"        // reCAPTCHA obligatorio
}
```

Respuesta `200`:

```json
{ "token_type": "…", "expires_in": 2400, "server_time": 1796566630, "access_token": "…", "refresh_token": "…" }
```

Además crea estas cookies en `.kommo.com`, válidas para todas las cuentas y para `ws.kommo.com`:
- `session_id`
- `access_token`
- `refresh_token`
- `access_token_expires_at`

Después la página navega a `https://{subdomain}.kommo.com/`, que redirige (302) a la última sección visitada (`/chats/`) y crea cookies propias de la cuenta, como `user_lang` y `LAST_PLACE*`.

Puntos a tener en cuenta:

- **reCAPTCHA es obligatorio**, y si la cuenta tiene 2FA también se pide `POST /oauth2/otp`. Por eso el inicio de sesión no se puede automatizar con HTTP. Kommo OpenAPI lo resuelve con un navegador por instancia y una persona que entra por la vista remota.
- **El `access_token` dura 40 minutos** (`expires_in: 2400`). La web lo renueva sola con `refresh_token` mientras está abierta. Por eso cada instancia deja una pestaña en la cuenta y la recarga cada 20 minutos.
- Si la cuenta usa **2FA**, el formulario muestra el paso MFA (`/oauth2/otp`, reenvío con `/oauth2/otp/resend_code`) y se completa igual desde la vista remota.
- Otros métodos de acceso: llave de acceso (`/oauth2/passkey/authentication/options`), Google (`/v3/account/connect/google/start`) y Facebook (`/v3/account/connect/fb/start`).

## 1. Autenticación

Hay dos niveles:

1. **Cookie de sesión del CRM.** La web la usa para `https://{subdomain}.kommo.com/*` y para el WebSocket `ws.kommo.com`. Se obtiene al iniciar sesión en la web.
2. **Token de amojo** (`X-Auth-Token`). Lo exigen `amojo.kommo.com` y `wsjo.kommo.com`. Se crea con la cookie:

```http
POST https://{subdomain}.kommo.com/ajax/v1/chats/session
X-Requested-With: XMLHttpRequest
Content-Type: application/x-www-form-urlencoded

request[chats][session][action]=create
```

```json
{
  "response": {
    "chats": {
      "session": {
        "access_token": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
        "refresh_token": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
        "expired_at": 1796568954,
        "created_at": 1796565354,
        "type": "...",
        "user":    { "...": "..." },
        "account": { "...": "..." }
      }
    }
  }
}
```

- El token dura unos **60 minutos** (`expired_at`). Al caducar se crea otro con la misma petición.
- La web lo guarda en `localStorage.amojo_token` como `{ token, refreshToken, expiredAt, user }`.

---

## 2. Recibir mensajes en tiempo real

### 2.1 WebSocket del CRM: `wss://ws.kommo.com/{subdomain}/v2/rtm`

Se autentica con la cookie de sesión. Los mensajes del cliente son **arrays JSON**; los del servidor, **objetos JSON**.

**Suscripciones** que hace la web al conectar:

```json
[{"uid":"1","method":"subscribe","params":{"channel":"inbox:talks:{account_id}"}}]
[{"uid":"2","method":"subscribe","params":{"channel":"system:state:{account_id}"}}]
```

El servidor también suscribe solo, sin que se pida, a `notifications:{account_id}:{user_id}` y a `activity:{account_id}`. Al abrir una ficha, la web añade `lead:card:{lead_id}` y `contact:card:{contact_id}`.

**Latido.** Cada ~5 s la web envía lo siguiente y el servidor responde con el mismo `uid`:

```json
[{"uid":"14","method":"activity"}]
```

#### Evento: mensaje nuevo de un cliente (`inbox:talks`)

Llega **en el mismo segundo** en que el cliente escribe:

```json
{
  "method": "message",
  "body": {
    "channel": "inbox:talks:{account_id}",
    "payload": {
      "id": "0f3c9a1e5b7d2c4a6e8f0b1d3c5e7a9b2d4f6a8c",
      "type": 127,
      "created_at": "2026-12-06 13:48:48",
      "model": {
        "id": 42,                                   // {talk_id}
        "is_read": false,
        "status": "opened",
        "type": "incoming",
        "chat_id": "{chat_id}",
        "chat_source": "{origin}",                    // código del canal de mensajería
        "source_id": 1001,
        "contact_id": 2000001,
        "contact": { "id": 2000001, "name": "Cliente" },
        "entity": { "type": "leads", "id": 3000001, "pipeline_id": 4000001, "status_id": 5000001 },
        "last_message": {
          "text": "Hola, ¿tienen disponibilidad mañana?",
          "id": null,                                 // null = lo escribió el CLIENTE
          "author": "Cliente",
          "last_message_at": 1796564927,
          "last_message_at_msec": 1796564927.1118
        },
        "first_unanswered_message_at": 1796564798
      }
    }
  }
}
```

Cómo distinguir quién escribió:

| `last_message.id` | Autor |
|---|---|
| `null` | El **cliente** (mensaje entrante) |
| `{user_id}` (número) | Un **usuario de Kommo** (respuesta saliente) |

Otros detalles:

- `model.type` vale `"incoming"` en ambos casos, así que no sirve para saber quién escribió.
- `payload.type` cambia: `125` y `127` llegan en distintas actualizaciones de la misma conversación.
- Un mismo mensaje puede llegar **varias veces**. Para deduplicar, usa `talk_id` + `last_message_at_msec`.

#### Evento: aviso al usuario (`notifications`)

Llega junto al anterior. Trae el contador de no leídos y un texto ya formateado:

```json
{
  "method": "message",
  "body": {
    "channel": "notifications:{account_id}:{user_id}",
    "payload": {
      "action": "update",
      "badge": 2,
      "notifications": [{
        "entity": { "type": "lead", "id": "3000001" },
        "linked_entity": { "type": "chat", "id": "{chat_id}" },
        "is_read": false,
        "chat_source": "{channel}",
        "body": {
          "title": "Lead #3000001",
          "rows": [{ "style": "default", "text": "Cliente: Hola, ¿tienen disponibilidad mañana?" }],
          "actions": { "click": { "lead": 3000001, "talk_id": 42 } }
        }
      }]
    }
  }
}
```

Cuando el usuario lee el chat llega `"action": "read"` con los `ids` de las notificaciones.

### 2.2 WebSocket de amojo: `wss://wsjo.kommo.com/ws?k=…`

La URL, que lleva un JWT en `k`, se pide así:

```http
POST https://wsjo.kommo.com/rtm.start/{amojo_account}?stand=v16
X-Auth-Token: {access_token}
```

```json
{ "ok": true, "url": "wss://wsjo.kommo.com/ws?k=eyJ…" }
```

Al conectar, la web envía `{"action":"SET_LANG","data":{"lang":"es"}}`. Al abrir un chat envía:

```json
{"action":"CHAT_ENTER","data":[{"chat_id":"{chat_id}","token":"eyJ… (JWT del chat)"}]}
```

En ese momento la web también:

- marca el chat como leído con `POST https://amojo.kommo.com/v2/read?stand=v16` (form: `chat_id[]`, `group_id[]`, `timestamp`);
- y con `POST /v3/inbox/read`, cuyo body es `{"entity_id":"3000001","entity_type":"lead"}`.

Por este socket llegan los eventos de la conversación: `typing`, `message_created` y `message_delivery_status_changed` (abajo).

---

## 3. Escribiendo…

### 3.1 Emitir "escribiendo" (usuario de Kommo)

Mientras el usuario teclea, la web envía esto **cada ~5 s**:

```http
POST https://amojo.kommo.com/v2/typing?stand=v16
X-Auth-Token: {access_token}
Content-Type: application/json

{"chats":[{"chat_id":"{chat_id}","dialog_id":42}]}
```

`dialog_id` es el `{talk_id}`. La respuesta es `200` con cuerpo vacío.

### 3.2 Evento "escribiendo" (socket amojo)

```json
{
  "type": "typing",
  "data": {
    "chat_id": "{chat_id}",
    "dialog_id": 42,
    "user_id": "{amojo_user}",
    "expired_at": "2026-12-06T13:56:56.823610783Z",
    "user": { "id": "{amojo_user}", "name": "Agente", "origin": "amocrm", "bot": false }
  }
}
```

El indicador caduca en `expired_at`, unos 5 s después. Si se sigue escribiendo, llega otro evento.

---

## 4. Enviar un mensaje

```http
POST https://amojo.kommo.com/v1/chats/{amojo_account}/{chat_id}/messages?with_video=true&stand=v16
X-Auth-Token: {access_token}
Content-Type: application/json
```

```json
{
  "silent": false,
  "priority": "low",
  "crm_entity": { "id": 3000001, "type": 2 },
  "persona_name": "Agente",
  "persona_avatar": "https://images.kommo.com/frontend/images/interface/avatars/-1.jpeg",
  "text": "¡Hola! Sí, tenemos disponibilidad a las 10:00.",
  "recipient_id": "{recipient_id}",
  "group_id": null,
  "crm_dialog_id": 42,
  "crm_contact_id": 2000001,
  "crm_account_id": 12345678,
  "skip_link_shortener": true,
  "set_personalization": false
}
```

Notas sobre los campos:

- `crm_entity.type`: `2` = lead, `1` = contacto.
- `persona_name` y `persona_avatar`: nombre y avatar del agente que verá el cliente.
- `recipient_id`: el cliente en amojo. Se obtiene del historial: el `author.id` de un mensaje del cliente, o el `recipient.id` de uno nuestro.

**Respuesta `200`.** Es el mensaje creado, con el mismo formato que el historial:

```json
{
  "id": "11111111-2222-4333-8444-555555555555",
  "chat_id": "{chat_id}",
  "dialog": { "id": 42, "opened": true, "category": "main" },
  "text": "¡Hola! Sí, tenemos disponibilidad a las 10:00.",
  "message": { "type": "text", "text": "¡Hola! Sí, tenemos disponibilidad a las 10:00.", "media": "", "media_file_name": "", "media_duration": 0 },
  "author":    { "id": "{amojo_user}", "name": "Agente", "origin": "amocrm" },
  "recipient": { "id": "{recipient_id}", "name": "Cliente", "origin": "{origin}",
                 "origin_profile": "{\"id\":\"52XXXXXXXXXX\",\"name\":\"Cliente\",\"profile\":{\"phone\":\"+52XXXXXXXXXX\"}}" },
  "created_at": 1796565420,
  "msec_created_at": 1796565420405,
  "delivery_status": 0,
  "error_code": 0,
  "can_be_replied": true,
  "chat_enabled": true
}
```

### 4.1 Eventos tras enviar

| ms aprox. | Socket | Evento |
|---|---|---|
| +280 | amojo | `{"type":"message_created","data":{"message":{…mismo objeto que la respuesta…}}}` |
| +350 | rtm | `notifications` → `action: "update"`, fila `"Tú: <texto>"` |
| +380 | rtm | `inbox:talks` → `last_message.id = {user_id}`, `is_read: true` |
| +1600 | amojo | `message_delivery_status_changed` (abajo) |

```json
{
  "type": "message_delivery_status_changed",
  "data": {
    "id": "11111111-2222-4333-8444-555555555555",
    "chat_id": "{chat_id}",
    "delivery_status": 1,
    "error_code": 0,
    "error": { "code": 0, "description": "" }
  }
}
```

`delivery_status`: `0` = enviado al servidor, `1` = entregado al canal. Los valores mayores, para leído o error, aún no están capturados.

---

## 5. Historial de una conversación

```http
GET https://amojo.kommo.com/v1/chats/{amojo_account}/{chat_id}/messages?with_video=true&stand=v16&limit=20
X-Auth-Token: {access_token}
```

Devuelve un **array** de mensajes, del más reciente al más antiguo, con el mismo formato de la sección 4.

- Mensaje del cliente: `author.origin` es el canal (`{origin}`…).
- Mensaje del CRM: `author.origin` es `"amocrm"`.

---

## 6. Datos de la conversación (API v4 con cookie)

```http
GET https://{subdomain}.kommo.com/api/v4/talks/{talk_id}
```

```json
{
  "talk_id": 42, "chat_id": "{chat_id}", "contact_id": 2000001,
  "entity_id": 3000001, "entity_type": "lead",
  "origin": "{origin}", "source_id": 1001,
  "is_read": true, "status": "in_work", "account_id": 12345678
}
```

---

## Pendiente de capturar

- [ ] Envío de adjuntos (imagen, audio, documento): `amojo /v1/chats/…/messages` con `media`, más la subida previa.
- [ ] `delivery_status` de **leído** y de **error**.
- [ ] Evento `message_created` de un mensaje **entrante** por el socket amojo (con el chat abierto, tras `CHAT_ENTER`).
- [ ] Origen del JWT de chat que se envía en `CHAT_ENTER`.
- [ ] Mensajes con plantilla (canales que exigen plantillas fuera de la ventana de conversación).
