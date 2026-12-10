// JavaScript source code
// client/state.js

/**
 * CLIENT STATE STORE (Per-Peer Chat Logs, Reliability Cursor & Outbox)
 * Responsibilities:
 *  1. Stores completely separate chat logs per peer (`Map<peerName, Array<Message>>`).
 *  2. Remembers the highest received inbox `seq` (`cursor`) and deduplicates by
 *     both `seq` and message `id` so offline resync never shows duplicate messages.
 *  3. Maintains an `outbox` of unacknowledged messages ('sending...') so they can
 *     be retried idempotently after a dropped connection and marked 'sent' on ACK.
 */

window.ChatApp = window.ChatApp || {};

(function () {
    function generateMessageId() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            return window.crypto.randomUUID();
        }
        return 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9);
    }

    class ChatState {
        constructor() {
            this.myUser = '';
            this.activePeer = '';

            // Highest inbox sequence number received from server (Phase 5 cursor)
            this.cursor = 0;
            this.seenSeq = new Set();
            this.seenIds = new Set();

            // peerUsername -> Array<{ id, seq, from, to, body, ts, status }>
            this.chatsByPeer = new Map();

            // peerUsername -> { username, online, unread, lastPreview, lastTs }
            this.peers = new Map();

            // Unacknowledged outgoing messages: id -> { id, to, body, ts, msgRef }
            this.outbox = new Map();
        }

        setMyUser(username) {
            this.myUser = username;
        }

        /**
         * Updates online/offline flags while keeping offline peers in the list
         * so a user can still open their chat and message them during Airplane Mode!
         */
        updateOnlineUsers(onlineList) {
            const onlineSet = new Set(onlineList || []);

            for (const info of this.peers.values()) {
                info.online = onlineSet.has(info.username);
            }

            for (const user of onlineSet) {
                if (user === this.myUser) continue;
                this.ensurePeer(user, true);
            }
        }

        ensurePeer(peerName, isOnline = false) {
            if (!peerName || peerName === this.myUser) return null;
            if (!this.peers.has(peerName)) {
                this.peers.set(peerName, {
                    username: peerName,
                    online: Boolean(isOnline),
                    unread: 0,
                    lastPreview: '',
                    lastTs: 0,
                });
            } else if (isOnline) {
                this.peers.get(peerName).online = true;
            }

            if (!this.chatsByPeer.has(peerName)) {
                this.chatsByPeer.set(peerName, []);
            }
            return this.peers.get(peerName);
        }

        selectPeer(peerName) {
            if (!peerName || peerName === this.myUser) return;
            this.ensurePeer(peerName);
            this.activePeer = peerName;
            const peerInfo = this.peers.get(peerName);
            if (peerInfo) peerInfo.unread = 0;
        }

        clearActivePeer() {
            this.activePeer = '';
        }

        /**
         * Queues an outgoing message in the outbox marked 'sending' and appends it
         * to ONLY the target recipient's chat log.
         */
        queueOutgoingMessage(to, body) {
            const id = generateMessageId();
            const ts = Date.now();
            const peerInfo = this.ensurePeer(to);

            const msgRecord = {
                id,
                seq: null,
                from: this.myUser,
                to,
                body,
                ts,
                status: 'sending...',
            };

            this.chatsByPeer.get(to).push(msgRecord);
            this.seenIds.add(this.myUser + ':' + id);

            if (peerInfo) {
                peerInfo.lastPreview = body.replace(/\s+/g, ' ').slice(0, 36);
                peerInfo.lastTs = ts;
            }

            this.outbox.set(id, { id, to, body, ts, msgRef: msgRecord });
            return msgRecord;
        }

        /**
         * Marks an outgoing message 'sent' once the server commits and returns ACK(id).
         */
        acknowledgeMessage(id) {
            const pending = this.outbox.get(id);
            if (!pending) return false;
            pending.msgRef.status = 'sent ✓';
            this.outbox.delete(id);
            return true;
        }

        /**
         * Processes an incoming DLV frame from the server.
         * Enforces strict deduplication against `cursor`, `seenSeq`, and `seenIds`.
         * Returns `{ accepted: boolean, peer: string }`.
         */
        receiveDelivery(dlv) {
            const seq = Number(dlv.seq);
            const dedupKey = `${dlv.from}:${dlv.id}`;

            if (Number.isFinite(seq) && (seq <= this.cursor || this.seenSeq.has(seq))) {
                return { accepted: false, peer: dlv.from };
            }
            if (dlv.id && this.seenIds.has(dedupKey)) {
                if (Number.isFinite(seq) && seq > this.cursor) this.cursor = seq;
                return { accepted: false, peer: dlv.from };
            }

            if (Number.isFinite(seq)) {
                this.seenSeq.add(seq);
                if (seq > this.cursor) this.cursor = seq;
            }
            if (dlv.id) {
                this.seenIds.add(dedupKey);
            }

            const peerName = dlv.from === this.myUser ? dlv.to : dlv.from;
            const peerInfo = this.ensurePeer(peerName);

            const record = {
                id: dlv.id,
                seq,
                from: dlv.from,
                to: dlv.to || this.myUser,
                body: dlv.body,
                ts: Number(dlv.ts) || Date.now(),
                status: Number.isFinite(seq) ? `seq #${seq}` : '',
            };

            this.chatsByPeer.get(peerName).push(record);

            if (peerInfo) {
                peerInfo.lastPreview = dlv.body.replace(/\s+/g, ' ').slice(0, 36);
                peerInfo.lastTs = record.ts;
                if (this.activePeer !== peerName) {
                    peerInfo.unread += 1;
                }
            }

            return { accepted: true, peer: peerName, record };
        }

        getPendingOutbox() {
            return Array.from(this.outbox.values());
        }

        getMessagesForActivePeer() {
            if (!this.activePeer) return [];
            return this.chatsByPeer.get(this.activePeer) || [];
        }

        getSortedPeers() {
            return Array.from(this.peers.values()).sort((a, b) => {
                if (a.online !== b.online) return a.online ? -1 : 1;
                if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
                return a.username.localeCompare(b.username);
            });
        }
    }

    window.ChatApp.ChatState = ChatState;
})();