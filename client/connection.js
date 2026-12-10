// client/connection.js

/**
 * CLIENT WEBSOCKET TRANSPORT, WATCHDOG & AUTO-RECONNECT ENGINE
 * Implements Phase 5 client reliability:
 *  - Dynamic `location.host` WebSocket endpoint (zero hardcoded IPs)
 *  - Application-level PING -> PONG heartbeat response
 *  - 1s watchdog timer detecting silent network drops (Airplane Mode) within 6s
 *  - Backoff reconnect (0.5s, 1s, 2s cap) + 'online' & 'visibilitychange' triggers
 *  - Automatic recovery pipeline: open -> join -> sync(cursor) -> retry outbox
 */

window.ChatApp = window.ChatApp || {};

(function () {
    const WATCHDOG_CHECK_MS = 1000;
    const WATCHDOG_TIMEOUT_MS = 6500;
    const INITIAL_BACKOFF_MS = 500;
    const MAX_BACKOFF_MS = 2000;

    class ChatConnection {
        constructor({ adapter, state, callbacks }) {
            this.adapter = adapter;
            this.state = state;
            this.cb = callbacks;

            this.ws = null;
            this.desiredUser = '';
            this.isJoinedOnSocket = false;
            this.lastServerTrafficAt = Date.now();

            this.backoffMs = INITIAL_BACKOFF_MS;
            this.reconnectTimer = null;
            this.watchdogTimer = null;

            this._bindBrowserNetworkEvents();
            this._startWatchdog();
        }

        setAdapter(newAdapter) {
            if (this.adapter.protoKey === newAdapter.protoKey) return;
            this.adapter = newAdapter;
            this.forceReconnect();
        }

        connectAndJoin(username) {
            this.desiredUser = username;
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                this._sendRaw({ type: 'join', user: this.desiredUser });
                return;
            }
            this.connect();
        }

        connect() {
            if (
                this.ws &&
                (this.ws.readyState === WebSocket.OPEN ||
                    this.ws.readyState === WebSocket.CONNECTING)
            ) {
                return;
            }

            clearTimeout(this.reconnectTimer);
            this.isJoinedOnSocket = false;

            const wsScheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
            const url = `${wsScheme}${location.host}/?proto=${this.adapter.protoKey}`;

            this.cb.onStatusChange('reconnecting', `Connecting (${this.adapter.subprotocol})...`);

            try {
                this.ws = new WebSocket(url, this.adapter.subprotocol);
            } catch (_) {
                this._scheduleReconnect();
                return;
            }

            this.ws.onopen = () => {
                this.backoffMs = INITIAL_BACKOFF_MS;
                this.lastServerTrafficAt = Date.now();
                this.cb.onStatusChange('connected', `Connected (${this.adapter.subprotocol})`);

                if (this.desiredUser) {
                    this._sendRaw({ type: 'join', user: this.desiredUser });
                }
            };

            this.ws.onmessage = (event) => {
                this.lastServerTrafficAt = Date.now();
                const msg = this.adapter.decode(String(event.data));
                this._handleIncoming(msg);
            };

            this.ws.onerror = () => {
                // Browser always fires onclose right after onerror
            };

            this.ws.onclose = () => {
                this.isJoinedOnSocket = false;
                this.ws = null;
                const statusType = navigator.onLine === false ? 'offline' : 'reconnecting';
                const statusLabel =
                    navigator.onLine === false ? 'Offline (waiting for Wi-Fi...)' : 'Reconnecting...';
                this.cb.onStatusChange(statusType, statusLabel);
                this._scheduleReconnect();
            };
        }

        forceReconnect() {
            clearTimeout(this.reconnectTimer);
            if (this.ws) {
                const old = this.ws;
                this.ws = null;
                try {
                    old.close();
                } catch (_) { }
            }
            this.connect();
        }

        sendChatMessage(msgRecord) {
            if (!this.isJoinedOnSocket) return false;
            return this._sendRaw({
                type: 'msg',
                id: msgRecord.id,
                to: msgRecord.to,
                body: msgRecord.body,
            });
        }

        _sendRaw(internalObj) {
            if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
            try {
                this.ws.send(this.adapter.encode(internalObj));
                return true;
            } catch (_) {
                return false;
            }
        }

        _handleIncoming(msg) {
            switch (msg.type) {
                case 'ping':
                    this._sendRaw({ type: 'pong', ts: msg.ts });
                    return;

                case 'joined':
                    this.isJoinedOnSocket = true;
                    this.state.setMyUser(msg.user);
                    if (Array.isArray(msg.users)) {
                        this.state.updateOnlineUsers(msg.users);
                    }
                    this.cb.onJoined(msg.user);

                    // 1. Immediately request missed offline messages above our cursor
                    this._sendRaw({ type: 'sync', last_seq: this.state.cursor });

                    // 2. Retry any unacknowledged messages sitting in the outbox (same ID prevents duplicates)
                    for (const item of this.state.getPendingOutbox()) {
                        this._sendRaw({
                            type: 'msg',
                            id: item.id,
                            to: item.to,
                            body: item.body,
                        });
                    }
                    return;

                case 'users':
                    this.state.updateOnlineUsers(msg.users || []);
                    this.cb.onPresenceUpdate();
                    return;

                case 'ack':
                    if (this.state.acknowledgeMessage(msg.id)) {
                        this.cb.onAck(msg.id);
                    }
                    return;

                case 'dlv': {
                    const result = this.state.receiveDelivery(msg);
                    if (result.accepted) {
                        this.cb.onDelivery(result.peer, result.record);
                    }
                    return;
                }

                case 'err':
                    if (msg.code === 'USERNAME_TAKEN' || msg.code === 'INVALID_USER') {
                        this.desiredUser = '';
                        this.isJoinedOnSocket = false;
                    }
                    this.cb.onServerError(msg.code, msg.text);
                    return;
            }
        }

        _scheduleReconnect() {
            clearTimeout(this.reconnectTimer);
            const wait = this.backoffMs;
            this.backoffMs = Math.min(MAX_BACKOFF_MS, this.backoffMs * 2);
            this.reconnectTimer = setTimeout(() => this.connect(), wait);
        }

        _startWatchdog() {
            this.watchdogTimer = setInterval(() => {
                if (
                    this.ws &&
                    this.ws.readyState === WebSocket.OPEN &&
                    Date.now() - this.lastServerTrafficAt > WATCHDOG_TIMEOUT_MS
                ) {
                    this.forceReconnect();
                }
            }, WATCHDOG_CHECK_MS);
        }

        _bindBrowserNetworkEvents() {
            window.addEventListener('online', () => {
                this.backoffMs = INITIAL_BACKOFF_MS;
                this.connect();
            });

            document.addEventListener('visibilitychange', () => {
                if (!document.hidden) {
                    this.backoffMs = INITIAL_BACKOFF_MS;
                    this.connect();
                }
            });
        }
    }

    window.ChatApp.ChatConnection = ChatConnection;
})();