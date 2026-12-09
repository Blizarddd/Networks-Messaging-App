// server/net/connectionManager.js

/**
 * TRANSPORT / SESSION CONNECTION MANAGER
 * Responsibilities:
 *  1. Assigns every WebSocket connection a unique internal ID and tracks presence.
 *  2. Application-level Heartbeat: sends PING every 2s and evicts silent/dead
 *     connections after 6s (catches Airplane Mode drops in <10s per rubric).
 *  3. Graceful closed/errored socket cleanup (idempotent, never crashes server,
 *     never writes to a closed socket).
 */

const WebSocket = require('ws');
const { encodeFrame, getProtocolLabel } = require('./protocolBridge');

const HEARTBEAT_INTERVAL_MS = 2000; // Send ping every 2 seconds
const HEARTBEAT_TIMEOUT_MS = 6000;  // Declare socket dead if no pong for 6 seconds

class ConnectionManager {
    constructor(metrics) {
        this.metrics = metrics;
        this.nextConnId = 1;

        // connId -> { connId, ws, protoKey, user, connectedAt, lastPong, lastRttMs }
        this.connections = new Map();

        // username -> Set<connId> (supports multi-tab / seamless reconnect before old socket times out)
        this.userSockets = new Map();

        this.heartbeatTimer = null;
    }

    /**
     * Registers a new WebSocket connection and attaches close/error listeners.
     */
    addConnection(ws, protoKey) {
        const now = Date.now();
        const connId = this.nextConnId++;

        const conn = {
            connId,
            ws,
            protoKey,
            user: null,
            connectedAt: now,
            lastPong: now,
            lastRttMs: null,
        };

        this.connections.set(connId, conn);
        this.metrics.onConnect();

        console.log(
            `[CONNECT]    Conn #${connId} joined via ${getProtocolLabel(protoKey)} | Active: ${this.metrics.activeConnections}`
        );

        // Also update liveness if a browser sends a low-level RFC 6455 WebSocket pong frame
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
     * Associates a connected socket with an authenticated/joined username.
     */
    bindUser(connId, username) {
        const conn = this.connections.get(connId);
        if (!conn) return;

        // Remove previous username binding if socket re-joined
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
    }

    /**
     * Handles an application-level PONG(ts) frame from a client.
     */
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

    /**
     * Safely encodes and sends an internal message object to one socket.
     * Never writes to a closing/closed socket and catches any send exceptions.
     */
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

    /**
     * Sends an internal message object to all active sockets of a specific target user.
     * NEVER broadcasts 1-to-1 messages to third-party users.
     */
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

    /**
     * Broadcasts presence list updates ('users' frame) to all joined clients.
     */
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

    /**
     * Idempotent cleanup when a socket closes, errors, or fails heartbeat.
     * Checking `this.connections.has(connId)` first guarantees we NEVER
     * double-decrement activeConnections if both 'error' and 'close' fire.
     */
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
        } catch (_) {
            // Socket already destroyed
        }

        console.log(
            `[DISCONNECT] Conn #${connId} (${conn.user || 'unjoined'}) removed (${reason}) | Active: ${this.metrics.activeConnections}`
        );

        if (presenceChanged) {
            this.broadcastPresence();
        }
    }

    /**
     * Starts the 2-second heartbeat loop that detects silent Airplane Mode drops within 6s.
     */
    startHeartbeat() {
        if (this.heartbeatTimer) return;

        this.heartbeatTimer = setInterval(() => {
            const now = Date.now();

            for (const [connId, conn] of this.connections.entries()) {
                if (now - conn.lastPong > HEARTBEAT_TIMEOUT_MS) {
                    this.removeConnection(connId, 'heartbeat timeout > 6s');
                    continue;
                }

                // Send application-level ping(ts) AND low-level WebSocket ping
                this.safeSend(conn, { type: 'ping', ts: now });
                try {
                    if (conn.ws.readyState === WebSocket.OPEN) {
                        conn.ws.ping();
                    }
                } catch (_) {
                    // Handled on next cycle or error event
                }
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