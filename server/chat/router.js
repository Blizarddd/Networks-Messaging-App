// server/index.js

const http = require('http');
const { WebSocketServer } = require('ws');

const MetricsCollector = require('./metrics/collector');
const ConnectionManager = require('./net/connectionManager');
const SqliteStore = require('./storage/sqliteStore');
const createRouter = require('./chat/router');
const createHttpHandler = require('./httpServer');
const { printStartupBanner } = require('./net/networkInfo');
const { selectProtocol, SUPPORTED_SUBPROTOCOLS } = require('./net/protocolBridge');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const metrics = new MetricsCollector();
const connManager = new ConnectionManager(metrics);
const store = new SqliteStore();
const router = createRouter({ connManager, store, metrics });
const httpHandler = createHttpHandler({ metrics, connManager, port: PORT });

const server = http.createServer(httpHandler);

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

connManager.startHeartbeat();

server.listen(PORT, HOST, () => {
    printStartupBanner(PORT);
});

function shutdown() {
    console.log('\n[SHUTDOWN] Closing server and SQLite database...');
    connManager.stopHeartbeat();
    httpHandler.closeSse();
    wss.close(() => {
        server.close(() => {
            store.close();
            process.exit(0);
        });
    });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);