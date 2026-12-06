<p align="center">
  <img src="docs/assets/banner.webp" alt="Kommo OpenAPI — An open-source library for Kommo CRM" width="100%">
</p>

# Kommo OpenAPI

An **open-source** library and server for sending and receiving chat messages in **Kommo CRM**, across every messaging channel connected to your account.

Kommo has no public, free endpoint for messaging a customer from outside the CRM. Its official Chats API requires you to register your own channel. Kommo OpenAPI instead uses the same endpoints and WebSockets as the Kommo web app, signed in as a regular user, so it can:

- **Receive** customer messages in real time.
- **Send** text messages to any existing conversation.
- Show and detect the **typing…** indicator.
- Get **delivery** confirmations.
- Read a conversation's **history**.

> ⚠️ **Unofficial project.** It is not affiliated with Kommo. It relies on internal endpoints that may change without notice. Use it with your own account and follow the terms of service of Kommo and of every connected channel.

## Status

| Feature | Status |
|---|---|
| Protocol documented (send, receive, typing, delivery, sign-in) | ✅ Captured from real traffic. See [docs/protocol.md](docs/protocol.md) |
| Instances with their own session (embedded browser + remote sign-in) | 🧪 First version |
| Send text · history · typing | ✅ Tested against a real account |
| Live events (SSE + global and per-instance webhooks) | 🧪 First version |
| Admin panel (`/manager`): first-run setup, admin login, per-instance API keys and webhooks | 🧪 First version |
| Built-in API docs with an endpoint tester (panel → *Documentation*) | 🧪 First version |
| Docker image (Easypanel, Coolify, Dokploy, CapRover, Portainer, Komodo) | 🧪 First version |
| Attachments (images, audio, documents) | ⏳ Not captured yet |

## How it works

The server manages **instances**:

1. **One instance = one Chromium browser.** It runs headless and keeps its own profile in `data/instances/<name>/`. That profile holds the Kommo session, and the browser keeps it refreshed.
2. **Remote sign-in.** `POST /instances/:name/login` returns a **single-use link** valid for 15 minutes.
   - The page shows **only Kommo's sign-in form** (email, password and buttons), streamed live from the instance browser; your clicks and keystrokes are forwarded to it. The rest of kommo.com (menus, banners, chat widget) is hidden by `src/login-skin.js`, and the stream is cropped to the form.
   - Every step is the real Kommo form, so the view follows it: account selection, 2FA code, password recovery. If a reCAPTCHA challenge or an external page (e.g. Google) appears, the full browser view is shown instead.
   - Email and password, reCAPTCHA, 2FA codes and "Continue with Google" all work exactly as in a normal browser.
   - The server **never** stores your password, only the browser profile, like any browser.

   <p align="center"><img src="docs/assets/screenshots/sign-in.png" alt="Remote sign-in page showing only the Kommo sign-in form" width="560"></p>
   <p align="center"><sub>The remote sign-in page: only Kommo's form, streamed from the instance browser.</sub></p>

3. **Connected.** As soon as the browser reaches `https://<account>.kommo.com`, the instance:
   - requests a chat token (`/ajax/v1/chats/session`);
   - opens both real-time WebSockets;
   - is ready to send and receive.
4. **Restarts.** Saved instances come back on their own when the server restarts. If a session expires, the instance switches to `login_required` and you just request a new link.

```
 POST /instances/:name/login ──► link ──► remote page (live screen + clicks/keys)
                                                │
                     instance Chromium ◄────────┘  (profile = Kommo session)
                                │ cookies
       ┌────────────────────────┼──────────────────────────────┐
       ▼                        ▼                              ▼
 <account>.kommo.com     amojo.kommo.com (X-Auth-Token)    WebSockets ws.kommo.com / wsjo
 /api/v4/talks, session  send · history · typing           new message · typing · delivery
```

Every endpoint and event is documented in **[docs/protocol.md](docs/protocol.md)**. That document is currently in Spanish.

## Deploy with Docker

The image includes Node.js and Chromium. Mount a volume on **`/app/data`** and start it:

```bash
docker compose up -d --build
docker compose logs kommo-openapi    # shows the one-time setup code
```

Then open `/manager` and finish the [first-run setup](#first-run-setup).

Step-by-step guides for **Easypanel**, Coolify, Dokploy, CapRover, Portainer and Komodo are in **[docs/deploy.md](docs/deploy.md)**.

## Installation (without Docker)

```bash
npm install
npx playwright install chromium          # on Linux: npx playwright install --with-deps chromium
cp .env.example .env                     # optional: PUBLIC_URL, WEBHOOK_URL…
npm start                                # http://localhost:3790 — prints the setup code
```

To open each instance's browser, the server tries, in order: `BROWSER_CHANNEL`, Chromium, Google Chrome, Microsoft Edge, and Playwright's headless Chromium. It uses the first one that launches on the machine.

## First-run setup

A fresh server has no administrator. The first time it starts, it prints a **setup code** in its logs:

```
  ╭──────────────────────────────────────────────────────────────╮
  │  Kommo OpenAPI todavía no está configurado.                  │
  │  Abre /manager y usa este código de instalación:             │
  │      7F3A9C21                                                │
  ╰──────────────────────────────────────────────────────────────╯
```

Open **`/manager`** and the setup wizard asks for:

1. the **setup code** from the logs (so nobody else can claim a freshly deployed server). Set `SETUP_TOKEN` to choose it yourself;
2. the **admin username** and **password** (at least 10 characters).

<p align="center"><img src="docs/assets/screenshots/setup.png" alt="First-run setup wizard" width="720"></p>

When you finish, the panel shows the **global API key** (`kog_…`) once. You can see and regenerate it later in **Settings**. The account is stored in `data/admin.json`, with the password hashed (scrypt). To reset the server's admin account, stop it, delete that file and start it again.

## Admin panel

Open **`/manager`** (e.g. `http://localhost:3790/manager`) and sign in with your admin username and password. Panel sessions use an HttpOnly cookie and last 12 hours. You can also sign in with an instance key to manage only that instance.

The panel interface is currently in Spanish.

### Instances

The home screen lists every instance with its live status. **Nueva instancia** creates one; **Conectar** opens the remote sign-in page in the same tab and brings you back here once the account is connected.

<p align="center"><img src="docs/assets/screenshots/instances.png" alt="Instances list"></p>

Each instance has its own page, styled like a Kommo lead card, with five tabs:

- **Principal:** status, connected Kommo account, and actions: connect (remote sign-in), sign out of Kommo, delete the instance.
- **API key:** each instance gets its own key (`kop_…`). Show, copy and regenerate it from here.
- **Webhook:** see below.
- **Registros:** the last 100 webhook deliveries, with status and timing.
- **Endpoints:** ready-to-copy `curl` examples for the instance.

<p align="center"><img src="docs/assets/screenshots/instance.png" alt="Instance details"></p>

### Webhooks

Enable the webhook, set the URL and pick the events to send. You can also send each event to its own URL (`<url>/<event>`), sign every delivery with an HMAC secret, and add extra headers. A **Send test** button is included.

<p align="center"><img src="docs/assets/screenshots/webhook.png" alt="Webhook settings"></p>

### Documentation and endpoint tester

**Docs** lists every endpoint with its description and a built-in **tester**: pick the instance, fill in the parameters and the JSON body, and send the request with your panel session or any API key. You get the status, timing and response. Live events (SSE) stream in the tester until you stop them, and every request can be copied as `curl`.

<p align="center"><img src="docs/assets/screenshots/docs-tester.png" alt="API documentation with the endpoint tester"></p>

### Settings

Show, copy and regenerate the global API key, and change the admin password (this signs out every panel session).

<p align="center"><img src="docs/assets/screenshots/settings.png" alt="Settings" width="720"></p>

## API keys

| Key | Where it comes from | Access |
|---|---|---|
| **Global** (`kog_…`) | Created by the first-run setup (panel → *Settings*) | Everything: create and delete instances, regenerate keys, all instances |
| **Env key** (optional) | `API_KEY` in `.env` | Same as the global key. Useful for automated deploys; it cannot be changed from the panel |
| **Instance** (`kop_…`) | Created with the instance (panel → *API key*, or `GET /instances/:name/apikey`) | Only `/instances/<that-instance>/…`: send, history, events, webhook, sign-in |

Send the key as `Authorization: Bearer <key>` **or** `apikey: <key>`.

## Usage

Every route except `/health`, `/manager`, `/setup*`, `/auth/*` and the sign-in page requires an API key (see above). In the examples, `$API_KEY` is your global key (`kog_…`, from *Settings*).

### 1. Create an instance and sign in

```bash
curl -X POST http://localhost:3790/instances \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -d '{"name": "sales"}'
# → { "name": "sales", "status": "login_required", "login": { "url": "http://localhost:3790/login/…", "expiresInSeconds": 900 } }
```

Open `login.url` and sign in with the Kommo form, as shown in [How it works](#how-it-works). You can also do this from the panel with **Conectar**.

Open `login.url` in your browser and sign in to Kommo. When you are done, the page shows **✅ Sesión iniciada** (session started) and the instance switches to `connected`.

### 2. Send a message

```bash
curl -X POST http://localhost:3790/instances/sales/messages \
  -H "Authorization: Bearer $API_KEY" -H "Content-Type: application/json" \
  -d '{"talk_id": 42, "text": "Hello from Kommo OpenAPI"}'
```

`talk_id` is the conversation number shown in Kommo URLs (`/chats/42/…`). You can pass `chat_id` (UUID) instead.

### 3. Receive messages

- **SSE:** `GET /instances/sales/events` streams `message`, `sent`, `typing`, `delivery`, `talk` and `instance`.
- **Webhooks:** configure one per instance in the panel or with `PUT /instances/:name/webhook`. Each event is sent as `POST {"instance","event","data","at"}`. With a secret set, the request carries `X-Kommo-OpenAPI-Signature: sha256=<HMAC-SHA256(secret, body)>`. `WEBHOOK_URL` in `.env` adds a global webhook that receives every instance's events.

```bash
curl -X PUT http://localhost:3790/instances/sales/webhook   -H "apikey: $INSTANCE_KEY" -H "Content-Type: application/json"   -d '{"enabled": true, "url": "https://example.com/kommo", "events": ["message", "delivery"], "secret": "my-secret"}'
```

### Events

| Event | When | Main fields |
|---|---|---|
| `message` | A customer writes | `id`, `chatId`, `talkId`, `text`, `type`, `media`, `from { name, phone, origin }`, `entity` |
| `sent` | A message is sent from Kommo (API or web) | Same as `message`, with `direction: "out"` |
| `typing` | Someone is typing in a chat | `chatId`, `talkId`, `user { name, origin }`, `expiresAt` |
| `delivery` | Delivery status changes | `id`, `chatId`, `status` (`1` = delivered), `error` |
| `talk` | A conversation changes (new message, read…) | `talkId`, `chatId`, `contactName`, `lastMessage { text, fromClient }` |
| `instance` | Instance status changes | `name`, `status`, `subdomain` |

Example `message` webhook payload:

```json
{
  "instance": "sales",
  "event": "message",
  "at": 1796564928000,
  "data": {
    "id": "11111111-2222-4333-8444-555555555555",
    "chatId": "{chat_id}",
    "talkId": 42,
    "direction": "in",
    "type": "text",
    "text": "Hi, do you have availability tomorrow?",
    "from": { "name": "Customer", "origin": "{origin}", "phone": "+00XXXXXXXXXX" },
    "entity": { "type": "leads", "id": 3000001 },
    "source": "{origin}"
  }
}
```

## Configuration (`.env`)

| Variable | Default | Description |
|---|---|---|
| `SETUP_TOKEN` | random | Setup code for the first-run wizard. If empty, a random one is printed in the logs |
| `API_KEY` | — | Optional extra global API key (at least 16 characters) |
| `PORT` | `3790` | HTTP port |
| `PUBLIC_URL` | auto | Public URL for sign-in links. If empty, taken from the proxy's `X-Forwarded-*` headers. Use HTTPS in production |
| `DATA_DIR` | `./data/instances` | Instance profiles (sessions) |
| `WEBHOOK_URL` | — | Global webhook: receives one `POST` per event from every instance |
| `BROWSER_CHANNEL` | auto | `chromium`, `chrome` or `msedge` |
| `HEADLESS` | `true` | `false` shows the browser window, for debugging |
| `CAPTURE_AUTH` | `false` | Saves the sign-in flow to `captures/`, with secrets stripped, for documentation |

## API

| Method | Route | Description |
|---|---|---|
| `GET` | `/health` | Liveness check (no key needed) |
| `GET` | `/manager` | Admin panel (no key needed to load; it asks you to sign in) |
| `GET` | `/setup/status` | `{ configured }` — whether the first-run setup is done (no key needed) |
| `POST` | `/setup` | First-run setup: `{ code, username, password }`. Returns the global `apiKey`. Only works once |
| `POST` | `/auth/login` | Panel sign-in: `{ username, password }`. Sets the session cookie |
| `POST` | `/auth/logout` | Ends the panel session |
| `GET` | `/whoami` | Which credential you are using: `{ admin, instance, via, user }` |
| `GET` | `/settings` | Admin username and global API key (admin only) |
| `POST` | `/settings/apikey` | Regenerate the global API key (admin only) |
| `GET` | `/instances` | List instances |
| `POST` | `/instances` | Create and start an instance (global key only). Body: `{ "name" }`. Returns its `apiKey` and a sign-in link if needed |
| `GET` | `/instances/:name` | Status: `starting`, `login_required`, `connecting`, `connected`, `error`, `stopped` |
| `POST` | `/instances/:name/login` | New remote sign-in link (15 min, single use) |
| `POST` | `/instances/:name/logout` | Sign the instance out of Kommo |
| `DELETE` | `/instances/:name` | Delete the instance and its profile (global key only) |
| `POST` | `/instances/:name/messages` | Send text. Body: `{ talk_id }` or `{ chat_id }`, plus `text` |
| `POST` | `/instances/:name/typing` | Show "typing…". Body: `{ talk_id }` |
| `GET` | `/instances/:name/chats/:chatId/messages?limit=20` | Conversation history |
| `GET` | `/instances/:name/talks/:talkId` | Conversation details (chat, contact, lead) |
| `GET` | `/instances/:name/events` | Live events (Server-Sent Events) |
| `GET` | `/instances/:name/apikey` | The instance's API key |
| `POST` | `/instances/:name/apikey` | Regenerate the instance's key (global key only) |
| `GET` | `/instances/:name/webhook` | Webhook settings and available events |
| `PUT` | `/instances/:name/webhook` | Update webhook: `{ enabled, url, events[], byEvents, secret, headers{} }` |
| `POST` | `/instances/:name/webhook/test` | Send a `test` event to the webhook |
| `GET` | `/instances/:name/webhook/logs` | Last 100 webhook deliveries |

### As a library, without the server

```js
const { KommoClient } = require('./src');

// cookie: a string, or an async function returning it (e.g. from your own browser/Playwright)
const kommo = new KommoClient({ subdomain: 'myaccount', cookie: async () => myCookie });
await kommo.connect();
kommo.on('message', (m) => console.log(`${m.from.name}: ${m.text}`));
await kommo.sendText({ talkId: 42, text: 'Hello 👋' });
```

## Examples

- [`examples/webhook-receiver.js`](examples/webhook-receiver.js): receives events over a webhook and replies automatically.
- [`examples/library.js`](examples/library.js): uses `KommoClient` without the server.

## Security

Read [SECURITY.md](SECURITY.md). In short:

- Session cookies and the browser profile (`data/`) are as sensitive as your Kommo session. Protect them like a password.
- In production, serve the server over **HTTPS** (`PUBLIC_URL=https://…`). The sign-in page streams what you type.
- Complete the first-run setup right after deploying: until then, anyone who can read the logs can create the admin.
- The admin password is hashed with scrypt; panel sign-in is rate-limited. Sign-in links expire after 15 minutes. API keys are compared in constant time.

## Project structure

```
Kommo OpenAPI/
├─ docs/
│  ├─ protocol.md        # Kommo protocol: endpoints, WebSockets and events
│  ├─ deploy.md          # Docker deployment guides (Easypanel, Coolify, Dokploy…)
│  └─ assets/banner.webp
├─ src/
│  ├─ index.js           # exports KommoClient
│  ├─ client.js          # chat token, send, history, typing
│  ├─ realtime.js        # WebSockets: rtm (ws.kommo.com) and amojo (wsjo.kommo.com)
│  ├─ sessions.js        # instances: one browser per instance, session, remote view
│  ├─ login-skin.js      # shows only Kommo's sign-in form in the remote view
│  ├─ server.js          # HTTP API + SSE + webhooks + remote sign-in + panel
│  ├─ admin.js           # first-run setup, admin account, panel sessions, global key
│  ├─ webhooks.js        # per-instance config: API key, webhook, delivery log
│  └─ public/
│     ├─ manager.html    # admin panel (/manager)
│     └─ login.html      # remote sign-in page
├─ examples/             # webhook and library usage
├─ scripts/
│  └─ check-secrets.js   # npm run check:secrets: scans for sensitive data before publishing
├─ data/                 # admin.json + instance profiles (git-ignored)
├─ captures/             # raw traffic captures (git-ignored)
├─ Dockerfile · docker-compose.yml · captain-definition
├─ CONTRIBUTING.md · SECURITY.md · LICENSE
└─ .env.example
```

## Contributing

Contributions are welcome, especially captures of the protocol parts still missing. Read [CONTRIBUTING.md](CONTRIBUTING.md) and run `npm run check:secrets` before opening a PR.

## License

[MIT](LICENSE)
