// server/httpServer.js

/**
 * HTTP SERVER & SSE METRICS STREAM
 *  - Serves /metrics live dashboard and /metrics/stream 1-second SSE feed.
 *  - Serves static files from ../client/ once Member 3 pushes the frontend UI.
 *  - Provides a built-in mobile-friendly test console at /test (and as fallback on /)
 *    supporting BOTH Protocol A (JSON) and Protocol B (Pipe Text) so server networking,
 *    heartbeat, cursor sync, and metrics can be verified standalone.
 */

const fs = require('fs');
const path = require('path');

const CLIENT_DIR = path.join(__dirname, '..', 'client');
const DASHBOARD_FILE = path.join(__dirname, 'metrics', 'dashboard.html');

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
};

const FALLBACK_TEST_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CSEN 503 — Mobile Chat Console</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; height: 100dvh; display: flex; flex-direction: column; }
    header { padding: 12px 14px; background: #1e293b; border-bottom: 1px solid #334155; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
    .status { font-size: 0.82rem; padding: 4px 10px; border-radius: 999px; background: #334155; }
    .status.ok { background: rgba(34,197,94,0.2); color: #4ade80; }
    .status.warn { background: rgba(245,158,11,0.2); color: #fbbf24; }
    #joinBar, #peerBar { padding: 10px 14px; background: #1e293b; border-bottom: 1px solid #334155; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    input, select, textarea, button { font-size: 16px; border-radius: 8px; border: 1px solid #475569; padding: 8px 12px; background: #0f172a; color: #f8fafc; }
    button { background: #0284c7; border: none; font-weight: 600; cursor: pointer; }
    .peers { display: flex; gap: 6px; overflow-x: auto; width: 100%; padding-top: 4px; }
    .peer-btn { background: #334155; font-size: 14px; padding: 6px 12px; }
    .peer-btn.active { background: #0284c7; }
    #log { flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 8px; }
    .bubble { max-width: 82%; padding: 8px 12px; border-radius: 10px; background: #1e293b; white-space: pre-wrap; word-break: break-word; }
    .bubble.me { align-self: flex-end; background: #0369a1; }
    .meta { font-size: 11px; color: #cbd5e1; margin-top: 4px; }
    #sendBar { padding: 10px 14px; background: #1e293b; border-top: 1px solid #334155; display: flex; gap: 8px; }
    #msgInput { flex: 1; resize: none; height: 42px; }
  </style>
</head>
<body>
  <header>
    <strong>CSEN 503 Chat</strong>
    <div>
      <select id="protoSelect">
        <option value="a">Protocol A (JSON)</option>
        <option value="b">Protocol B (Pipe)</option>
      </select>
      <span class="status warn" id="connStatus">Disconnected</span>
    </div>
  </header>

  <div id="joinBar">
    <input id="userInput" placeholder="Username (letters/digits/_)" maxlength="24" />
    <button id="joinBtn">Join</button>
  </div>

  <div id="peerBar" style="display:none;">
    <span id="meLabel" style="font-size:14px;color:#38bdf8;"></span>
    <input id="manualPeer" placeholder="Or type peer username" style="flex:1;min-width:140px;" />
    <div class="peers" id="peersList"></div>
  </div>

  <div id="log"></div>

  <div id="sendBar">
    <textarea id="msgInput" placeholder="Type message..."></textarea>
    <button id="sendBtn">Send</button>
  </div>

  <script>
    const params = new URLSearchParams(location.search);
    const protoSelect = document.getElementById('protoSelect');
    protoSelect.value = (params.get('proto') || 'a').toLowerCase() === 'b' ? 'b' : 'a';
    protoSelect.onchange = () => {
      params.set('proto', protoSelect.value);
      location.search = params.toString();
    };

    const proto = protoSelect.value;
    let ws = null, myUser = '', activePeer = '', cursor = 0, lastPingAt = Date.now(), backoff = 500;
    const seenSeq = new Set();
    const outbox = new Map(); // id -> { id, to, body, statusEl }
    const logsByPeer = new Map(); // peer -> Array<{ from, body, status, id }>

    function splitFirstN(str, n) {
      const out = []; let s = 0, c = 0;
      for (let i = 0; i < str.length; i++) {
        if (str[i] === '|') { out.push(str.slice(s, i)); s = i + 1; if (++c === n) { out.push(str.slice(s)); return out; } }
      }
      out.push(str.slice(s)); return out;
    }

    function encode(obj) {
      if (proto === 'a') return JSON.stringify(obj);
      if (obj.type === 'join') return 'JOIN|' + obj.user;
      if (obj.type === 'msg') return 'MSG|' + obj.id + '|' + obj.to + '|' + obj.body;
      if (obj.type === 'sync') return 'SYNC|' + obj.last_seq;
      if (obj.type === 'pong') return 'PONG|' + obj.ts;
    }

    function decode(raw) {
      if (proto === 'a') return JSON.parse(raw);
      const head = (raw.split('|', 1)[0] || '').toUpperCase();
      if (head === 'WELCOME') { const p = splitFirstN(raw, 2); return { type: 'joined', user: p[1], last_seq: Number(p[2]) }; }
      if (head === 'ACK') { const p = splitFirstN(raw, 1); return { type: 'ack', id: p[1] }; }
      if (head === 'DLV') { const p = splitFirstN(raw, 5); return { type: 'dlv', seq: Number(p[1]), id: p[2], from: p[3], ts: Number(p[4]), body: p[5] }; }
      if (head === 'USERS') { const p = splitFirstN(raw, 1); return { type: 'users', users: p[1] ? p[1].split(',') : [] }; }
      if (head === 'PING') { const p = splitFirstN(raw, 1); return { type: 'ping', ts: Number(p[1]) }; }
      if (head === 'ERR') { const p = splitFirstN(raw, 2); return { type: 'err', code: p[1], text: p[2] }; }
      return { type: 'unknown' };
    }

    function setStatus(text, ok) {
      const el = document.getElementById('connStatus');
      el.textContent = text;
      el.className = 'status ' + (ok ? 'ok' : 'warn');
    }

    function addPeerMessage(peer, entry) {
      if (!logsByPeer.has(peer)) logsByPeer.set(peer, []);
      logsByPeer.get(peer).push(entry);
      if (!activePeer) { activePeer = peer; document.getElementById('manualPeer').value = peer; }
      if (activePeer === peer) renderLog();
    }

    function renderLog() {
      const logEl = document.getElementById('log');
      logEl.textContent = '';
      const list = logsByPeer.get(activePeer) || [];
      for (const m of list) {
        const div = document.createElement('div');
        div.className = 'bubble ' + (m.from === myUser ? 'me' : '');
        const bodyDiv = document.createElement('div');
        bodyDiv.textContent = m.body; // Strictly textContent so special chars/braces/quotes stay exact
        const meta = document.createElement('div');
        meta.className = 'meta';
        meta.textContent = m.from + (m.status ? ' • ' + m.status : '');
        div.append(bodyDiv, meta);
        logEl.appendChild(div);
      }
      logEl.scrollTop = logEl.scrollHeight;
    }

    function renderPeers(users) {
      const box = document.getElementById('peersList');
      box.textContent = '';
      for (const u of users) {
        if (u === myUser) continue;
        const btn = document.createElement('button');
        btn.className = 'peer-btn ' + (u === activePeer ? 'active' : '');
        btn.textContent = u;
        btn.onclick = () => { activePeer = u; document.getElementById('manualPeer').value = u; renderPeers(users); renderLog(); };
        box.appendChild(btn);
      }
    }

    function connect() {
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
      const subproto = proto === 'b' ? 'chat.text' : 'chat.json';
      ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/?proto=' + proto, subproto);

      ws.onopen = () => {
        backoff = 500; lastPingAt = Date.now();
        setStatus('Connected (' + subproto + ')', true);
        if (myUser) ws.send(encode({ type: 'join', user: myUser }));
      };

      ws.onmessage = (ev) => {
        lastPingAt = Date.now();
        const msg = decode(ev.data);
        if (msg.type === 'ping') { ws.send(encode({ type: 'pong', ts: msg.ts })); return; }
        if (msg.type === 'joined') {
          document.getElementById('joinBar').style.display = 'none';
          document.getElementById('peerBar').style.display = 'flex';
          document.getElementById('meLabel').textContent = 'Me: ' + msg.user;
          if (msg.users) renderPeers(msg.users);
          ws.send(encode({ type: 'sync', last_seq: cursor }));
          for (const item of outbox.values()) ws.send(encode({ type: 'msg', id: item.id, to: item.to, body: item.body }));
        } else if (msg.type === 'users') {
          renderPeers(msg.users || []);
        } else if (msg.type === 'ack') {
          const pending = outbox.get(msg.id);
          if (pending) { pending.entry.status = 'sent'; outbox.delete(msg.id); renderLog(); }
        } else if (msg.type === 'dlv') {
          if (seenSeq.has(msg.seq) || msg.seq <= cursor) return;
          seenSeq.add(msg.seq);
          if (msg.seq > cursor) cursor = msg.seq;
          addPeerMessage(msg.from, { from: msg.from, body: msg.body, status: 'seq #' + msg.seq, id: msg.id });
        } else if (msg.type === 'err') {
          alert(msg.code + ': ' + msg.text);
        }
      };

      ws.onclose = () => {
        setStatus('Reconnecting...', false);
        setTimeout(connect, backoff);
        backoff = Math.min(2000, backoff * 2);
      };
    }

    // Watchdog: if no ping from server for 6.5s (e.g. phone lost network), force close & reconnect
    setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN && Date.now() - lastPingAt > 6500) ws.close();
    }, 1000);
    window.addEventListener('online', connect);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) connect(); });

    document.getElementById('joinBtn').onclick = () => {
      const u = document.getElementById('userInput').value.trim();
      if (!u) return;
      myUser = u;
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(encode({ type: 'join', user: myUser }));
      else connect();
    };

    document.getElementById('manualPeer').oninput = (e) => { activePeer = e.target.value.trim(); renderLog(); };

    document.getElementById('sendBtn').onclick = () => {
      const to = (document.getElementById('manualPeer').value || activePeer).trim();
      const body = document.getElementById('msgInput').value;
      if (!myUser || !to || !body) return;
      activePeer = to;
      const id = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
      const entry = { from: myUser, body, status: 'sending...', id };
      outbox.set(id, { id, to, body, entry });
      addPeerMessage(to, entry);
      document.getElementById('msgInput').value = '';
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(encode({ type: 'msg', id, to, body }));
    };

    connect();
  </script>
</body>
</html>`;

function createHttpHandler({ metrics, connManager }) {
    const sseClients = new Set();

    // Push live metrics every 1 second to all open /metrics dashboard tabs
    const sseTimer = setInterval(() => {
        if (sseClients.size === 0) return;
        const payload = `data: ${JSON.stringify(
            metrics.getSnapshot(connManager.getClientDetails())
        )}\n\n`;

        for (const res of sseClients) {
            try {
                res.write(payload);
            } catch (_) {
                sseClients.delete(res);
            }
        }
    }, 1000);

    function handler(req, res) {
        const parsedUrl = new URL(req.url || '/', 'http://localhost');
        const pathname = parsedUrl.pathname;

        // 1. Live Metrics Dashboard HTML
        if (pathname === '/metrics') {
            fs.readFile(DASHBOARD_FILE, (err, content) => {
                if (err) {
                    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
                    res.end('Failed to load metrics dashboard');
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                res.end(content);
            });
            return;
        }

        // 2. Live Metrics SSE Stream (updates every 1s with zero reload)
        if (pathname === '/metrics/stream') {
            res.writeHead(200, {
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache, no-transform',
                Connection: 'keep-alive',
            });
            const initial = metrics.getSnapshot(connManager.getClientDetails());
            res.write(`data: ${JSON.stringify(initial)}\n\n`);
            sseClients.add(res);

            req.on('close', () => {
                sseClients.delete(res);
            });
            return;
        }

        // 3. JSON Metrics Snapshot Endpoint (useful for load-test / benchmark scripts)
        if (pathname === '/api/metrics') {
            const snapshot = metrics.getSnapshot(connManager.getClientDetails());
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(snapshot, null, 2));
            return;
        }

        // 4. Built-in Standalone Mobile Test Console
        if (pathname === '/test') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(FALLBACK_TEST_HTML);
            return;
        }

        // 5. Serve Member 3's client/ static files (or fallback console if client/index.html isn't pushed yet)
        const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const safePath = path.normalize(path.join(CLIENT_DIR, relativePath));

        // Prevent directory traversal outside client/
        if (!safePath.startsWith(CLIENT_DIR)) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Forbidden');
            return;
        }

        fs.readFile(safePath, (err, content) => {
            if (err) {
                if (pathname === '/') {
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
                    res.end(FALLBACK_TEST_HTML);
                    return;
                }
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Not Found');
                return;
            }

            const ext = path.extname(safePath).toLowerCase();
            const contentType = MIME_TYPES[ext] || 'application/octet-stream';
            res.writeHead(200, { 'Content-Type': contentType });
            res.end(content);
        });
    }

    handler.closeSse = () => {
        clearInterval(sseTimer);
        for (const res of sseClients) {
            try {
                res.end();
            } catch (_) { }
        }
        sseClients.clear();
    };

    return handler;
}

module.exports = createHttpHandler;