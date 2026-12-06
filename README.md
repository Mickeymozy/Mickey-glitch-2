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

Open `http://localhost:3000`. Enter a phone number with country code using digits only. Pair it in WhatsApp under **Linked devices**. Each phone gets its own directory under `sessions/`; keep that directory private and on persistent storage. Do not commit credentials from it.

The server exposes `POST /pair`, token-protected `GET /pair/status`, and `GET /health`. The pairing page accepts international numbers and normalizes Tanzanian numbers entered with a leading `0`; it shows code expiry and connection status. Pairing requests are rate-limited by IP and phone number. Configure `HOST`, `PORT`, and `SESSION_DIR` in the environment. If running behind exactly one trusted reverse proxy, set `TRUST_PROXY=1` so Express can read the original client IP.

## Commands

- `.menu` / `.help`, `.ping`, `.alive`
- `.tagall`, `.hidetag` (group admins only)
- `.kick`, `.add`, `.promote`, `.demote` (group admins only)
- `.group open|close`, `.antilink on|off`, `.setgname`, `.setgdesc`, `.setgpp` (group admins only)
- `.sticker` / `.s` on a regular image, `.toimg` when replying to a regular sticker
- `.viewonce` / `.vv` explains that view-once media is not recovered
- `.self`, `.public`, `.broadcast <explicit-chat-jid> <message>`, `.logout` (session owner only)
- `.update` (session owner only; command modules hot-reload without restarting WhatsApp sessions)
- `.addcmd create <name> | <title> | <body> | <footer>`, `.addcmd run <name>`, `.addcmd list`, `.addcmd delete <name>` (owner-only safe message templates)

The bot reconnects from Baileys connection events and sends a plain-text menu compatible with the standard WhiskeySockets package. `.update` applies the latest repository files and reloads command modules in-process; changes to the bootstrap or installed dependencies still require a normal restart.

## Hosting

VPS, Pterodactyl, or an always-on Render service can host both the web portal and bot worker. Map the allocated port to `PORT`, bind to `0.0.0.0`, and persist `SESSION_DIR`. For Docker, mount `/app/sessions` as a private persistent volume.

Vercel functions are short-lived and have ephemeral storage; they cannot keep Baileys sockets or multi-file auth state alive. Vercel may host the static `public/` portal while this Express app runs on a persistent worker. Set `WEB_ORIGIN` on the worker to the exact Vercel origin, then open the portal with `?api=https://your-worker.example.com`. The Express `/pair` endpoint and all WhatsApp sessions remain on the persistent worker.

## Privacy and Operations

This bot intentionally does not retrieve or save view-once media; sticker conversion accepts regular images only. `.broadcast` sends to one explicit chat only. Use pairing only for numbers you own or are authorized to manage, follow WhatsApp's terms, and restrict access to the server's `sessions/` directory.

Run `npm test` for the Node test suite.
