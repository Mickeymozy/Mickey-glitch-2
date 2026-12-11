# Mickey Glitch

Multi-session WhatsApp bot using the Mickeyteam Baileys fork, including fixed custom pairing code support.

## Requirements

- Node.js 20 or newer
- npm
- A persistent server for WhatsApp socket sessions
- HTTPS in production; pairing codes are sensitive

## Run

```bash
npm install
Copy-Item .env.example .env
npm start
```

Open `http://localhost:3000`, register or log in, then enter a phone number with country code. New accounts receive 100 coins; each pairing costs 50 coins and each account may have two active bots. Pair it in WhatsApp under **Linked devices**. Auth credentials and the SQLite account/coin database are stored under `SESSION_DIR`; keep the directory private and on persistent storage. Do not commit it.

Configure `BOT_NAME`, `BOT_FOOTER`, `OWNER_NUMBERS`, `DOWNLOAD_API_URL`, `DOWNLOAD_API_TIMEOUT_MS`, and `MAX_DOWNLOAD_BYTES` in `.env`. Download commands use the Cobalt-compatible API endpoint in `config.js` and fall back to a clear API error when no media URL is returned.

The server exposes account registration/login, `POST /pair`, token-protected `GET /pair/status`, and `GET /health`. The pairing page accepts international numbers and normalizes Tanzanian numbers entered with a leading `0`; it shows coin balance, bot slots, code expiry and connection status. Pairing requests are rate-limited by IP and phone number. Configure `HOST`, `PORT`, and `SESSION_DIR` in the environment. If running behind exactly one trusted reverse proxy, set `TRUST_PROXY=1` so Express can read the original client IP.

## Commands

- `.menu` / `.help`, `.ping`, `.alive` / `.stats`, `.owner`
- `.tagall`, `.hidetag` (group admins only)
- `.kick`, `.add`, `.promote`, `.demote` (group admins only)
- `.group open|close`, `.antilink on|off`, `.setgname`, `.setgdesc`, `.setgpp`, `.mute`, `.unmute` (group admins only)
- `.getpp`, `.poll Question | Option 1 | Option 2`, `.weather <city>`
- `.sticker` / `.s` on a regular image, `.toimg` when replying to a regular sticker
- `.viewonce` / `.vv` explains that view-once media is not recovered
- `.self`, `.public`, `.broadcast <explicit-chat-jid> <message>`, `.logout` (session owner only)
- `.update` (session owner only; command modules hot-reload without restarting WhatsApp sessions)
- `.addcmd create <name> | <title> | <body> | <footer>`, `.addcmd run <name>`, `.addcmd list`, `.addcmd delete <name>` (owner-only safe message templates)
- `.weather`, `.getpp`, `.mute`, `.unmute`, `.poll`, `.jid`, `.admins`, `.invite`, `.revokeinvite`
- `.download <url>`, `.tiktok <url>`, `.facebook <url>`, `.instagram <url>`, `.twitter <url>`, `.play <url>` (API-backed downloads)

The bot reconnects from Baileys connection events and sends builder-based interactive menus with a text fallback. `.update` applies the latest repository files and reloads command modules in-process; changes to the bootstrap or installed dependencies still require a normal restart.

## Hosting

Docker Compose exposes the app on host port `80` and keeps port `3000` available directly. Open `http://SERVER_IP` for the default public page, or `http://SERVER_IP:3000` for direct access.

After an update or dependency change, run:

```bash
npm install
docker compose down
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 mickeyteam-bot
curl -f http://127.0.0.1/health
```

Set `PUBLIC_PORT=8080` in `.env` to serve on port `8080` instead of port `80`.

VPS, Pterodactyl, or an always-on Render service can host both the web portal and bot worker. Map the allocated port to `PORT`, bind to `0.0.0.0`, and persist `SESSION_DIR`. For Docker, mount `/app/sessions` as a private persistent volume.

Vercel functions are short-lived and have ephemeral storage; they cannot keep Baileys sockets or multi-file auth state alive. Vercel may host the static `public/` portal while this Express app runs on a persistent worker. Set `WEB_ORIGIN` on the worker to the exact Vercel origin, then open the portal with `?api=https://your-worker.example.com`. The Express `/pair` endpoint and all WhatsApp sessions remain on the persistent worker.

## Privacy and Operations

This bot intentionally does not retrieve or save view-once media; sticker conversion accepts regular images only. `.broadcast` sends to one explicit chat only. Use pairing only for numbers you own or are authorized to manage, follow WhatsApp's terms, and restrict access to the server's `sessions/` directory.

Run `npm test` for the Node test suite.
