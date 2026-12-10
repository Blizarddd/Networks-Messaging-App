// client/connection.js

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
            this.credentials = null; // { user, pass, mode }
            this.isJoinedOnSocket = false;
            this.lastServerTrafficAt = Date.now();
            this.backoffMs = INITIAL_BACKOFF_MS;
            this.reconnectTimer = null;

            this._bindBrowserNetworkEvents();
            this._startWatchdog();
        }

        setAdapter(newAdapter) {
            if (this.adapter.protoKey === newAdapter.protoKey) return;
            this.adapter = newAdapter;
            this.forceReconnect();
        }

        authenticate({ user, pass, mode }) {
            this.credentials = { user, pass, mode };
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                this._sendRaw({ type: 'join', user, pass, mode });
                return;
            }
            this.connect();
        }

        createGroup(groupName, members) {
            return this._sendRaw({ type: 'group_create', group: groupName, members });
        }

        connect() {
            if (
                this.ws &&
                (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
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

                if (this.credentials) {
                    this._sendRaw({
                        type: 'join',
                        user: this.credentials.user,
                        pass: this.credentials.pass,
                        // After initial registration succeeds, subsequent reconnects log in!
                        mode: this.state.myUser ? 'login' : this.credentials.mode,
                    });
                }
            };

            this.ws.onmessage = (event) => {
                this.lastServerTrafficAt = Date.now();
                const msg = this.adapter.decode(String(event.data));
                this._handleIncoming(msg);
            };

            this.ws.onclose = () => {
                this.isJoinedOnSocket = false;
                this.ws = null;
                const offline = navigator.onLine === false;
                this.cb.onStatusChange(
                    offline ? 'offline' : 'reconnecting',
                    offline ? 'Offline (waiting for Wi-Fi...)' : 'Reconnecting...'
                );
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

        _sendRaw(obj) {
            if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
            try {
                this.ws.send(this.adapter.encode(obj));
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
                    if (this.credentials) this.credentials.mode = 'login';
                    if (Array.isArray(msg.users)) this.state.updateOnlineUsers(msg.users);
                    this.cb.onJoined(msg.user);
                    this._sendRaw({ type: 'sync', last_seq: this.state.cursor });
                    for (const item of this.state.getPendingOutbox()) {
                        this._sendRaw({ type: 'msg', id: item.id, to: item.to, body: item.body });
                    }
                    return;
                case 'users':
                    this.state.updateOnlineUsers(msg.users || []);
                    this.cb.onPresenceUpdate();
                    return;
                case 'groups':
                    this.state.updateGroups(msg.groups || []);
                    this.cb.onPresenceUpdate();
                    return;
                case 'ack':
                    if (this.state.acknowledgeMessage(msg.id)) this.cb.onAck(msg.id);
                    return;
                case 'dlv': {
                    const res = this.state.receiveDelivery(msg);
                    if (res.accepted) this.cb.onDelivery(res.peer, res.record);
                    return;
                }
                case 'err':
                    if (!this.state.myUser) {
                        this.credentials = null;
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
            setInterval(() => {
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