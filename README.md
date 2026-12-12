# CSEN 503 — Real-Time Client-Server Messaging System

A real-time, fault-tolerant local Wi-Fi messaging application built with **Node.js** and **WebSockets over TCP**, supporting **two application-layer protocols** (**Protocol A: JSON** and **Protocol B: Pipe-Delimited Text**) and **two additional features** (**User Registration & Persistent SQLite Storage** and **Multi-User Group Chat**).

- **Design Report (3-Page PDF):** [`docs/design.pdf`](docs/design.pdf)

## 1. Requirements
- **Node.js:** v22.5+ or v26 LTS (uses built-in `node:sqlite` and `node:crypto`)
- **npm:** v10+
- **Network:** Server laptop and mobile phones connected to the same Wi-Fi hotspot (port `3000` allowed in Windows Firewall).

## 2. How to Run
```powershell
npm install
npm start
```
1. At startup, the server binds to `0.0.0.0:3000`, detects your laptop's Wi-Fi/Hotspot LAN IPv4 address, and prints a **scannable QR code** and join URLs in the terminal.
2. **Join on Phones:** Scan the terminal QR code (or click **QR / URL** in the web UI) on any phone browser—no app install or phone config edits required.
3. **Seeded Demo Accounts:** `ziad`, `yassin`, `khaled`, `nasr` — Password: **`pass1234`** (plus pre-seeded group `#team` / `grp_team`). You can also register new accounts and create 3+ member groups live.
4. **Live Server Metrics Dashboard:** Open `http://localhost:3000/metrics` (updates live every 1s via SSE without page reload).

## 3. Selecting the Application-Layer Protocol
Both protocols run simultaneously per connection:
- **Login UI Dropdown:** Choose *Protocol A — JSON (`chat.json`)* or *Protocol B — Pipe Text (`chat.text`)*.
- **URL Parameter:** Append `/?proto=a` (JSON) or `/?proto=b` (Pipe-Delimited Text).
- **WebSocket Subprotocol Header:** `Sec-WebSocket-Protocol: chat.json` or `chat.text`.

## 4. Folder Map
```text
Networks-Messaging-App/
├── server/
│   ├── index.js                 # HTTP + WebSocket entry point bound to 0.0.0.0:3000
│   ├── httpServer.js            # Static file server, SSE /metrics/stream, offline SVG QR endpoint
│   ├── net/
│   │   ├── networkInfo.js       # LAN IPv4 auto-detection & terminal QR code banner
│   │   ├── protocolBridge.js    # Per-connection protocol negotiation & frame length validation
│   │   └── connectionManager.js # 2s/6s heartbeat ping/pong, single-clock RTT, dead-socket cleanup
│   ├── chat/
│   │   ├── router.js            # Protocol-agnostic auth, 1-to-1 & group routing, ack, cursor sync
│   │   └── inMemoryStore.js     # Baseline in-memory store for persistence cost benchmarking
│   ├── storage/
│   │   └── sqliteStore.js       # SQLite WAL persistence, salted scrypt password auth, group fan-out
│   └── metrics/
│       ├── collector.js         # Sliding-window msgs/sec, bytes/sec, active sockets, RTT stats
│       └── dashboard.html       # Live 1s SSE monitoring dashboard
├── protocols/
│   ├── protocol_a_json.js       # Protocol A JSON encoder/decoder
│   ├── protocol_b_text.js       # Protocol B pipe-delimited codec (Body-Last Rule)
│   └── selector.js              # Subprotocol / query-param codec resolver
├── client/
│   ├── index.html               # Mobile-first responsive UI shell
│   ├── style.css                # 100dvh zoom-safe portrait & landscape styles
│   ├── protocolAdapter.js       # Browser-side Protocol A & Protocol B codecs
│   ├── state.js                 # Per-peer/group logs, seq cursor dedup, unacked outbox
│   ├── connection.js            # Client 6s watchdog, 0.5s->2s backoff, online/visibility resync
│   ├── qrJoin.js                # Offline SVG QR join modal controller
│   └── app.js                   # DOM controller using strict textContent rendering
├── tools/
│   └── benchmark.js             # Automated bot load tester, gap/dup verifier & 3-metric benchmark
└── docs/
    └── design.pdf               # 3-page bulleted architectural & performance design report
```

## 5. Code Map ("Where is X?" for Oral Defense)
| Component | File Path |
| :--- | :--- |
| **2s/6s Server Heartbeat & Dead-Socket Eviction** | `server/net/connectionManager.js` (`startHeartbeat`, `removeConnection`) |
| **Single-Clock RTT Latency Calculation** | `server/net/connectionManager.js` (`handlePong`) & `server/metrics/collector.js` |
| **Store-First Commit → ACK → Push Lifecycle** | `server/chat/router.js` (`handleChatMessage`) & `server/storage/sqliteStore.js` (`saveMessage`) |
| **Offline Reconnect Cursor Replay (`seq > last_seq`)** | `server/storage/sqliteStore.js` (`getInboxAfter`) & `client/connection.js` |
| **Protocol A (JSON) Codec** | `protocols/protocol_a_json.js` |
| **Protocol B (Pipe Text + Body-Last Rule)** | `protocols/protocol_b_text.js` (`splitFirstNPipes`) |
| **Salted `scrypt` Password Hashing** | `server/storage/sqliteStore.js` (`hashPassword`, `verifyPassword`) |
| **Group Chat Creation & Per-Member Inbox Fan-Out** | `server/storage/sqliteStore.js` (`createGroup`, `saveMessage`) |
| **Client Deduplication & Unacked Outbox Retry** | `client/state.js` (`receiveDelivery`, `queueOutgoingMessage`) |

## 6. Automated Benchmark & Reliability Verification
```powershell
node tools/benchmark.js
```
RRuns 30+ samples per condition measuring Protocol A vs B overhead/latency, 2→16 client scalability, SQLite WAL vs In-Memory persistence cost, and group fan-out latency (3 vs 10 members), while verifying **0 lost** and **0 duplicated** messages.

**Benchmark notes**
- Experiments 1 and 2 use an in-memory SQLite database; experiment 3 uses a temporary disk file.
- The bots join as guests (no password). The group test registers its bots after they connect, because groups only accept registered users.
- `node:sqlite` prints an "ExperimentalWarning" when the benchmark or server starts. This is expected.
- Latencies vary from run to run; wire sizes (bytes per frame) are deterministic.

## 7. Team & Ownership
- **Ziad Ahmed (`64-16064` — `@Blizarddd`):** Server networking (`ws` over TCP, `0.0.0.0` LAN binding, QR discovery, 2s/6s heartbeat, closed-socket handling, live SSE `/metrics` dashboard), resilient client reconnect engine, plus completion of Member 4's SQLite/Auth/Groups/Benchmark/Docs deliverables.
- **Yassin Hatem (`64-16831` — `@yassinhatem007`):** Application-layer Protocols A (JSON) & B (Pipe-Delimited Text) codecs and protocol selector.
- **Khaled (`64-12407` — `@khaledibraheem120-pixel`):** Mobile web client layout, responsive styles, state management, and QR modal.
- **Mahmoud Nasr (`61-5880` — `@nasr141`):** Database, additional features, bot/load-test tools, performance measurements, README.
