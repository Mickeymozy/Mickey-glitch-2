import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import Boom from '@hapi/boom';
import fs from 'fs-extra';
import NodeCache from 'node-cache';
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState
} from '@mickeyteam/baileys';
import pino from 'pino';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION_ROOT = path.resolve(PROJECT_ROOT, process.env.SESSION_DIR || 'sessions');
const logger = pino({ level: process.env.LOG_LEVEL || 'info' });
const PAIRING_CODE_PATTERN = /^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i;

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
    this.saveCreds = null;
    this.startPromise = null;
    this.pairingPromise = null;
    this.pairingCode = null;
    this.pairingExpiresAt = 0;
    this.connectionReason = null;
    this.reconnectAt = 0;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.stopping = false;
    this.antiLinkGroups = new Set();
    this.groupMetadataCache = new NodeCache({ stdTTL: 300, maxKeys: 1000, checkperiod: 60 });
    this.logger = logger.child({ session: phoneNumber });
  }

  async start() {
    if (this.sock) return this.sock;
    if (this.startPromise) return this.startPromise;

    this.stopping = false;
    this.startPromise = this.startInternal();
    try {
      return await this.startPromise;
    } finally {
      this.startPromise = null;
    }
  }

  async startInternal() {
    if (!this.authState) {
      await fs.ensureDir(this.sessionDir, { mode: 0o700 });
      await fs.chmod(this.sessionDir, 0o700).catch((error) => this.logger.warn({ err: error }, 'Could not restrict session directory permissions'));
      const auth = await useMultiFileAuthState(this.sessionDir);
      this.authState = auth.state;
      this.saveCreds = auth.saveCreds;
    }

    const sock = makeWASocket({
      auth: this.authState,
      logger: this.logger,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      cachedGroupMetadata: async (jid) => this.groupMetadataCache.get(jid),
      connectTimeoutMs: 30000,
      keepAliveIntervalMs: 15000,
      defaultQueryTimeoutMs: 60000
    });
    this.sock = sock;
    sock.ev.on('creds.update', () => {
      this.saveCreds().catch((error) => this.logger.error({ err: error }, 'Could not save auth credentials'));
    });
    this.bindSocket(sock);
    return sock;
  }

  bindSocket(sock) {
    sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
      if (this.sock !== sock) return;
      if (connection === 'open') {
        this.status = 'connected';
        this.connectionReason = null;
        this.reconnectAt = 0;
        this.reconnectAttempt = 0;
        this.pairingCode = null;
        this.pairingExpiresAt = 0;
        this.onStatus({ phoneNumber: this.phoneNumber, status: this.status });
        this.logger.info('WhatsApp session connected');
      } else if (connection === 'connecting') {
        this.status = 'connecting';
        this.onStatus({ phoneNumber: this.phoneNumber, status: this.status });
      } else if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode ?? lastDisconnect?.error?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        this.connectionReason = disconnectLabel(statusCode);
        this.sock = null;
        this.status = loggedOut ? 'logged-out' : 'reconnecting';
        this.onStatus({ phoneNumber: this.phoneNumber, status: this.status, reason: disconnectLabel(statusCode) });
        if (!loggedOut) this.scheduleReconnect(statusCode);
      }
    });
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

  scheduleReconnect(statusCode) {
    if (this.stopping || this.reconnectTimer) return;
    const attempt = this.reconnectAttempt++;
    const baseDelay = Math.min(1000 * (2 ** Math.min(attempt, 5)), 30000);
    const delayMs = Math.round(baseDelay * (0.8 + Math.random() * 0.4));
    this.reconnectAt = Date.now() + delayMs;
    this.logger.warn({ attempt: attempt + 1, delayMs, reason: disconnectLabel(statusCode) }, 'WhatsApp reconnect scheduled');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnectAt = 0;
      this.start().catch((error) => {
        this.logger.error({ err: error }, 'WhatsApp reconnect failed');
        this.scheduleReconnect(statusCode);
      });
    }, delayMs);
    this.reconnectTimer.unref?.();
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
    const sock = this.sock;
    if (!sock || typeof sock.requestPairingCode !== 'function') {
      throw Boom.boomify(new Error('Pairing socket is not ready. Retry in a few seconds.'), { statusCode: 503 });
    }

    const code = await sock.requestPairingCode(this.phoneNumber, 'MICKDADY');
    if (typeof code !== 'string' || !PAIRING_CODE_PATTERN.test(code)) {
      throw Boom.boomify(new Error('Baileys returned an invalid pairing code.'), { statusCode: 502 });
    }

    this.pairingCode = code;
    this.pairingExpiresAt = Date.now() + 180000;
    return code;
  }

  async getGroupMetadata(jid) {
    const cached = this.groupMetadataCache.get(jid);
    if (cached) return cached;
    const sock = this.sock;
    if (!sock) throw Boom.boomify(new Error('WhatsApp session is not connected.'), { statusCode: 503 });
    const metadata = await sock.groupMetadata(jid);
    this.groupMetadataCache.set(jid, metadata);
    return metadata;
  }

  async resetAuthForPairing() {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.sock?.ws?.close();
    this.sock = null;
    this.authState = null;
    this.saveCreds = null;
    this.pairingCode = null;
    this.pairingExpiresAt = 0;
    this.status = 'offline';
    this.connectionReason = null;
    this.reconnectAt = 0;
    await fs.remove(this.sessionDir);
    this.stopping = false;
    this.onStatus({ phoneNumber: this.phoneNumber, status: this.status });
  }

  async logout() {
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const sock = this.sock;
    this.sock = null;
    this.status = 'logged-out';
    this.connectionReason = 'logged-out';
    this.reconnectAt = 0;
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
    this.stopping = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.sock?.ws?.close();
    this.sock = null;
    this.groupMetadataCache.close();
    this.status = 'offline';
    this.reconnectAt = 0;
  }
}

export async function sendRichMenu(sock, jid, { title = 'Bot Menu', body, footer = 'Choose a command', quoted } = {}) {
  const fallback = `${title}\n\n${body}\n\n${footer}`;
  return sock.sendMessage(jid, { text: fallback }, quoted ? { quoted } : {});
}

export { DisconnectReason, logger };
