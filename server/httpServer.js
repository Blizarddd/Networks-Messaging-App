// server/httpServer.js

/**
 * HTTP SERVER, OFFLINE QR INFO ENDPOINT & SSE METRICS STREAM
 *  - Serves /metrics live dashboard and /metrics/stream 1-second SSE feed.
 *  - Serves /api/server-info with detected LAN IPv4 URLs and offline SVG QR codes.
 *  - Serves static files from ../client/ (with path-traversal protection).
 */

const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode-terminal/vendor/QRCode');
const QRErrorCorrectLevel = require('qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');
const { getLanIp } = require('./net/networkInfo');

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

/**
 * Generates a crisp standalone SVG QR code completely offline (zero internet needed).
 */
function generateQrSvg(urlText) {
    const qr = new QRCode(-1, QRErrorCorrectLevel.L);
    qr.addData(urlText);
    qr.make();

    const count = qr.getModuleCount();
    const margin = 2;
    const size = count + margin * 2;
    let pathData = '';

    for (let r = 0; r < count; r++) {
        for (let c = 0; c < count; c++) {
            if (qr.modules[r][c]) {
                pathData += `M${c + margin},${r + margin}h1v1h-1z`;
            }
        }
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><path d="${pathData}" fill="#0f172a"/></svg>`;
}

function createHttpHandler({ metrics, connManager, port = 3000 }) {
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

        // 3. JSON Metrics Snapshot Endpoint
        if (pathname === '/api/metrics') {
            const snapshot = metrics.getSnapshot(connManager.getClientDetails());
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(snapshot, null, 2));
            return;
        }

        // 4. Offline LAN Join URL & SVG QR Endpoint for Client QR Modal
        if (pathname === '/api/server-info') {
            const lanIp = getLanIp();
            const activePort = req.socket.localPort || port;
            const urlProtoA = `http://${lanIp}:${activePort}/?proto=a`;
            const urlProtoB = `http://${lanIp}:${activePort}/?proto=b`;

            const info = {
                lanIp,
                port: activePort,
                urlProtoA,
                urlProtoB,
                qrSvgA: generateQrSvg(urlProtoA),
                qrSvgB: generateQrSvg(urlProtoB),
            };

            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(info));
            return;
        }

        // 5. Serve client/ Static Files
        const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const safePath = path.normalize(path.join(CLIENT_DIR, relativePath));

        if (!safePath.startsWith(CLIENT_DIR)) {
            res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Forbidden');
            return;
        }

        fs.readFile(safePath, (err, content) => {
            if (err) {
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Not Found — ensure client/ files are present');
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