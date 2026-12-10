// client/app.js

(function () {
    const { createProtocolAdapter, ChatState, ChatConnection, initQrModal } = window.ChatApp;

    const urlParams = new URLSearchParams(location.search);
    const initialProtoKey = (urlParams.get('proto') || 'a').toLowerCase() === 'b' ? 'b' : 'a';

    const state = new ChatState();
    let adapter = createProtocolAdapter(initialProtoKey);

    const activeProtoBadge = document.getElementById('activeProtoBadge');
    const connStatusPill = document.getElementById('connStatusPill');
    const connStatusText = document.getElementById('connStatusText');

    const joinView = document.getElementById('joinView');
    const joinForm = document.getElementById('joinForm');
    const joinErrorBox = document.getElementById('joinErrorBox');
    const authModeSelect = document.getElementById('authModeSelect');
    const usernameInput = document.getElementById('usernameInput');
    const passwordInput = document.getElementById('passwordInput');
    const protocolSelect = document.getElementById('protocolSelect');

    const chatWorkspace = document.getElementById('chatWorkspace');
    const currentUserLabel = document.getElementById('currentUserLabel');
    const startChatForm = document.getElementById('startChatForm');
    const directPeerInput = document.getElementById('directPeerInput');
    const createGroupForm = document.getElementById('createGroupForm');
    const groupNameInput = document.getElementById('groupNameInput');
    const groupMembersInput = document.getElementById('groupMembersInput');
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
        activeProtoBadge.textContent = adapter.protoKey === 'b' ? 'Proto B (Pipe)' : 'Proto A (JSON)';
    }

    function showJoinError(message) {
        joinErrorBox.textContent = message;
        joinErrorBox.style.display = message ? 'block' : 'none';
    }

    function formatDisplayName(id) {
        return id && id.startsWith('grp_') ? `#${id.slice(4)} (Group)` : id;
    }

    function formatTime(ts) {
        try {
            return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch (_) {
            return '';
        }
    }

    function renderPeerList() {
        peerListEl.textContent = '';
        const peers = state.getSortedPeers();

        if (peers.length === 0) {
            const empty = document.createElement('li');
            empty.className = 'peer-empty';
            empty.textContent = 'No chats yet. Create a group or open a 1-to-1 chat above.';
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
            nameSpan.textContent = formatDisplayName(peer.username);

            nameRow.append(dot, nameSpan);

            const preview = document.createElement('div');
            preview.className = 'peer-preview';
            preview.textContent =
                peer.lastPreview ||
                (peer.isGroup
                    ? `Members: ${(peer.members || []).join(', ')}`
                    : peer.online
                        ? 'Online — tap to chat'
                        : 'Offline — messages sync on reconnect');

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
            activePeerTitle.textContent = 'Select a user or group';
            activePeerStatus.textContent = 'Separate logs for every user and group';
            return;
        }
        const info = state.peers.get(state.activePeer);
        activePeerTitle.textContent = formatDisplayName(state.activePeer);
        if (info && info.isGroup) {
            activePeerStatus.textContent = `Group members (${info.members.length}): ${info.members.join(', ')}`;
        } else {
            activePeerStatus.textContent =
                info && info.online
                    ? 'Online • real-time delivery'
                    : 'Offline • messages stored in SQLite & synced on reconnect';
        }
    }

    function renderMessages(scrollToBottom = true) {
        messagesContainer.textContent = '';
        if (!state.activePeer) return;

        const list = state.getMessagesForActivePeer();
        if (list.length === 0) {
            const box = document.createElement('div');
            box.className = 'placeholder-box';
            box.textContent = `No messages in ${formatDisplayName(state.activePeer)} yet.`;
            messagesContainer.appendChild(box);
            return;
        }

        const isGroupChat = state.activePeer.startsWith('grp_');

        for (const msg of list) {
            const bubble = document.createElement('div');
            const isMine = msg.from === state.myUser;
            bubble.className = 'msg-bubble' + (isMine ? ' mine' : '');

            if (isGroupChat && !isMine) {
                const senderLabel = document.createElement('div');
                senderLabel.style.fontSize = '0.75rem';
                senderLabel.style.fontWeight = '700';
                senderLabel.style.color = '#38bdf8';
                senderLabel.style.marginBottom = '3px';
                senderLabel.textContent = msg.from;
                bubble.appendChild(senderLabel);
            }

            const bodyEl = document.createElement('div');
            bodyEl.className = 'msg-text';
            bodyEl.textContent = msg.body; // Strict textContent preserves quotes, pipes, braces, Arabic

            const metaEl = document.createElement('div');
            metaEl.className = 'msg-meta';
            metaEl.textContent = `${formatTime(msg.ts)}${msg.status ? ' • ' + msg.status : ''}`;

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
        if (!body) return;

        const record = state.queueOutgoingMessage(state.activePeer, body);
        connection.sendChatMessage(record);
        messageInput.value = '';
        renderPeerList();
        renderMessages(true);
    }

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
                if (state.activePeer === peer) renderMessages(true);
            },
            onServerError(code, text) {
                if (!state.myUser) showJoinError(`${text} (${code})`);
                else alert(`${code}: ${text}`);
            },
        },
    });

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
        const user = usernameInput.value.trim();
        const pass = passwordInput.value;
        const mode = authModeSelect.value;
        if (!/^[A-Za-z0-9_]{1,24}$/.test(user)) {
            showJoinError('Username must be 1–24 letters, digits, or underscores.');
            return;
        }
        showJoinError('');
        connection.authenticate({ user, pass, mode });
    });

    startChatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const target = directPeerInput.value.trim();
        if (!/^[A-Za-z0-9_]{1,24}$/.test(target) || target === state.myUser) return;
        directPeerInput.value = '';
        openConversation(target);
    });

    createGroupForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const gName = groupNameInput.value.trim();
        const members = groupMembersInput.value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        if (!gName) return;
        connection.createGroup(gName, members);
        groupNameInput.value = '';
        groupMembersInput.value = '';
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

    messageInput.addEventListener('keydown', (e) => {
        const isDesktop = window.matchMedia && window.matchMedia('(pointer: fine)').matches;
        if (isDesktop && e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submitCurrentMessage();
        }
    });

    initQrModal();
    connection.connect();
})();