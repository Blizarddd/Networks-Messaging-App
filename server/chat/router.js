// server/chat/router.js

/**
 * APPLICATION-LAYER MESSAGE ROUTER
 * Processes decoded client frames ('join', 'msg', 'sync', 'ping', 'pong')
 * completely independently of whether the client connected via Protocol A or B.
 */

const { decodeFrame, MAX_BODY_CHARS } = require('../net/protocolBridge');

const USERNAME_REGEX = /^[A-Za-z0-9_]{1,24}$/;

function createRouter({ connManager, store, metrics }) {
    /**
     * Handles a single raw WebSocket message from `conn`.
     * Wrapped in try/catch so a malformed frame from one phone can never crash the server.
     */
    function handleRawFrame(conn, rawBuffer, isBinary) {
        try {
            if (isBinary) {
                connManager.safeSend(conn, {
                    type: 'err',
                    code: 'TEXT_ONLY',
                    text: 'Only UTF-8 text frames are supported',
                });
                return;
            }

            const rawText = rawBuffer.toString('utf8');
            metrics.recordBytes(Buffer.byteLength(rawText, 'utf8'));

            // Any incoming traffic proves the client connection is alive
            conn.lastPong = Date.now();

            const msg = decodeFrame(conn.protoKey, rawText);

            if (msg.type === 'err') {
                connManager.safeSend(conn, msg);
                return;
            }

            switch (msg.type) {
                case 'join':
                    return handleJoin(conn, msg);
                case 'msg':
                    return handleChatMessage(conn, msg);
                case 'sync':
                    return handleSync(conn, msg);
                case 'ping':
                    return connManager.safeSend(conn, { type: 'pong', ts: msg.ts || Date.now() });
                case 'pong':
                    return connManager.handlePong(conn.connId, Number(msg.ts));
                default:
                    return connManager.safeSend(conn, {
                        type: 'err',
                        code: 'UNKNOWN_TYPE',
                        text: `Unsupported message type: ${msg.type}`,
                    });
            }
        } catch (err) {
            console.error(`[ROUTER ERR] Conn #${conn.connId}: ${err.message}`);
            connManager.safeSend(conn, {
                type: 'err',
                code: 'INTERNAL_ERROR',
                text: 'Server failed to process frame',
            });
        }
    }

    function handleJoin(conn, msg) {
        const user = typeof msg.user === 'string' ? msg.user.trim() : '';
        if (!USERNAME_REGEX.test(user)) {
            connManager.safeSend(conn, {
                type: 'err',
                code: 'INVALID_USER',
                text: 'Username must be 1-24 letters, digits, or underscores',
            });
            return;
        }

        const bindResult = connManager.tryBindUser(conn.connId, user);
        if (!bindResult.ok) {
            connManager.safeSend(conn, {
                type: 'err',
                code: 'USERNAME_TAKEN',
                text: bindResult.reason,
            });
            return;
        }

        const latestSeq = store.getLatestSeq(user);
        connManager.safeSend(conn, {
            type: 'joined',
            user,
            users: connManager.getOnlineUsers(),
            last_seq: latestSeq,
        });

        connManager.broadcastPresence();
    }

    function handleChatMessage(conn, msg) {
        if (!conn.user) {
            connManager.safeSend(conn, {
                type: 'err',
                code: 'NOT_JOINED',
                text: 'Send join before sending messages',
            });
            return;
        }

        const id = typeof msg.id === 'string' || typeof msg.id === 'number' ? String(msg.id).trim() : '';
        const to = typeof msg.to === 'string' ? msg.to.trim() : '';
        const body = typeof msg.body === 'string' ? msg.body : '';

        if (!id || id.includes('|')) {
            connManager.safeSend(conn, {
                type: 'err',
                code: 'INVALID_ID',
                text: 'Message id is required and cannot contain pipes',
            });
            return;
        }

        if (!USERNAME_REGEX.test(to)) {
            connManager.safeSend(conn, {
                type: 'err',
                code: 'INVALID_TARGET',
                text: 'Recipient username is invalid',
            });
            return;
        }

        if (body.length === 0 || body.length > MAX_BODY_CHARS) {
            connManager.safeSend(conn, {
                type: 'err',
                code: 'INVALID_BODY_LENGTH',
                text: `Message body must be between 1 and ${MAX_BODY_CHARS} characters`,
            });
            return;
        }

        // 1. STORE FIRST (idempotent on sender + clientId)
        const { duplicated, delivery } = store.saveMessage({
            sender: conn.user,
            clientId: id,
            to,
            body,
            ts: Date.now(),
        });

        // 2. ACKNOWLEDGE SENDER ONLY AFTER STORE COMMITS
        connManager.safeSend(conn, { type: 'ack', id });

        // 3. PUSH TO RECIPIENT ONLY IF NOT A DUPLICATE RETRY
        if (!duplicated) {
            metrics.recordMessage();
            connManager.sendToUser(to, {
                type: 'dlv',
                seq: delivery.seq,
                id: delivery.id,
                from: delivery.from,
                to: delivery.to,
                body: delivery.body,
                ts: delivery.ts,
            });
        }
    }

    function handleSync(conn, msg) {
        if (!conn.user) {
            connManager.safeSend(conn, {
                type: 'err',
                code: 'NOT_JOINED',
                text: 'Send join before syncing',
            });
            return;
        }

        const cursor = Number.isFinite(Number(msg.last_seq)) && Number(msg.last_seq) >= 0
            ? Math.floor(Number(msg.last_seq))
            : 0;

        const missed = store.getInboxAfter(conn.user, cursor);
        for (const item of missed) {
            connManager.safeSend(conn, {
                type: 'dlv',
                seq: item.seq,
                id: item.id,
                from: item.from,
                to: item.to,
                body: item.body,
                ts: item.ts,
            });
        }
    }

    return { handleRawFrame };
}

module.exports = createRouter;