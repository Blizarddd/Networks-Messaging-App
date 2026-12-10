// server/net/connectionManager.js

/**
 * TRANSPORT / SESSION CONNECTION MANAGER
 * Responsibilities:
 *  1. Assigns every WebSocket connection a unique internal ID and tracks presence.
 *  2. Enforces unique active usernames while allowing a phone recovering from
 *     Airplane Mode (same LAN IP) to replace its stale ghost socket immediately.
 *  3. Application-level Heartbeat: sends PING every 2s and evicts silent/dead
 *     connections after 6s (catches Airplane Mode drops in <10s per rubric).
 *  4. Graceful closed/errored socket cleanup (idempotent, never crashes server).
 */

const WebSocket = require('ws');
const { encodeFrame, getProtocolLabel } = require('./protocolBridge');

const HEARTBEAT_INTERVAL_MS = 2000;
const HEARTBEAT_TIMEOUT_MS = 6000;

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

        // connId -> { connId, ws, protoKey, remoteIp, user, connectedAt, lastPong, lastRttMs }
        this.connections = new Map();

        // username -> Set<connId>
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

        ws.on('close', () => {
            this.removeConnection(connId, 'socket closed');
        });

        ws.on('error', (err) => {
            console.error(`[WS ERROR]   Conn #${connId}: ${err.message}`);
            this.removeConnection(connId, 'socket error');
        });

        return conn;
    }

    /**
     * Attempts to bind `username` to `connId`.
     * Rejects duplicate active names from other phones or second open local tabs,
     * while allowing the same LAN phone IP to replace its own ghost socket after Airplane Mode.
     */
    tryBindUser(connId, username) {
        const conn = this.connections.get(connId);
        if (!conn) return { ok: false, reason: 'Connection no longer open' };

        if (conn.user === username) {
            return { ok: true };
        }

        const existingIds = this.userSockets.get(username);
        if (existingIds && existingIds.size > 0) {
            const staleSamePhoneIds = [];

            for (const otherId of existingIds) {
                if (otherId === connId) continue;
                const otherConn = this.connections.get(otherId);
                if (!otherConn || otherConn.ws.readyState !== WebSocket.OPEN) {
                    staleSamePhoneIds.push(otherId);
                    continue;
                }

                const sameLanPhone =
                    !isLoopbackIp(conn.remoteIp) && conn.remoteIp === otherConn.remoteIp;

                if (sameLanPhone) {
                    staleSamePhoneIds.push(otherId);
                } else {
                    return {
                        ok: false,
                        reason: `Username "${username}" is already online. Choose another name.`,
                    };
                }
            }

            for (const staleId of staleSamePhoneIds) {
                this.removeConnection(staleId, 'replaced by reconnecting phone');
            }
        }

        // Unbind old username if this socket previously joined under another name
        if (conn.user && this.userSockets.has(conn.user)) {
            const prevSet = this.userSockets.get(conn.user);
            prevSet.delete(connId);
            if (prevSet.size === 0) this.userSockets.delete(conn.user);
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
        if (!conn || !conn.ws || conn.ws.readyState !== WebSocket.OPEN) {
            return false;
        }

        try {
            const wireFrame = encodeFrame(conn.protoKey, messageObj);
            const byteLength = Buffer.byteLength(wireFrame, 'utf8');
            conn.ws.send(wireFrame);
            this.metrics.recordBytes(byteLength);
            return true;
        } catch (err) {
            console.error(`[SEND ERROR] Conn #${conn.connId}: ${err.message}`);
            this.removeConnection(conn.connId, 'send failure');
            return false;
        }
    }

    sendToUser(username, messageObj) {
        const connIds = this.userSockets.get(username);
        if (!connIds || connIds.size === 0) return 0;

        let deliveredCount = 0;
        for (const connId of connIds) {
            const conn = this.connections.get(connId);
            if (this.safeSend(conn, messageObj)) {
                deliveredCount++;
            }
        }
        return deliveredCount;
    }

    broadcastPresence() {
        const onlineUsers = this.getOnlineUsers();
        const presenceMsg = { type: 'users', users: onlineUsers };

        for (const conn of this.connections.values()) {
            if (conn.user) {
                this.safeSend(conn, presenceMsg);
            }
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
            if (
                conn.ws.readyState === WebSocket.OPEN ||
                conn.ws.readyState === WebSocket.CONNECTING
            ) {
                conn.ws.terminate();
            }
        } catch (_) { }

        console.log(
            `[DISCONNECT] Conn #${connId} (${conn.user || 'unjoined'}) removed (${reason}) | Active: ${this.metrics.activeConnections}`
        );

        if (presenceChanged) {
            this.broadcastPresence();
        }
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
                    if (conn.ws.readyState === WebSocket.OPEN) {
                        conn.ws.ping();
                    }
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