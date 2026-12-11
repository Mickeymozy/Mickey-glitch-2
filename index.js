import 'dotenv/config';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import fs from 'fs-extra';
import NodeCache from 'node-cache';
import { AccountStore } from './lib/accountStore.js';
import { createCustomCommandManager } from './commands/customCommands.js';
import { jidNormalizedUser, normalizeMessageContent } from '@mickeyteam/baileys';
import { BotSession, logger } from './lib/baileysWrapper.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PAIRING_BUILD = 'pairing-async-v2';
const SESSION_DIR = path.resolve(__dirname, process.env.SESSION_DIR || 'sessions');
const HOST = process.env.HOST || '0.0.0.0';
const WEB_ORIGIN = String(process.env.WEB_ORIGIN || '').replace(/\/$/, '');
const configuredPort = Number.parseInt(process.env.PORT || '', 10);
const PORT = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65535 ? configuredPort : 3000;
const configuredMaxSessions = Number.parseInt(process.env.MAX_SESSIONS || '', 10);
const MAX_SESSIONS = Number.isInteger(configuredMaxSessions) && configuredMaxSessions > 0 ? configuredMaxSessions : 20;
const app = express();
const sessions = new Map();
const accountStore = new AccountStore(path.join(SESSION_DIR, 'accounts.sqlite'));
const pairRateLimit = new NodeCache({ stdTTL: 15, checkperiod: 30, maxKeys: 10000 });
const phoneRateLimit = new NodeCache({ stdTTL: 90, checkperiod: 30, maxKeys: 10000 });
const authRateLimit = new NodeCache({ stdTTL: 900, checkperiod: 60, maxKeys: 10000 });
const pairStatusTokens = new NodeCache({ stdTTL: 240, checkperiod: 60, maxKeys: 10000 });

const commands = new Map();
const customCommands = createCustomCommandManager({
  commands,
  directory: path.join(__dirname, 'commands', 'custom')
});
async function reloadCommandModules() {
  const version = randomUUID();
  const [adapter, updater] = await Promise.all([
    import(new URL(`./commands/adapter.js?version=${version}`, import.meta.url)),
    import(new URL(`./commands/update.js?version=${version}`, import.meta.url))
  ]);
  const bindings = [
    [['menu', 'help'], adapter.menuCommand],
    [['ping'], adapter.pingCommand], [['alive', 'stats'], adapter.aliveCommand],
    [['tagall'], adapter.tagallCommand], [['hidetag'], adapter.hidetagCommand],
    [['group'], adapter.groupCommand], [['antilink'], adapter.antilinkCommand],
    [['setgname', 'setgdesc', 'setgpp'], adapter.groupManageCommand],
    [['mute'], adapter.muteCommand], [['unmute'], adapter.unmuteCommand],
    [['kick', 'add', 'promote', 'demote'], adapter.memberCommand],
    [['getpp'], adapter.getProfilePictureCommand], [['poll'], adapter.pollCommand], [['weather'], adapter.weatherCommand],
    [['download', 'tiktok', 'facebook', 'instagram', 'twitter', 'play'], adapter.downloadCommand],
    [['jid'], adapter.jidCommand], [['admins'], adapter.adminsCommand],
    [['invite'], adapter.inviteCommand], [['revokeinvite'], adapter.revokeInviteCommand],
    [['sticker', 's'], adapter.stickerCommand], [['toimg'], adapter.toImageCommand],
    [['vv', 'viewonce'], adapter.viewOnceCommand],
    [['owner', 'ownercmd', 'self', 'public', 'broadcast', 'logout'], adapter.ownerCommand]
  ];
  for (const [names, handler] of bindings) {
    for (const name of names) commands.set(name, handler);
  }
  commands.set('update', updater.updateCommand);
  commands.set('addcmd', customCommands.command);
}

app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
app.use(express.json({ limit: '8kb' }));
app.use(['/pair', '/account'], (req, res, next) => {
  const origin = req.get('origin');
  if (!origin) return next();
  const forwardedProtocol = process.env.TRUST_PROXY === '1' ? req.get('x-forwarded-proto')?.split(',')[0] : null;
  const requestOrigin = `${forwardedProtocol || req.protocol}://${req.get('host')}`;
  if (origin === requestOrigin) return next();
  if (!WEB_ORIGIN || origin !== WEB_ORIGIN) return res.sendStatus(403);
  res.set('Access-Control-Allow-Origin', WEB_ORIGIN);
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type, X-Pair-Token, Authorization');
  res.vary('Origin');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
});
app.use(express.static(PUBLIC_DIR, {
  etag: true,
  maxAge: 0,
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
  }
}));

function sendError(res, error) {
  const status = Number(error?.output?.statusCode || error?.statusCode);
  const safeStatus = Number.isInteger(status) && status >= 400 && status < 600 ? status : 500;
  const requestId = randomUUID();
  if (safeStatus >= 500) logger.error({ err: error, requestId }, 'HTTP request failed');
  const message = error?.output?.payload?.message || error?.message || 'Pairing failed. Please try again.';
  return res.status(safeStatus).json({ error: message, requestId });
}

function getSession(phoneNumber) {
  let session = sessions.get(phoneNumber);
  if (session) return session;

  session = new BotSession(phoneNumber, {
    onMessage: handleIncomingMessage,
    onStatus: ({ phoneNumber: number, status, reason }) => {
      try { accountStore.setBotStatus(number, status); } catch (error) { logger.warn({ err: error }, 'Could not update account bot status'); }
      logger.info({ phoneNumber: number, status, reason }, 'Session state changed');
    },
    onLogout: (number) => {
      try { accountStore.setBotStatus(number, 'logged-out'); } catch (error) { logger.warn({ err: error }, 'Could not update account bot logout'); }
      sessions.delete(number);
    }
  });
  sessions.set(phoneNumber, session);
  return session;
}

function messageText(message) {
  const content = normalizeMessageContent(message?.message) || message?.message || {};
  const nativeParams = content.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  let nativeReply = '';
  if (typeof nativeParams === 'string') {
    try {
      const payload = JSON.parse(nativeParams);
      nativeReply = payload?.id || payload?.selectedId || payload?.selected_id || payload?.text || '';
    } catch {}
  }
  return String(
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.buttonsResponseMessage?.selectedButtonId ||
    content.templateButtonReplyMessage?.selectedId ||
    content.listResponseMessage?.singleSelectReply?.selectedRowId ||
    nativeReply ||
    ''
  ).trim();
}

function phoneFromJid(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

function sameJid(left, right) {
  if (!left || !right) return false;
  try {
    return jidNormalizedUser(left) === jidNormalizedUser(right);
  } catch {
    return left === right;
  }
}

async function getSenderAdmin(session, chatId, senderJid, isOwner) {
  if (isOwner || !chatId.endsWith('@g.us')) return Boolean(isOwner);
  try {
    const metadata = await session.getGroupMetadata(chatId);
    const participant = metadata.participants?.find((item) => sameJid(item.id, senderJid));
    return Boolean(participant?.admin);
  } catch (error) {
    logger.warn({ err: error, chatId }, 'Could not verify group admin');
    return false;
  }
}

async function handleIncomingMessage(session, message) {
  if (!message?.key?.remoteJid || !message.message) return;
  const text = messageText(message);
  const parsed = text.match(/^([./])([a-z0-9_-]+)(?:\s+([\s\S]*))?$/i);
  if (!parsed) return;

  const [, prefix, rawCommand, argumentText = ''] = parsed;
  const command = rawCommand.toLowerCase();
  const handler = commands.get(command);
  const chatId = message.key.remoteJid;
  const isGroup = chatId.endsWith('@g.us');
  const senderJid = message.key.participant || chatId;
  const isOwner = Boolean(message.key.fromMe) || phoneFromJid(senderJid) === session.phoneNumber;

  if (session.mode === 'self' && !isOwner) return;
  if (!handler) {
    await session.sock.sendMessage(chatId, { text: `Unknown command: ${prefix}${command}. Try ${prefix}menu.` }, { quoted: message });
    return;
  }

  const args = argumentText.trim() ? argumentText.trim().split(/\s+/) : [];
  const mentions = message.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
  const isAdmin = await getSenderAdmin(session, chatId, senderJid, isOwner);
  const reply = (textToSend) => session.sock.sendMessage(chatId, { text: String(textToSend) }, { quoted: message });
  const context = {
    sock: session.sock,
    session,
    message,
    chatId,
    senderJid,
    isOwner,
    isGroup,
    isAdmin,
    prefix,
    command,
    args,
    argsText: argumentText.trim(),
    mentions,
    reply,
    reloadCommands: reloadCommandModules
  };

  if (isGroup && session.antiLinkGroups.has(chatId) && !isAdmin && /(https?:\/\/|www\.|chat\.whatsapp\.com\/)/i.test(text)) {
    try {
      await session.sock.sendMessage(chatId, { delete: message.key });
      await reply('Link removed: antilink is enabled in this group.');
    } catch (error) {
      logger.warn({ err: error, chatId }, 'Antilink moderation failed');
    }
    return;
  }

  try {
    await handler(context);
  } catch (error) {
    logger.warn({ err: error, command, chatId, phoneNumber: session.phoneNumber }, 'Command failed');
    await reply(error?.message || 'Command failed. Check server logs.').catch((sendError) => {
      logger.error({ err: sendError, command, chatId }, 'Could not send command error reply');
    });
  }
}

app.get('/', (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
app.get('/health', (_req, res) => res.json({
  status: 'ok',
  pairingBuild: PAIRING_BUILD,
  uptime: Math.floor(process.uptime()),
  activeSessions: sessions.size
}));

function requestAccount(req) {
  const token = (req.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
  return token ? accountStore.authenticate(token) : null;
}

function authRateAllowed(req, action) {
  const key = `${action}:${req.ip || req.socket.remoteAddress || 'unknown'}`;
  const attempts = authRateLimit.get(key) || 0;
  if (attempts >= 10) return false;
  authRateLimit.set(key, attempts + 1);
  return true;
}

function sendAccountSession(res, result) {
  res.set('Cache-Control', 'no-store');
  return res.json({ token: result.token, expiresAt: result.expiresAt, account: result.account });
}

app.post('/account/register', (req, res) => {
  if (!authRateAllowed(req, 'register')) return res.status(429).json({ error: 'Subiri sekunde chache kisha ujaribu tena.' });
  try {
    return sendAccountSession(res, accountStore.register(req.body?.email, req.body?.password));
  } catch (error) {
    return sendError(res, error);
  }
});

app.post('/account/login', (req, res) => {
  if (!authRateAllowed(req, 'login')) return res.status(429).json({ error: 'Subiri sekunde chache kisha ujaribu tena.' });
  try {
    return sendAccountSession(res, accountStore.login(req.body?.email, req.body?.password));
  } catch (error) {
    return sendError(res, error);
  }
});

app.get('/account/me', (req, res) => {
  const account = requestAccount(req);
  if (!account) return res.status(401).json({ error: 'Ingia kwenye account yako kwanza.' });
  res.set('Cache-Control', 'no-store');
  return res.json({ account });
});

app.post('/account/logout', (req, res) => {
  const token = (req.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1];
  if (token) accountStore.logout(token);
  return res.sendStatus(204);
});

function normalizePairingPhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('0')) return `255${digits.slice(1)}`;
  if (digits.length === 9 && /^[67]/.test(digits)) return `255${digits}`;
  return digits;
}

app.get('/pair/status', (req, res) => {
  const job = pairStatusTokens.get(req.get('x-pair-token'));
  if (!job) return res.status(404).json({ error: 'Link ya status ime-expire. Omba pairing code mpya.' });
  const { phoneNumber } = job;
  const session = sessions.get(phoneNumber);
  const registered = Boolean(session?.authState?.creds?.registered);
  const expiresAt = session?.pairingExpiresAt || job.expiresAt || 0;
  const expired = Boolean((job.code || session?.pairingCode) && expiresAt <= Date.now() && !registered);
  if (expired && job.accountId) accountStore.setBotStatus(phoneNumber, 'expired');
  const account = job.accountId ? accountStore.getAccount(job.accountId) : null;
  res.set('Cache-Control', 'no-store');
  return res.json({
    phase: job.phase,
    error: job.error,
    code: job.code || session?.pairingCode || null,
    account,
    status: session?.status || 'starting',
    reason: session?.connectionReason || null,
    registered,
    connected: registered && session?.status === 'connected',
    reconnectInSeconds: session?.reconnectAt ? Math.max(0, Math.ceil((session.reconnectAt - Date.now()) / 1000)) : 0,
    expiresAt,
    expiresInSeconds: Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)),
    expired
  });
});

function updatePairingJob(statusToken, updates) {
  const job = pairStatusTokens.get(statusToken);
  if (job) pairStatusTokens.set(statusToken, { ...job, ...updates });
}

async function beginPairing(accountId, phoneNumber, statusToken) {
  try {
    updatePairingJob(statusToken, { phase: 'starting' });
    const session = getSession(phoneNumber);
    if (session.authState?.creds?.registered) {
      if (session.status !== 'logged-out') throw Object.assign(new Error('Namba hii tayari imeunganishwa kwenye server.'), { statusCode: 409 });
      await session.resetAuthForPairing();
    }
    await session.start();
    if (session.authState?.creds?.registered) throw Object.assign(new Error('Namba hii tayari imeunganishwa kwenye server.'), { statusCode: 409 });

    updatePairingJob(statusToken, { phase: 'requesting-code' });
    const code = await session.requestPairingCode();
    if (!code) throw Object.assign(new Error('WhatsApp imerudisha session iliyokwishaunganishwa.'), { statusCode: 409 });

    const expiresAt = session.pairingExpiresAt || Date.now() + 180000;
    accountStore.setBotStatus(phoneNumber, 'waiting-for-link');
    updatePairingJob(statusToken, { phase: 'waiting-for-link', code, expiresAt });
  } catch (error) {
    phoneRateLimit.del(`phone:${phoneNumber}`);
    try { accountStore.refundFailedPair(accountId, phoneNumber); } catch (refundError) { logger.error({ err: refundError }, 'Pairing refund failed'); }
    const requestId = randomUUID();
    logger.error({ err: error, requestId }, 'Pairing job failed');
    updatePairingJob(statusToken, {
      phase: 'error',
      requestId,
      error: error?.output?.payload?.message || error?.message || 'Pairing imeshindikana. Jaribu tena.'
    });
  }
}

app.post('/pair', async (req, res) => {
  const account = requestAccount(req);
  if (!account) return res.status(401).json({ error: 'Ingia kwenye account yako kabla ya ku-pair.' });
  const phoneNumber = normalizePairingPhone(req.body?.phoneNumber || req.body?.phone);
  if (!/^\d{8,15}$/.test(phoneNumber)) {
    return res.status(400).json({ error: 'Enter 8 to 15 digits only, including country code. Do not use +, spaces, or dashes.' });
  }
  if (!sessions.has(phoneNumber) && sessions.size >= MAX_SESSIONS) {
    return res.status(503).json({ error: 'This server has reached its configured session limit.' });
  }

  const ipKey = `ip:${req.ip || req.socket.remoteAddress || 'unknown'}`;
  if (pairRateLimit.has(ipKey)) return res.status(429).json({ error: 'Please wait before requesting another pairing code.' });
  if (phoneRateLimit.has(`phone:${phoneNumber}`)) return res.status(429).json({ error: 'A code was requested for this number recently. Wait before retrying.' });
  let chargedAccount;
  try {
    chargedAccount = accountStore.reservePair(account.id, phoneNumber);
  } catch (error) {
    return sendError(res, error);
  }
  pairRateLimit.set(ipKey, true);
  phoneRateLimit.set(`phone:${phoneNumber}`, true);

  const statusToken = randomUUID();
  pairStatusTokens.set(statusToken, { phoneNumber, accountId: account.id, phase: 'queued', code: null, error: null, expiresAt: 0 });
  res.set('Cache-Control', 'no-store');
  res.status(202).json({ statusToken, account: chargedAccount });
  void beginPairing(account.id, phoneNumber, statusToken);
});

async function restoreSessions() {
  await fs.ensureDir(SESSION_DIR);
  const entries = await fs.readdir(SESSION_DIR, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d{8,15}$/.test(entry.name)) continue;
    const credsPath = path.join(SESSION_DIR, entry.name, 'creds.json');
    if (!(await fs.pathExists(credsPath))) continue;
    const session = getSession(entry.name);
    session.start().catch((error) => logger.error({ err: error, phoneNumber: entry.name }, 'Session restore failed'));
  }
}

await reloadCommandModules();
await customCommands.load();

const server = app.listen(PORT, HOST, () => {
  logger.info({ host: HOST, port: PORT }, 'HTTP server listening');
  restoreSessions().catch((error) => logger.error({ err: error }, 'Could not restore saved sessions'));
});
server.on('error', (error) => {
  logger.fatal({ err: error, host: HOST, port: PORT }, 'HTTP server failed to start');
  process.exit(1);
});

let shuttingDown = false;
async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  for (const session of sessions.values()) session.stop();
  pairRateLimit.close();
  phoneRateLimit.close();
  authRateLimit.close();
  pairStatusTokens.close();
  accountStore.close();
  server.close(() => process.exit(exitCode));
  setTimeout(() => process.exit(exitCode || 1), 10000).unref();
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.error({ err: reason }, 'Unhandled promise rejection');
});
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'Uncaught exception; terminating for supervisor restart');
  void shutdown('uncaughtException', 1);
});
