// server/net/connectionManager.js

const WebSocket = require('ws');
const { encodeFrame, getProtocolLabel } = require('./protocolBridge');

const HEARTBEAT_INTERVAL_MS = 2000;
const HEARTBEAT_TIMEOUT_MS = 6000;
const MAX_SEND_BUFFER_BYTES = 4 * 1024 * 1024;

function normalizeIp(rawIp) {
    return String(rawIp || '').replace(/^::ffff:/, '');
}

function isLoopbackIp(ip) {
    return ip === '127.0.0.1' || ip === '::1' || ip === '';
}

class ConnectionManager {
    constructor(metrics) {
        this.metrics = metrics;
        this.nextConnId = 1;
        this.connections = new Map();
        this.userSockets = new Map();
        this.heartbeatTimer = null;
    }

    addConnection(ws, protoKey, remoteAddress = '') {
        const now = Date.now();
        const connId = this.nextConnId++;
        const remoteIp = normalizeIp(remoteAddress);

        const conn = {
            connId,
            ws,
            protoKey,
            remoteIp,
            user: null,
            connectedAt: now,
            lastPong: now,
            lastRttMs: null,
        };

        this.connections.set(connId, conn);
        this.metrics.onConnect();

        console.log(
            `[CONNECT]    Conn #${connId} (${remoteIp || 'local'}) via ${getProtocolLabel(protoKey)} | Active: ${this.metrics.activeConnections}`
        );

        ws.on('pong', () => {
            conn.lastPong = Date.now();
        });
        ws.on('close', () => this.removeConnection(connId, 'socket closed'));
        ws.on('error', (err) => {
            console.error(`[WS ERROR]   Conn #${connId}: ${err.message}`);
            this.removeConnection(connId, 'socket error');
        });

        return conn;
    }

    /**
     * Binds `username` to `connId`.
     * - Password-authenticated users (`isAuthenticated === true`) can log in across
     *   multiple devices simultaneously so a 2nd device syncs full history (Feature 1).
     * - Unauthenticated guest sessions reject duplicate active usernames while still
     *   allowing same-IP Airplane Mode recovery.
     */
    tryBindUser(connId, username, isAuthenticated = false) {
        const conn = this.connections.get(connId);
        if (!conn) return { ok: false, reason: 'Connection closed' };
        if (conn.user === username) return { ok: true };

        const existingIds = this.userSockets.get(username);
        if (!isAuthenticated && existingIds && existingIds.size > 0) {
            const staleIds = [];
            for (const otherId of existingIds) {
                if (otherId === connId) continue;
                const otherConn = this.connections.get(otherId);
                if (!otherConn || otherConn.ws.readyState !== WebSocket.OPEN) {
                    staleIds.push(otherId);
                    continue;
                }
                const samePhone = !isLoopbackIp(conn.remoteIp) && conn.remoteIp === otherConn.remoteIp;
                if (samePhone) staleIds.push(otherId);
                else {
                    return { ok: false, reason: `Username "${username}" is already online.` };
                }
            }
            for (const staleId of staleIds) {
                this.removeConnection(staleId, 'replaced by reconnecting device');
            }
        }

        if (conn.user && this.userSockets.has(conn.user)) {
            const prev = this.userSockets.get(conn.user);
            prev.delete(connId);
            if (prev.size === 0) this.userSockets.delete(conn.user);
        }

        conn.user = username;
        if (!this.userSockets.has(username)) {
            this.userSockets.set(username, new Set());
        }
        this.userSockets.get(username).add(connId);
        return { ok: true };
    }

    handlePong(connId, sentTs) {
        const conn = this.connections.get(connId);
        if (!conn) return;
        const now = Date.now();
        conn.lastPong = now;
        if (Number.isFinite(sentTs) && sentTs > 0 && now >= sentTs) {
            const rtt = now - sentTs;
            conn.lastRttMs = rtt;
            this.metrics.recordLatency(rtt);
        }
    }

    safeSend(conn, messageObj) {
        if (!conn || !conn.ws || conn.ws.readyState !== WebSocket.OPEN) return false;
        if (conn.ws.bufferedAmount > MAX_SEND_BUFFER_BYTES) {
            this.removeConnection(conn.connId, 'send buffer overflow');
            return false;
        }
        try {
            const wireFrame = encodeFrame(conn.protoKey, messageObj);
            conn.ws.send(wireFrame);
            this.metrics.recordBytes(Buffer.byteLength(wireFrame, 'utf8'));
            return true;
        } catch (err) {
            this.removeConnection(conn.connId, 'send failure');
            return false;
        }
    }

    sendToUser(username, messageObj) {
        const connIds = this.userSockets.get(username);
        if (!connIds || connIds.size === 0) return 0;
        let count = 0;
        for (const connId of connIds) {
            const conn = this.connections.get(connId);
            if (this.safeSend(conn, messageObj)) count++;
        }
        return count;
    }

    broadcastPresence() {
        const presenceMsg = { type: 'users', users: this.getOnlineUsers() };
        for (const conn of this.connections.values()) {
            if (conn.user) this.safeSend(conn, presenceMsg);
        }
    }

    getOnlineUsers() {
        return Array.from(this.userSockets.keys()).sort();
    }

    getClientDetails() {
        const list = [];
        for (const conn of this.connections.values()) {
            list.push({
                connId: conn.connId,
                user: conn.user,
                protoKey: conn.protoKey,
                protocol: getProtocolLabel(conn.protoKey),
                lastRttMs: conn.lastRttMs,
                connectedAt: conn.connectedAt,
            });
        }
        return list;
    }

    removeConnection(connId, reason = 'closed') {
        const conn = this.connections.get(connId);
        if (!conn) return;
        this.connections.delete(connId);
        this.metrics.onDisconnect();

        let presenceChanged = false;
        if (conn.user && this.userSockets.has(conn.user)) {
            const set = this.userSockets.get(conn.user);
            set.delete(connId);
            if (set.size === 0) {
                this.userSockets.delete(conn.user);
                presenceChanged = true;
            }
        }

        try {
            if (conn.ws.readyState === WebSocket.OPEN || conn.ws.readyState === WebSocket.CONNECTING) {
                conn.ws.terminate();
            }
        } catch (_) { }

        console.log(
            `[DISCONNECT] Conn #${connId} (${conn.user || 'unjoined'}) removed (${reason}) | Active: ${this.metrics.activeConnections}`
        );
        if (presenceChanged) this.broadcastPresence();
    }

    startHeartbeat() {
        if (this.heartbeatTimer) return;
        this.heartbeatTimer = setInterval(() => {
            const now = Date.now();
            for (const [connId, conn] of this.connections.entries()) {
                if (now - conn.lastPong > HEARTBEAT_TIMEOUT_MS) {
                    this.removeConnection(connId, 'heartbeat timeout > 6s');
                    continue;
                }
                this.safeSend(conn, { type: 'ping', ts: now });
                try {
                    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.ping();
                } catch (_) { }
            }
        }, HEARTBEAT_INTERVAL_MS);
    }

    stopHeartbeat() {
        if (this.heartbeatTimer) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }
}

module.exports = ConnectionManager;
