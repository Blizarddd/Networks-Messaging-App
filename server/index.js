// server/index.js

/**
 * MAIN SERVER ENTRY POINT (Member 1 — Server Networking)
 * Starts the HTTP static/metrics server and attaches the WebSocket server
 * on the same port bound to 0.0.0.0 so all LAN / Hotspot mobile devices can join.
 */

const http = require('http');
const { WebSocketServer } = require('ws');

const MetricsCollector = require('./metrics/collector');
const ConnectionManager = require('./net/connectionManager');
const InMemoryStore = require('./chat/inMemoryStore');
const createRouter = require('./chat/router');
const createHttpHandler = require('./httpServer');
const { printStartupBanner } = require('./net/networkInfo');
const { selectProtocol, SUPPORTED_SUBPROTOCOLS } = require('./net/protocolBridge');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0'; // Bind to all network interfaces so phones on Wi-Fi can reach us

// 1. Initialize core modules
const metrics = new MetricsCollector();
const connManager = new ConnectionManager(metrics);
const store = new InMemoryStore();
const router = createRouter({ connManager, store, metrics });
const httpHandler = createHttpHandler({ metrics, connManager });

// 2. Create HTTP server (serves client UI + /metrics live dashboard)
const server = http.createServer(httpHandler);

// 3. Attach WebSocket server on the same port (single firewall port!)
const wss = new WebSocketServer({
    server,
    handleProtocols(protocols) {
        for (const supported of SUPPORTED_SUBPROTOCOLS) {
            if (protocols.has(supported)) return supported;
        }
        return false;
    },
});

wss.on('connection', (ws, req) => {
    const protoKey = selectProtocol(req, ws.protocol);
    const conn = connManager.addConnection(ws, protoKey, req.socket.remoteAddress);

    ws.on('message', (data, isBinary) => {
        router.handleRawFrame(conn, data, isBinary);
    });
});

// 4. Start heartbeat monitor and begin listening on 0.0.0.0
connManager.startHeartbeat();

server.listen(PORT, HOST, () => {
    printStartupBanner(PORT);
});

// 5. Graceful server shutdown on Ctrl+C
function shutdown() {
    console.log('\n[SHUTDOWN] Closing server gracefully...');
    connManager.stopHeartbeat();
    httpHandler.closeSse();
    wss.close(() => {
        server.close(() => {
            process.exit(0);
        });
    });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);