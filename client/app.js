// client/app.js

/**
 * MAIN PHONE WEB CLIENT UI CONTROLLER
 * Wires DOM events, per-peer chat log switching, unread badges, auto-scrolling,
 * and XSS/encapsulation-safe `textContent` message rendering.
 */

(function () {
    const { createProtocolAdapter, ChatState, ChatConnection, initQrModal } = window.ChatApp;

    // Read initial protocol choice from URL (?proto=a or ?proto=b)
    const urlParams = new URLSearchParams(location.search);
    const initialProtoKey =
        (urlParams.get('proto') || 'a').toLowerCase() === 'b' ? 'b' : 'a';

    const state = new ChatState();
    let adapter = createProtocolAdapter(initialProtoKey);

    // DOM Elements
    const activeProtoBadge = document.getElementById('activeProtoBadge');
    const connStatusPill = document.getElementById('connStatusPill');
    const connStatusText = document.getElementById('connStatusText');

    const joinView = document.getElementById('joinView');
    const joinForm = document.getElementById('joinForm');
    const joinErrorBox = document.getElementById('joinErrorBox');
    const usernameInput = document.getElementById('usernameInput');
    const protocolSelect = document.getElementById('protocolSelect');

    const chatWorkspace = document.getElementById('chatWorkspace');
    const currentUserLabel = document.getElementById('currentUserLabel');
    const startChatForm = document.getElementById('startChatForm');
    const directPeerInput = document.getElementById('directPeerInput');
    const peerListEl = document.getElementById('peerList');

    const mobileBackBtn = document.getElementById('mobileBackBtn');
    const activePeerTitle = document.getElementById('activePeerTitle');
    const activePeerStatus = document.getElementById('activePeerStatus');
    const messagesContainer = document.getElementById('messagesContainer');
    const composerForm = document.getElementById('composerForm');
    const messageInput = document.getElementById('messageInput');
    const sendMsgBtn = document.getElementById('sendMsgBtn');

    protocolSelect.value = adapter.protoKey;
    updateProtocolBadge();

    function updateProtocolBadge() {
        activeProtoBadge.textContent =
            adapter.protoKey === 'b' ? 'Proto B (Pipe)' : 'Proto A (JSON)';
    }

    function showJoinError(message) {
        joinErrorBox.textContent = message;
        joinErrorBox.style.display = message ? 'block' : 'none';
    }

    function formatTime(ts) {
        try {
            return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch (_) {
            return '';
        }
    }

    /**
     * Renders the left/mobile contact list with online indicators and unread counters.
     */
    function renderPeerList() {
        peerListEl.textContent = '';
        const peers = state.getSortedPeers();

        if (peers.length === 0) {
            const empty = document.createElement('li');
            empty.className = 'peer-empty';
            empty.textContent =
                'No other users online yet. Open a second phone/tab or type a username above to queue offline messages.';
            peerListEl.appendChild(empty);
            return;
        }

        for (const peer of peers) {
            const li = document.createElement('li');
            li.className = 'peer-item' + (peer.username === state.activePeer ? ' active' : '');

            const main = document.createElement('div');
            main.className = 'peer-main';

            const nameRow = document.createElement('div');
            nameRow.className = 'peer-name-row';

            const dot = document.createElement('span');
            dot.className = 'presence-dot' + (peer.online ? ' online' : '');

            const nameSpan = document.createElement('span');
            nameSpan.textContent = peer.username;

            nameRow.append(dot, nameSpan);

            const preview = document.createElement('div');
            preview.className = 'peer-preview';
            preview.textContent =
                peer.lastPreview || (peer.online ? 'Online — tap to chat' : 'Offline — messages will sync');

            main.append(nameRow, preview);
            li.appendChild(main);

            if (peer.unread > 0) {
                const badge = document.createElement('span');
                badge.className = 'unread-badge';
                badge.textContent = String(peer.unread);
                li.appendChild(badge);
            }

            li.addEventListener('click', () => openConversation(peer.username));
            peerListEl.appendChild(li);
        }
    }

    /**
     * Switches the visible chat log to `peerUsername` with zero network reload.
     */
    function openConversation(peerUsername) {
        state.selectPeer(peerUsername);
        chatWorkspace.classList.add('chat-open');

        messageInput.disabled = false;
        sendMsgBtn.disabled = false;

        renderChatHeader();
        renderPeerList();
        renderMessages(true);
        messageInput.focus();
    }

    function renderChatHeader() {
        if (!state.activePeer) {
            activePeerTitle.textContent = 'Select a user to chat';
            activePeerStatus.textContent = 'Each user has an isolated chat log';
            return;
        }

        const info = state.peers.get(state.activePeer);
        activePeerTitle.textContent = state.activePeer;
        activePeerStatus.textContent =
            info && info.online
                ? 'Online • real-time delivery'
                : 'Offline • messages stored & synced automatically on reconnect';
    }

    /**
     * Renders messages for ONLY the currently selected peer using strict `textContent`.
     */
    function renderMessages(scrollToBottom = true) {
        messagesContainer.textContent = '';

        if (!state.activePeer) {
            const box = document.createElement('div');
            box.className = 'placeholder-box';
            box.textContent =
                'Tap an online user (or type a username) to open your 1-to-1 chat log.';
            messagesContainer.appendChild(box);
            return;
        }

        const list = state.getMessagesForActivePeer();
        if (list.length === 0) {
            const box = document.createElement('div');
            box.className = 'placeholder-box';
            box.textContent = `No messages with ${state.activePeer} yet. Say hello!`;
            messagesContainer.appendChild(box);
            return;
        }

        for (const msg of list) {
            const bubble = document.createElement('div');
            const isMine = msg.from === state.myUser;
            bubble.className = 'msg-bubble' + (isMine ? ' mine' : '');

            // CRITICAL ENCAPSULATION RULE: Always use textContent (NEVER innerHTML)
            const bodyEl = document.createElement('div');
            bodyEl.className = 'msg-text';
            bodyEl.textContent = msg.body;

            const metaEl = document.createElement('div');
            metaEl.className = 'msg-meta';
            const timePart = formatTime(msg.ts);
            const statusPart = msg.status ? ` • ${msg.status}` : '';
            metaEl.textContent = `${timePart}${statusPart}`;

            bubble.append(bodyEl, metaEl);
            messagesContainer.appendChild(bubble);
        }

        if (scrollToBottom) {
            messagesContainer.scrollTop = messagesContainer.scrollHeight;
        }
    }

    function submitCurrentMessage() {
        if (!state.activePeer || !state.myUser) return;
        const body = messageInput.value;
        if (!body || body.length === 0) return;

        const record = state.queueOutgoingMessage(state.activePeer, body);
        connection.sendChatMessage(record);

        messageInput.value = '';
        renderPeerList();
        renderMessages(true);
    }

    // Initialize WebSocket Connection Manager
    const connection = new ChatConnection({
        adapter,
        state,
        callbacks: {
            onStatusChange(kind, text) {
                connStatusText.textContent = text;
                connStatusPill.className = 'conn-pill';
                if (kind === 'connected') connStatusPill.classList.add('connected');
                else if (kind === 'offline') connStatusPill.classList.add('offline');
            },

            onJoined(username) {
                showJoinError('');
                joinView.style.display = 'none';
                chatWorkspace.style.display = 'flex';
                currentUserLabel.textContent = username;
                renderPeerList();
                renderChatHeader();
            },

            onPresenceUpdate() {
                renderPeerList();
                renderChatHeader();
            },

            onAck() {
                renderMessages(false);
            },

            onDelivery(peer) {
                renderPeerList();
                if (state.activePeer === peer) {
                    renderMessages(true);
                }
            },

            onServerError(code, text) {
                if (!state.myUser) {
                    showJoinError(`${text} (${code})`);
                } else {
                    alert(`${code}: ${text}`);
                }
            },
        },
    });

    // UI Event Listeners
    protocolSelect.addEventListener('change', () => {
        const nextKey = protocolSelect.value === 'b' ? 'b' : 'a';
        const nextUrl = new URL(location.href);
        nextUrl.searchParams.set('proto', nextKey);
        history.replaceState(null, '', nextUrl.toString());

        adapter = createProtocolAdapter(nextKey);
        updateProtocolBadge();
        connection.setAdapter(adapter);
    });

    joinForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const cleanUser = usernameInput.value.trim();
        if (!/^[A-Za-z0-9_]{1,24}$/.test(cleanUser)) {
            showJoinError('Use 1–24 letters, digits, or underscores (no spaces or pipes).');
            return;
        }
        showJoinError('');
        connection.connectAndJoin(cleanUser);
    });

    startChatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const target = directPeerInput.value.trim();
        if (!/^[A-Za-z0-9_]{1,24}$/.test(target)) return;
        if (target === state.myUser) return;
        directPeerInput.value = '';
        openConversation(target);
    });

    mobileBackBtn.addEventListener('click', () => {
        state.clearActivePeer();
        chatWorkspace.classList.remove('chat-open');
        renderPeerList();
    });

    composerForm.addEventListener('submit', (e) => {
        e.preventDefault();
        submitCurrentMessage();
    });

    // Desktop convenience: Enter sends, Shift+Enter inserts a real newline.
    // On mobile touch keyboards, the Return key inserts a real newline and tapping Send sends.
    messageInput.addEventListener('keydown', (e) => {
        const isDesktopPointer =
            window.matchMedia && window.matchMedia('(pointer: fine)').matches;
        if (isDesktopPointer && e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submitCurrentMessage();
        }
    });

    initQrModal();
    connection.connect();
})();