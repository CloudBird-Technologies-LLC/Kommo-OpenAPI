# Deploying with Docker

Kommo OpenAPI ships as one Docker image. It is based on `mcr.microsoft.com/playwright`, so Chromium and all its system libraries are already inside. Everything that must survive a restart lives in **one volume: `/app/data`**:
- the admin account and the global API key (`admin.json`);
- the browser profile of each instance, which holds its Kommo session;
- each instance's API key;
- each instance's webhook settings.

## What every platform needs

| Setting | Value |
|---|---|
| Build | `Dockerfile` at the repository root |
| Container port | `3790` |
| Persistent volume | `/app/data` (**required**, or every instance has to sign in again after each deploy) |
| Env: `SETUP_TOKEN` | Optional. Your own setup code for the first-run wizard. If empty, a random one is printed in the logs |
| Env: `API_KEY` | Optional. An extra global API key (at least 16 characters) for automated setups |
| Env: `PUBLIC_URL` | Optional. Your public HTTPS URL, e.g. `https://kommo-api.example.com`. If empty, it is taken from the proxy's `X-Forwarded-*` headers |
| Env: `WEBHOOK_URL` | Optional global webhook. Per-instance webhooks are set in the panel |
| Shared memory | `1gb` recommended (`shm_size`). Chromium also runs with `--disable-dev-shm-usage`, so the default works too |
| WebSockets | Must be allowed by the proxy. The remote sign-in page uses `/login/<token>/ws` |
| Resources | About 300–500 MB RAM per connected instance (one Chromium each) |

## First run

After the first deploy, the server is not configured yet. Open the container **logs** (every panel below has a *Logs* tab) and find the box with the **setup code**:

```
  │  Abre /manager y usa este código de instalación:             │
  │      7F3A9C21                                                │
```

Open `https://<your-domain>/manager`, enter that code and create the **admin username and password**. The panel then shows the **global API key** (`kog_…`); you will also find it under **Settings**. From then on you sign in to the panel with your username and password.

The setup code only works until an admin exists. To start over, delete `admin.json` from the volume and restart the container.

## Easypanel

1. **Create service → App.**
2. **Source:** GitHub (this repository) or "Docker image" if you publish one. **Build:** *Dockerfile* (path `Dockerfile`).
3. **Environment** (optional):
   ```env
   PUBLIC_URL=https://<your-domain>
   ```
4. **Mounts → Add volume:** name `data`, mount path `/app/data`.
5. **Domains:** add your domain and point it to port **3790**. Easypanel's Traefik proxy handles HTTPS and WebSockets automatically.
6. **Deploy.** Open the service's **Logs**, copy the setup code and open `https://<your-domain>/manager` to create the admin account.

## Coolify

1. **New resource → Public/Private repository.** Build pack: **Dockerfile**. You can also pick **Docker Compose** and use `docker-compose.yml`.
2. **Ports exposes:** `3790`. Set your domain (`https://kommo-api.example.com`).
3. **Environment variables (optional):** `PUBLIC_URL`, `SETUP_TOKEN`.
4. **Storages → Add volume:** destination `/app/data`. With Docker Compose, the named volume is already declared.
5. **Deploy.**

## Dokploy

1. **Create project → Application** (Dockerfile). For Compose, use **Compose** with `docker-compose.yml`.
2. **Provider:** GitHub/Git, branch `main`. **Build type:** Dockerfile.
3. **Environment (optional):** `PUBLIC_URL`, `SETUP_TOKEN`.
4. **Advanced → Mounts → Volume mount:** mount path `/app/data`.
5. **Domains:** host and container port `3790`, HTTPS on.
6. **Deploy.**

## CapRover

The repository includes a `captain-definition` file that points to the `Dockerfile`.

1. **Apps → Create new app**, and tick **Has Persistent Data**.
2. **App Configs:**
   - Container HTTP port: `3790`;
   - Persistent directories: `/app/data`;
   - Environment variables (optional): `PUBLIC_URL`, `SETUP_TOKEN`.
3. **HTTP Settings:** enable HTTPS and **Websocket Support** (required for the remote sign-in page).
4. **Deployment:** `caprover deploy`, or connect the GitHub repository.

## Portainer

**Stacks → Add stack → Repository** (this repo, compose path `docker-compose.yml`), or paste the compose file in **Web editor**. Optionally add `PUBLIC_URL` and `SETUP_TOKEN` under *Environment variables*. Deploy. If you put a reverse proxy in front, allow WebSocket upgrades.

## Komodo

1. **Stacks → New Stack.** Source: Git repository, file `docker-compose.yml`. You can also use a **Build + Deployment** with the `Dockerfile`.
2. **Environment (optional):** `PUBLIC_URL`, `SETUP_TOKEN`.
3. Deploy. The named volume `kommo-openapi-data` keeps `/app/data` between deployments.

## Plain Docker / Docker Compose

```bash
# Compose
docker compose up -d --build
docker compose logs kommo-openapi   # setup code

# Docker
docker build -t kommo-openapi .
docker run -d --name kommo-openapi -p 3790:3790 --shm-size=1g \
  -e PUBLIC_URL=https://kommo-api.example.com \
  -v kommo-openapi-data:/app/data kommo-openapi
```

## Notes

- **Keep the volume private and backed up.** `/app/data` holds live Kommo sessions.
- **Upgrading Playwright:** the version in `package.json` must match the image tag in the `Dockerfile` (`mcr.microsoft.com/playwright:vX.Y.Z-noble`).
- **Health check:** the image runs `GET /health` every 30 s. Panels show the container as *healthy* once the server is up.
- **Scaling:** run **one replica**. Instances and their browsers live in the container, so two replicas sharing a volume would fight over the same profiles.
