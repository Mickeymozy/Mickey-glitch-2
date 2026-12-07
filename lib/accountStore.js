import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'fs-extra';
import Database from 'better-sqlite3';

const STARTER_COINS = 100;
const PAIR_COST = 50;
const MAX_BOTS = 2;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ACTIVE_BOT_STATES = ['pending', 'starting', 'connecting', 'requesting-code', 'waiting-for-link', 'connected', 'reconnecting'];
const scrypt = (password, salt) => crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

export class AccountStore {
  constructor(databasePath) {
    fs.ensureDirSync(path.dirname(databasePath), { mode: 0o700 });
    this.db = new Database(databasePath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        coins INTEGER NOT NULL DEFAULT 100,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS account_sessions (
        token_hash TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS account_sessions_expiry ON account_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS account_bots (
        phone_number TEXT PRIMARY KEY,
        account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        charged INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS account_bots_owner ON account_bots(account_id, status);
    `);
    this.statements = {
      accountByEmail: this.db.prepare('SELECT * FROM accounts WHERE email = ?'),
      accountById: this.db.prepare('SELECT id, email, coins, created_at FROM accounts WHERE id = ?'),
      session: this.db.prepare('SELECT account_id, expires_at FROM account_sessions WHERE token_hash = ?'),
      bots: this.db.prepare('SELECT phone_number, status, created_at, updated_at FROM account_bots WHERE account_id = ? ORDER BY created_at'),
      botByPhone: this.db.prepare('SELECT * FROM account_bots WHERE phone_number = ?'),
      activeCount: this.db.prepare(`SELECT COUNT(*) AS count FROM account_bots WHERE account_id = ? AND status IN (${ACTIVE_BOT_STATES.map(() => '?').join(',')})`),
      expireSessions: this.db.prepare('DELETE FROM account_sessions WHERE expires_at <= ?')
    };
  }

  issueSession(accountId) {
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + SESSION_TTL_MS;
    this.db.prepare('INSERT INTO account_sessions(token_hash, account_id, expires_at) VALUES (?, ?, ?)')
      .run(this.hashToken(token), accountId, expiresAt);
    return { token, expiresAt };
  }

  hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  register(email, password) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254) {
      throw Object.assign(new Error('Weka email halali.'), { statusCode: 400 });
    }
    if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
      throw Object.assign(new Error('Password iwe na herufi/tarakimu 12 hadi 128.'), { statusCode: 400 });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = scrypt(password, salt).toString('hex');
    const accountId = crypto.randomUUID();
    try {
      const createAccount = this.db.transaction(() => {
        this.db.prepare('INSERT INTO accounts(id, email, password_salt, password_hash, coins, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(accountId, normalizedEmail, salt, passwordHash, STARTER_COINS, Date.now());
        return this.issueSession(accountId);
      });
      const session = createAccount();
      return { ...session, account: this.getAccount(accountId) };
    } catch (error) {
      if (String(error.code || '').includes('CONSTRAINT')) {
        throw Object.assign(new Error('Email hiyo tayari imesajiliwa.'), { statusCode: 409 });
      }
      throw error;
    }
  }

  login(email, password) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const account = this.statements.accountByEmail.get(normalizedEmail);
    if (!account || typeof password !== 'string' || password.length > 128) {
      throw Object.assign(new Error('Email au password si sahihi.'), { statusCode: 401 });
    }
    const candidate = scrypt(password, account.password_salt);
    const stored = Buffer.from(account.password_hash, 'hex');
    if (candidate.length !== stored.length || !crypto.timingSafeEqual(candidate, stored)) {
      throw Object.assign(new Error('Email au password si sahihi.'), { statusCode: 401 });
    }
    const createSession = this.db.transaction(() => {
      this.statements.expireSessions.run(Date.now());
      return this.issueSession(account.id);
    });
    const session = createSession();
    return { ...session, account: this.getAccount(account.id) };
  }

  authenticate(token) {
    if (typeof token !== 'string' || token.length < 40 || token.length > 200) return null;
    const session = this.statements.session.get(this.hashToken(token));
    if (!session) return null;
    if (session.expires_at <= Date.now()) {
      this.db.prepare('DELETE FROM account_sessions WHERE token_hash = ?').run(this.hashToken(token));
      return null;
    }
    return this.getAccount(session.account_id);
  }

  logout(token) {
    if (typeof token === 'string') {
      this.db.prepare('DELETE FROM account_sessions WHERE token_hash = ?').run(this.hashToken(token));
    }
  }

  getAccount(accountId) {
    const account = this.statements.accountById.get(accountId);
    if (!account) return null;
    const bots = this.statements.bots.all(accountId).map((bot) => ({
      phoneNumber: bot.phone_number,
      status: bot.status,
      createdAt: bot.created_at,
      updatedAt: bot.updated_at
    }));
    const activeBots = bots.filter((bot) => ACTIVE_BOT_STATES.includes(bot.status)).length;
    return {
      id: account.id,
      email: account.email,
      coins: account.coins,
      activeBots,
      maxBots: MAX_BOTS,
      pairCost: PAIR_COST,
      bots
    };
  }

  reservePair(accountId, phoneNumber) {
    const now = Date.now();
    const reserve = this.db.transaction(() => {
      const account = this.db.prepare('SELECT coins FROM accounts WHERE id = ?').get(accountId);
      if (!account) throw Object.assign(new Error('Account haipatikani. Ingia tena.'), { statusCode: 401 });

      const existing = this.statements.botByPhone.get(phoneNumber);
      if (existing && existing.account_id !== accountId) {
        throw Object.assign(new Error('Namba hii tayari imetengewa account nyingine.'), { statusCode: 409 });
      }
      if (existing && ACTIVE_BOT_STATES.includes(existing.status)) {
        throw Object.assign(new Error('Namba hii tayari ipo kwenye bots zako.'), { statusCode: 409 });
      }

      const activeCount = this.statements.activeCount.get(accountId, ...ACTIVE_BOT_STATES).count;
      if (activeCount >= MAX_BOTS) {
        throw Object.assign(new Error('Account yako imefika kikomo cha bots 2.'), { statusCode: 409 });
      }
      if (account.coins < PAIR_COST) {
        throw Object.assign(new Error('Coins hazitoshi. Pair moja inahitaji coins 50.'), { statusCode: 402 });
      }

      this.db.prepare('UPDATE accounts SET coins = coins - ? WHERE id = ?').run(PAIR_COST, accountId);
      this.db.prepare(`INSERT INTO account_bots(phone_number, account_id, status, charged, created_at, updated_at)
        VALUES (?, ?, 'pending', 1, ?, ?)
        ON CONFLICT(phone_number) DO UPDATE SET status = 'pending', charged = 1, updated_at = excluded.updated_at`)
        .run(phoneNumber, accountId, now, now);
      return this.getAccount(accountId);
    });
    return reserve();
  }

  setBotStatus(phoneNumber, status) {
    this.db.prepare('UPDATE account_bots SET status = ?, updated_at = ? WHERE phone_number = ?')
      .run(status, Date.now(), phoneNumber);
  }

  refundFailedPair(accountId, phoneNumber) {
    const refund = this.db.transaction(() => {
      const bot = this.statements.botByPhone.get(phoneNumber);
      if (!bot || bot.account_id !== accountId || !bot.charged || bot.status === 'connected' || bot.status === 'waiting-for-link') return false;
      this.db.prepare('UPDATE accounts SET coins = coins + ? WHERE id = ?').run(PAIR_COST, accountId);
      this.db.prepare('DELETE FROM account_bots WHERE phone_number = ? AND account_id = ?').run(phoneNumber, accountId);
      return true;
    });
    return refund();
  }

  close() {
    this.db.close();
  }
}
