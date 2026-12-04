import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import Boom from '@hapi/boom';
import fs from 'fs-extra';
import NodeCache from 'node-cache';
import makeWASocket, {
  createSocketSupervisor,
  DisconnectReason,
  MessageBuilder,
  useMultiFileAuthState
} from '@mickeyteam/baileys';
import pino from 'pino';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION_ROOT = path.resolve(PROJECT_ROOT, process.env.SESSION_DIR || 'sessions');
const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
const PAIRING_CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{8}$/;

function disconnectLabel(statusCode) {
  if (statusCode === DisconnectReason.loggedOut) return 'logged-out';
  if (statusCode === DisconnectReason.restartRequired) return 'restart-required';
  if (statusCode === DisconnectReason.connectionClosed) return 'connection-closed';
  if (statusCode === DisconnectReason.timedOut) return 'timed-out';
  return `status-${statusCode ?? 'unknown'}`;
}

export class BotSession {
  constructor(phoneNumber, { onMessage = async () => {}, onStatus = () => {}, onLogout = () => {} } = {}) {
    if (!/^\d{8,15}$/.test(phoneNumber)) {
      throw new TypeError('Phone number must contain 8 to 15 digits, without + or spaces.');
    }

    this.phoneNumber = phoneNumber;
    this.sessionDir = path.join(SESSION_ROOT, phoneNumber);
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.onLogout = onLogout;
    this.status = 'offline';
    this.mode = 'public';
    this.authState = null;
    this.sock = null;
    this.supervisor = null;
    this.startPromise = null;
    this.pairingPromise = null;
    this.pairingCode = null;
    this.pairingExpiresAt = 0;
    this.antiLinkGroups = new Set();
    this.groupMetadataCache = new NodeCache({ stdTTL: 300, maxKeys: 1000, checkperiod: 60 });
    this.logger = logger.child({ session: phoneNumber });
  }

  async start() {
    if (this.supervisor?.isRunning) {
      return this.supervisor.getSocket();
    }
    if (this.startPromise) return this.startPromise;

    this.startPromise = this.startInternal();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async startInternal() {
    await fs.ensureDir(this.sessionDir, { mode: 0o700 });
    await fs.chmod(this.sessionDir, 0o700).catch((error) => this.logger.warn({ err: error }, 'Could not restrict session directory permissions'));
    const { state, saveCreds } = await useMultiFileAuthState(this.sessionDir);
    this.authState = state;

    this.supervisor = createSocketSupervisor(() => {
      const sock = makeWASocket({
        auth: state,
        logger: this.logger,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        cachedGroupMetadata: async (jid) => this.groupMetadataCache.get(jid),
        connectTimeoutMs: 30000,
        keepAliveIntervalMs: 15000,
        defaultQueryTimeoutMs: 60000
      });
      sock.ev.on('creds.update', () => {
        saveCreds().catch((error) => this.logger.error({ err: error }, 'Could not save auth credentials'));
      });
      return sock;
    }, {
      initialDelayMs: 1000,
      maxDelayMs: 30000,
      jitter: 0.2,
      onSocket: (sock) => this.bindSocket(sock),
      onUpdate: ({ connection, lastDisconnect }) => {
        if (connection === 'open') {
          this.status = 'connected';
          this.pairingCode = null;
          this.pairingExpiresAt = 0;
          this.onStatus({ phoneNumber: this.phoneNumber, status: this.status });
          this.logger.info('WhatsApp session connected');
        } else if (connection === 'connecting') {
          this.status = 'connecting';
          this.onStatus({ phoneNumber: this.phoneNumber, status: this.status });
        } else if (connection === 'close') {
          const statusCode = lastDisconnect?.error?.output?.statusCode ?? lastDisconnect?.error?.statusCode;
          this.status = statusCode === DisconnectReason.loggedOut ? 'logged-out' : 'reconnecting';
          this.onStatus({ phoneNumber: this.phoneNumber, status: this.status, reason: disconnectLabel(statusCode) });
        }
      },
      onReconnect: ({ attempt, delayMs, statusCode }) => {
        this.status = 'reconnecting';
        this.logger.warn({ attempt, delayMs, reason: disconnectLabel(statusCode) }, 'WhatsApp reconnect scheduled');
        this.onStatus({ phoneNumber: this.phoneNumber, status: this.status, attempt, delayMs });
      },
      onAuthRequired: ({ statusCode }) => {
        this.status = 'logged-out';
        this.logger.warn({ reason: disconnectLabel(statusCode) }, 'Session must be paired again');
        this.onStatus({ phoneNumber: this.phoneNumber, status: this.status, reason: disconnectLabel(statusCode) });
      },
      onGiveUp: (details) => {
        this.status = 'stopped';
        this.logger.error({ details }, 'Reconnect supervisor stopped');
        this.onStatus({ phoneNumber: this.phoneNumber, status: this.status, details });
      },
      onError: (error) => this.logger.error({ err: error }, 'WhatsApp socket error')
    });

    const sock = await this.supervisor.start();
    if (!sock) throw Boom.boomify(new Error('WhatsApp socket could not be started'), { statusCode: 503 });
    return sock;
  }

  bindSocket(sock) {
    this.sock = sock;
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return;
      for (const message of messages || []) {
        if (type === 'append') {
          const timestamp = Number(message?.messageTimestamp || 0);
          const nowSeconds = Date.now() / 1000;
          if (!message?.key?.fromMe || timestamp < nowSeconds - 30 || timestamp > nowSeconds + 5) continue;
        }
        Promise.resolve(this.onMessage(this, message)).catch((error) => {
          this.logger.error({ err: error, messageId: message?.key?.id }, 'Incoming message handler failed');
        });
      }
    });
    sock.ev.on('groups.update', (updates) => {
      for (const update of updates || []) if (update.id) this.groupMetadataCache.del(update.id);
    });
    sock.ev.on('group-participants.update', (update) => {
      if (update?.id) this.groupMetadataCache.del(update.id);
    });
  }

  async requestPairingCode() {
    if (this.authState?.creds?.registered) return null;
    if (this.pairingCode && Date.now() < this.pairingExpiresAt) return this.pairingCode;
    if (this.pairingPromise) return this.pairingPromise;

    this.pairingPromise = this.requestPairingCodeInternal();
    try {
      return await this.pairingPromise;
    } finally {
      this.pairingPromise = null;
    }
  }

  async requestPairingCodeInternal() {
    await this.start();
    if (this.authState?.creds?.registered) return null;
    if (this.authState?.creds?.me || this.authState?.creds?.pairingCode) {
      await this.resetAuthForPairing();
      await this.start();
    }

    await delay(3000);
    const sock = this.supervisor?.getSocket();
    if (!sock || typeof sock.requestPairingCode !== 'function') {
      throw Boom.boomify(new Error('Pairing socket is not ready. Retry in a few seconds.'), { statusCode: 503 });
    }

    const code = await sock.requestPairingCode(this.phoneNumber);
    if (typeof code !== 'string' || !PAIRING_CODE_PATTERN.test(code)) {
      throw Boom.boomify(new Error('Baileys returned an invalid pairing code.'), { statusCode: 502 });
    }

    this.pairingCode = code;
    this.pairingExpiresAt = Date.now() + 150000;
    return code;
  }

  async getGroupMetadata(jid) {
    const cached = this.groupMetadataCache.get(jid);
    if (cached) return cached;
    const sock = this.supervisor?.getSocket();
    if (!sock) throw Boom.boomify(new Error('WhatsApp session is not connected.'), { statusCode: 503 });
    const metadata = await sock.groupMetadata(jid);
    this.groupMetadataCache.set(jid, metadata);
    return metadata;
  }

  async resetAuthForPairing() {
    this.supervisor?.stop();
    this.supervisor = null;
    this.sock = null;
    this.authState = null;
    this.pairingCode = null;
    this.pairingExpiresAt = 0;
    this.status = 'offline';
    await fs.remove(this.sessionDir);
    this.onStatus({ phoneNumber: this.phoneNumber, status: this.status });
  }

  async logout() {
    const sock = this.supervisor?.getSocket();
    this.supervisor?.stop({ closeSocket: false });
    this.status = 'logged-out';
    try {
      await sock?.logout();
    } catch (error) {
      this.logger.warn({ err: error }, 'WhatsApp logout request failed; clearing local auth anyway');
    }
    await fs.remove(this.sessionDir);
    this.groupMetadataCache.close();
    this.onLogout(this.phoneNumber);
    this.onStatus({ phoneNumber: this.phoneNumber, status: this.status });
  }

  stop() {
    this.supervisor?.stop();
    this.groupMetadataCache.close();
    this.status = 'offline';
  }
}

export async function sendRichMenu(sock, jid, { title = 'Bot Menu', body, footer = 'Choose a command', quoted } = {}) {
  const fallback = `${title}\n\n${body}\n\n${footer}`;
  try {
    const Button = MessageBuilder?.Button;
    if (typeof Button !== 'function') throw new TypeError('Mickeyteam MessageBuilder.Button is unavailable');
    const builder = new Button(sock)
      .setTitle(title)
      .setBody(body)
      .setFooter(footer)
      .addReply('Menu', '.menu')
      .addReply('Ping', '.ping');
    return await builder.send(jid, quoted ? { quoted } : {});
  } catch (error) {
    logger.warn({ err: error }, 'Rich menu unavailable; sending plain-text fallback');
    return sock.sendMessage(jid, { text: fallback }, quoted ? { quoted } : {});
  }
}

export { DisconnectReason, MessageBuilder, logger };
