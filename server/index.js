< !DOCTYPE html >
    <html lang="en">
        <head>
            <meta charset="UTF-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
            <title>CSEN 503 — Real-Time Messaging</title>
            <link rel="stylesheet" href="/style.css" />
        </head>
        <body>
            <header class="topbar">
                <div class="topbar-left">
                    <span class="brand">CSEN 503 Chat</span>
                    <span class="proto-tag" id="activeProtoBadge">Proto A</span>
                </div>
                <div class="topbar-right">
                    <button type="button" class="secondary icon-btn" id="openQrBtn">QR / URL</button>
                    <div class="conn-pill" id="connStatusPill">
                        <span class="status-dot"></span>
                        <span id="connStatusText">Connecting...</span>
                    </div>
                </div>
            </header>

            <!-- Screen 1: Registration / Login & Protocol Selection -->
            <main class="join-view" id="joinView">
                <form class="join-card" id="joinForm" autocomplete="off">
                    <h1>Login or Register</h1>
                    <p>Seeded demo users: <strong>ziad, yassin, khaled, nasr</strong> (password: <strong>pass1234</strong>)</p>

                    <div class="error-box" id="joinErrorBox"></div>

                    <label class="field-label" for="authModeSelect">Account Action</label>
                    <select id="authModeSelect" class="select-input">
                        <option value="login">Login to Existing Account</option>
                        <option value="register">Register New Account</option>
                    </select>

                    <label class="field-label" for="usernameInput">Username</label>
                    <input id="usernameInput" class="text-input" type="text" maxlength="24" placeholder="e.g. ziad" required />

                    <label class="field-label" for="passwordInput">Password</label>
                    <input id="passwordInput" class="text-input" type="password" maxlength="64" placeholder="pass1234" required />

                    <label class="field-label" for="protocolSelect">Application-Layer Protocol</label>
                    <select id="protocolSelect" class="select-input">
                        <option value="a">Protocol A — JSON over WebSocket (chat.json)</option>
                        <option value="b">Protocol B — Pipe-Delimited Text (chat.text)</option>
                    </select>

                    <button type="submit" id="joinSubmitBtn">Continue</button>
                </form>
            </main>

            <!-- Screen 2: Messaging Workspace (1-to-1 + Group Chats) -->
            <section class="workspace" id="chatWorkspace">
                <aside class="sidebar">
                    <div class="sidebar-header">
                        <div class="me-row">
                            <span>Logged in as <strong id="currentUserLabel"></strong></span>
                            <a href="/metrics" target="_blank" style="color:#38bdf8;font-size:0.8rem;text-decoration:none;">Metrics ↗</a>
                        </div>

                        <form class="new-chat-row" id="startChatForm" autocomplete="off">
                            <input id="directPeerInput" type="text" maxlength="24" placeholder="1-to-1 username..." />
                            <button type="submit" class="secondary">Chat</button>
                        </form>

                        <form class="new-chat-row" id="createGroupForm" autocomplete="off" style="flex-wrap:wrap;">
                            <input id="groupNameInput" type="text" maxlength="20" placeholder="Group name" style="min-width:105px;" />
                            <input id="groupMembersInput" type="text" placeholder="Members: u1,u2,u3" style="min-width:130px;" />
                            <button type="submit" class="secondary" style="width:100%;min-height:38px;">+ Create Group (3+)</button>
                        </form>
                    </div>
                    <ul class="peer-list" id="peerList"></ul>
                </aside>

                <div class="chat-pane">
                    <div class="chat-header">
                        <button type="button" class="secondary back-btn" id="mobileBackBtn">← Chats</button>
                        <div>
                            <div class="chat-peer-title" id="activePeerTitle">Select a user or group</div>
                            <div class="chat-peer-sub" id="activePeerStatus">Separate logs for every user and group</div>
                        </div>
                    </div>

                    <div class="messages-container" id="messagesContainer">
                        <div class="placeholder-box">Tap a group or user on the left to start messaging.</div>
                    </div>

                    <form class="composer" id="composerForm">
                        <textarea id="messageInput" rows="1" maxlength="4000" placeholder="Type a message..." disabled></textarea>
                        <button type="submit" id="sendMsgBtn" disabled>Send</button>
                    </form>
                </div>
            </section>

            <div class="modal-backdrop" id="qrModal">
                <div class="modal-card">
                    <h2>Join From Any Phone</h2>
                    <p style="color:#94a3b8;font-size:0.86rem;">Same Wi-Fi / Hotspot — scan QR:</p>
                    <div style="display:flex;gap:8px;justify-content:center;">
                        <button type="button" class="secondary icon-btn" id="qrProtoABtn">Proto A (JSON)</button>
                        <button type="button" class="secondary icon-btn" id="qrProtoBBtn">Proto B (Pipe)</button>
                    </div>
                    <div class="qr-box" id="qrSvgContainer">Loading QR...</div>
                    <div class="join-url-box" id="qrUrlText"></div>
                    <button type="button" id="closeQrBtn">Close</button>
                </div>
            </div>

            <script src="/protocolAdapter.js"></script>
            <script src="/state.js"></script>
            <script src="/connection.js"></script>
            <script src="/qrJoin.js"></script>
            <script src="/app.js"></script>
        </body>
    </html>