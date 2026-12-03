# Deployment

## VPS and Pterodactyl

Use a persistent Node.js process with Node 20. The server binds to `0.0.0.0` and uses the platform-provided `PORT` (default `3000`). In Pterodactyl, the server allocation must match `PORT`. Keep `data/` and `auth_info/` on persistent storage and configure the panel or a reverse proxy to route public HTTP(S) traffic to that port.

For Docker Compose, the included service publishes port `3000` and persists `data/` and `auth_info/`. Check `/health` after startup and inspect container logs if the health check fails.

## Render

The included Render service uses `npm install` because this repository does not include a package lockfile. It targets Node 20 and exposes `/health` as its health check.

The current `free` plan may sleep and does not provide durable local storage. It is suitable for trying the dashboard, but not for a bot that must stay connected or retain pairing sessions through restarts. Full bot use requires an always-on service and a persistent disk mounted for both data and auth files. Set `MICKEY_DATA_DIR` and `MICKEY_AUTH_DIR` to directories on that disk. This may incur hosting charges.

## Vercel

Vercel uses `api/index.js` as the HTTP function entry point. The dashboard's HTTP pages can be served there, but Vercel functions do not provide the persistent process or durable local filesystem required by Baileys connections, session restoration, scheduled broadcasts, and live Socket.IO bot controls. `/tmp` is temporary only. Use VPS, Pterodactyl, or an always-on Render worker for bot connections; the current app does not split its dashboard and bot worker into separate services.

## Startup checks

- `GET /health` should return HTTP 200 after startup.
- Check that the process is listening on the assigned `PORT` and `0.0.0.0`.
- If local `/health` works but the public site does not, check the firewall, service allocation, and reverse-proxy upstream.
- Keep `ADMIN_EMAIL` and `ADMIN_PASSWORD` configured in the hosting environment; do not commit secrets.