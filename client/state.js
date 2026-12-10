// client/state.js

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
            this.cursor = 0;
            this.seenSeq = new Set();
            this.seenIds = new Set();

            // targetId (username OR grp_name) -> Array<Message>
            this.chatsByPeer = new Map();
            // targetId -> { username, isGroup, members, online, unread, lastPreview, lastTs }
            this.peers = new Map();
            this.outbox = new Map();
        }

        setMyUser(username) {
            this.myUser = username;
        }

        updateOnlineUsers(onlineList) {
            const onlineSet = new Set(onlineList || []);
            for (const info of this.peers.values()) {
                if (!info.isGroup) info.online = onlineSet.has(info.username);
            }
            for (const user of onlineSet) {
                if (user === this.myUser) continue;
                this.ensurePeer(user, true, false);
            }
        }

        updateGroups(groupsList) {
            for (const g of groupsList || []) {
                const info = this.ensurePeer(g.id, true, true);
                if (info) info.members = g.members || [];
            }
        }

        ensurePeer(peerName, isOnline = false, isGroup = false) {
            if (!peerName || peerName === this.myUser) return null;
            const groupFlag = Boolean(isGroup || peerName.startsWith('grp_'));

            if (!this.peers.has(peerName)) {
                this.peers.set(peerName, {
                    username: peerName,
                    isGroup: groupFlag,
                    members: [],
                    online: groupFlag ? true : Boolean(isOnline),
                    unread: 0,
                    lastPreview: '',
                    lastTs: 0,
                });
            } else {
                const p = this.peers.get(peerName);
                if (groupFlag) {
                    p.isGroup = true;
                    p.online = true;
                } else if (isOnline) {
                    p.online = true;
                }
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
            const info = this.peers.get(peerName);
            if (info) info.unread = 0;
        }

        clearActivePeer() {
            this.activePeer = '';
        }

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
            this.seenIds.add(`${this.myUser}:${id}`);

            if (peerInfo) {
                peerInfo.lastPreview = body.replace(/\s+/g, ' ').slice(0, 36);
                peerInfo.lastTs = ts;
            }

            this.outbox.set(id, { id, to, body, ts, msgRef: msgRecord });
            return msgRecord;
        }

        acknowledgeMessage(id) {
            const pending = this.outbox.get(id);
            if (!pending) return false;
            pending.msgRef.status = 'sent ✓';
            this.outbox.delete(id);
            return true;
        }

        receiveDelivery(dlv) {
            const seq = Number(dlv.seq);
            const dedupKey = `${dlv.from}:${dlv.id}`;

            if (Number.isFinite(seq) && (seq <= this.cursor || this.seenSeq.has(seq))) {
                return { accepted: false };
            }
            if (dlv.id && this.seenIds.has(dedupKey)) {
                if (Number.isFinite(seq) && seq > this.cursor) this.cursor = seq;
                return { accepted: false };
            }

            if (Number.isFinite(seq)) {
                this.seenSeq.add(seq);
                if (seq > this.cursor) this.cursor = seq;
            }
            if (dlv.id) this.seenIds.add(dedupKey);

            // Keep group messages strictly isolated under the group ID (`grp_...`)!
            const isGroupMsg = Boolean(dlv.isGroup || (dlv.to && dlv.to.startsWith('grp_')));
            const chatKey = isGroupMsg
                ? dlv.to
                : dlv.from === this.myUser
                    ? dlv.to
                    : dlv.from;

            if (!chatKey) return { accepted: false };
            const peerInfo = this.ensurePeer(chatKey, false, isGroupMsg);

            const record = {
                id: dlv.id,
                seq,
                from: dlv.from,
                to: dlv.to || this.myUser,
                isGroup: isGroupMsg,
                body: dlv.body,
                ts: Number(dlv.ts) || Date.now(),
                status: Number.isFinite(seq) ? `seq #${seq}` : '',
            };

            this.chatsByPeer.get(chatKey).push(record);

            if (peerInfo) {
                const prefix = isGroupMsg ? `${dlv.from}: ` : '';
                peerInfo.lastPreview = (prefix + dlv.body).replace(/\s+/g, ' ').slice(0, 36);
                peerInfo.lastTs = record.ts;
                if (this.activePeer !== chatKey) peerInfo.unread += 1;
            }

            return { accepted: true, peer: chatKey, record };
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
                if (a.isGroup !== b.isGroup) return a.isGroup ? -1 : 1;
                if (a.online !== b.online) return a.online ? -1 : 1;
                if (b.lastTs !== a.lastTs) return b.lastTs - a.lastTs;
                return a.username.localeCompare(b.username);
            });
        }
    }

    window.ChatApp.ChatState = ChatState;
})();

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