// server/storage/sqliteStore.js

/**
 * PERSISTENT SQLITE STORAGE, USER AUTHENTICATION & GROUP CHAT (Member 4 Scope)
 * Built on Node.js native `node:sqlite` (WAL mode) and `node:crypto` (scrypt):
 *  - Feature 1: User registration + login with per-user random 16-byte salt & scrypt hash
 *               (passwords never stored/logged in plain text) + full persistent history.
 *  - Feature 2: Multi-user group chat (3+ members) with per-member inbox fan-out so
 *               offline members sync missed group messages via cursor exactly once.
 */

const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DB_PATH = path.join(__dirname, 'chat.db');

function hashPassword(plainPassword, saltHex) {
    return crypto.scryptSync(String(plainPassword), saltHex, 64).toString('hex');
}

function verifyPassword(plainPassword, saltHex, expectedHashHex) {
    const actual = Buffer.from(hashPassword(plainPassword, saltHex), 'hex');
    const expected = Buffer.from(expectedHashHex, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

class SqliteStore {
    constructor(options = {}) {
        const useMemory = options.inMemory === true || process.env.USE_MEMORY_DB === '1';
        this.dbLocation = useMemory ? ':memory:' : options.dbPath || DEFAULT_DB_PATH;
        this.db = new DatabaseSync(this.dbLocation);

        this._initSchema();
        this._prepareStatements();

        if (options.seed !== false) {
            this.seedDemoData();
        }
    }

    _initSchema() {
        this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        username TEXT PRIMARY KEY,
        salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS groups (
        group_id TEXT PRIMARY KEY,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS group_members (
        group_id TEXT NOT NULL,
        username TEXT NOT NULL,
        PRIMARY KEY (group_id, username),
        FOREIGN KEY (group_id) REFERENCES groups(group_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender TEXT NOT NULL,
        client_id TEXT NOT NULL,
        target TEXT NOT NULL,
        is_group INTEGER NOT NULL DEFAULT 0,
        body TEXT NOT NULL,
        ts INTEGER NOT NULL,
        UNIQUE(sender, client_id)
      );

      CREATE TABLE IF NOT EXISTS inbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        recipient TEXT NOT NULL,
        msg_id INTEGER NOT NULL,
        FOREIGN KEY (msg_id) REFERENCES messages(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_inbox_recipient_seq ON inbox(recipient, seq);
    `);
    }

    _prepareStatements() {
        this.stmtGetUser = this.db.prepare(
            'SELECT username, salt, password_hash FROM users WHERE username = ?'
        );
        this.stmtInsertUser = this.db.prepare(
            'INSERT INTO users (username, salt, password_hash, created_at) VALUES (?, ?, ?, ?)'
        );

        this.stmtGetGroup = this.db.prepare(
            'SELECT group_id, created_by FROM groups WHERE group_id = ?'
        );
        this.stmtInsertGroup = this.db.prepare(
            'INSERT INTO groups (group_id, created_by, created_at) VALUES (?, ?, ?)'
        );
        this.stmtInsertGroupMember = this.db.prepare(
            'INSERT OR IGNORE INTO group_members (group_id, username) VALUES (?, ?)'
        );
        this.stmtGetGroupMembers = this.db.prepare(
            'SELECT username FROM group_members WHERE group_id = ? ORDER BY username ASC'
        );
        this.stmtGetUserGroups = this.db.prepare(
            'SELECT group_id FROM group_members WHERE username = ? ORDER BY group_id ASC'
        );

        this.stmtInsertMsg = this.db.prepare(
            'INSERT OR IGNORE INTO messages (sender, client_id, target, is_group, body, ts) VALUES (?, ?, ?, ?, ?, ?)'
        );
        this.stmtInsertInbox = this.db.prepare(
            'INSERT INTO inbox (recipient, msg_id) VALUES (?, ?)'
        );
        this.stmtGetInboxAfter = this.db.prepare(`
      SELECT
        i.seq AS seq,
        m.client_id AS id,
        m.sender AS "from",
        m.target AS "to",
        m.is_group AS isGroup,
        m.body AS body,
        m.ts AS ts
      FROM inbox i
      JOIN messages m ON m.id = i.msg_id
      WHERE i.recipient = ? AND i.seq > ?
      ORDER BY i.seq ASC
    `);
        this.stmtGetLatestSeq = this.db.prepare(
            'SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM inbox WHERE recipient = ?'
        );
    }

    /**
     * Seeds test accounts (password: pass1234) and a 4-member group (`grp_team`)
     * so the live 5-minute TA demo can begin immediately without manual setup delay.
     */
    seedDemoData() {
        const demoUsers = ['ziad', 'yassin', 'khaled', 'nasr'];
        for (const u of demoUsers) {
            if (!this.stmtGetUser.get(u)) {
                this.registerUser(u, 'pass1234');
            }
        }
        if (!this.stmtGetGroup.get('grp_team')) {
            this.createGroup('grp_team', demoUsers, 'ziad');
        }
    }

    registerUser(username, password) {
        if (!password || String(password).length < 4) {
            return { ok: false, code: 'WEAK_PASSWORD', text: 'Password must be at least 4 characters' };
        }
        if (this.stmtGetUser.get(username)) {
            return { ok: false, code: 'USER_EXISTS', text: `Username "${username}" is already registered` };
        }

        const salt = crypto.randomBytes(16).toString('hex');
        const passwordHash = hashPassword(password, salt);
        this.stmtInsertUser.run(username, salt, passwordHash, Date.now());
        return { ok: true, authenticated: true };
    }

    authenticate(username, password, mode = 'auto') {
        const cleanMode = String(mode || 'auto').toLowerCase();
        const existing = this.stmtGetUser.get(username);

        if (cleanMode === 'register') {
            return this.registerUser(username, password);
        }

        if (cleanMode === 'login') {
            if (!existing) {
                return { ok: false, code: 'NO_SUCH_USER', text: `User "${username}" not found. Please register first.` };
            }
            if (!password || !verifyPassword(password, existing.salt, existing.password_hash)) {
                return { ok: false, code: 'AUTH_FAILED', text: 'Invalid username or password' };
            }
            return { ok: true, authenticated: true };
        }

        // 'auto' mode: protects registered accounts while permitting ephemeral load-test bots
        if (existing) {
            if (!password || !verifyPassword(password, existing.salt, existing.password_hash)) {
                return { ok: false, code: 'AUTH_FAILED', text: 'Password required or invalid for registered account' };
            }
            return { ok: true, authenticated: true };
        }

        if (password) {
            return this.registerUser(username, password);
        }
        return { ok: true, authenticated: false };
    }

    createGroup(rawGroupName, membersList, creator) {
        const stripped = String(rawGroupName || '').trim().replace(/^#+|^grp_/i, '');
        if (!/^[A-Za-z0-9_]{2,20}$/.test(stripped)) {
            return {
                ok: false,
                code: 'INVALID_GROUP',
                text: 'Group name must be 2-20 letters, digits, or underscores',
            };
        }

        const groupId = `grp_${stripped.toLowerCase()}`;
        if (this.stmtGetGroup.get(groupId)) {
            return { ok: false, code: 'GROUP_EXISTS', text: `Group "${groupId}" already exists` };
        }

        const uniqueMembers = Array.from(
            new Set([creator, ...(Array.isArray(membersList) ? membersList : [])].map((m) => String(m).trim()).filter(Boolean))
        );

        if (uniqueMembers.length < 3) {
            return {
                ok: false,
                code: 'GROUP_TOO_SMALL',
                text: 'A group must include at least 3 members (including you)',
            };
            
        }
        const unknown = uniqueMembers.filter((m) => !this.stmtGetUser.get(m));
        if (unknown.length > 0) {
            return { ok: false, code: 'UNKNOWN_MEMBER', text: `Not registered: ${unknown.join(', ')}` };
        }
        
        this.db.exec('BEGIN IMMEDIATE');
        try {
            this.stmtInsertGroup.run(groupId, creator, Date.now());
            for (const member of uniqueMembers) {
                this.stmtInsertGroupMember.run(groupId, member);
            }
            this.db.exec('COMMIT');
        } catch (err) {
            this.db.exec('ROLLBACK');
            return { ok: false, code: 'DB_ERROR', text: err.message };
        }

        return { ok: true, group: { id: groupId, members: uniqueMembers } };
    }

    getGroupMembers(groupId) {
        return this.stmtGetGroupMembers.all(groupId).map((r) => r.username);
    }

    getGroupsForUser(username) {
        const rows = this.stmtGetUserGroups.all(username);
        return rows.map((r) => ({
            id: r.group_id,
            members: this.getGroupMembers(r.group_id),
        }));
    }

    /**
     * Transactionally stores a 1-to-1 or group message BEFORE returning for ACK.
     * Deduplicates on UNIQUE(sender, client_id) and fans out ordered `seq` inbox rows.
     */
    saveMessage({ sender, clientId, to, body, ts }) {
        const groupRow = this.stmtGetGroup.get(to);
        const isGroup = Boolean(groupRow);
        let recipients = [];

        if (isGroup) {
            const members = this.getGroupMembers(to);
            if (!members.includes(sender)) {
                return {
                    error: { code: 'NOT_GROUP_MEMBER', text: `You are not a member of ${to}` },
                };
            }
            recipients = members;
        } else {
            // Include sender's inbox so logging in on a 2nd device replays sent + received history
            recipients = sender === to ? [to] : [to, sender];
        }

        this.db.exec('BEGIN IMMEDIATE');
        try {
            const ins = this.stmtInsertMsg.run(sender, clientId, to, isGroup ? 1 : 0, body, ts);
            if (ins.changes === 0) {
                this.db.exec('COMMIT');
                return { duplicated: true, deliveries: [] };
            }

            const msgRowId = Number(ins.lastInsertRowid);
            const deliveries = [];

            for (const recipient of recipients) {
                const inboxRes = this.stmtInsertInbox.run(recipient, msgRowId);
                deliveries.push({
                    recipient,
                    seq: Number(inboxRes.lastInsertRowid),
                    id: clientId,
                    from: sender,
                    to,
                    isGroup,
                    body,
                    ts,
                });
            }

            this.db.exec('COMMIT');
            return { duplicated: false, deliveries };
        } catch (err) {
            this.db.exec('ROLLBACK');
            throw err;
        }
    }

    getInboxAfter(recipient, lastSeq = 0) {
        return this.stmtGetInboxAfter.all(recipient, lastSeq).map((row) => ({
            seq: Number(row.seq),
            id: row.id,
            from: row.from,
            to: row.to,
            isGroup: Boolean(row.isGroup),
            body: row.body,
            ts: Number(row.ts),
        }));
    }

    getLatestSeq(recipient) {
        const row = this.stmtGetLatestSeq.get(recipient);
        return row ? Number(row.maxSeq) : 0;
    }

    close() {
        try {
            this.db.close();
        } catch (_) { }
    }
}

module.exports = SqliteStore;
