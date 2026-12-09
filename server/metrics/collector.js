// server/metrics/collector.js

/**
 * REAL-TIME SERVER METRICS COLLECTOR
 * Tracks live connection counts, sliding-window message/byte transmission rates,
 * single-clock heartbeat RTT latency, and per-protocol usage statistics.
 */

class MetricsCollector {
    constructor() {
        this.startedAt = Date.now();
        this.activeConnections = 0;
        this.totalMessages = 0;
        this.totalBytes = 0;

        // Sliding-window event timestamps (last 1 second) for live rates
        this.messageTimestamps = [];
        this.byteEvents = []; // Array of { ts, bytes }

        // Rolling window of recent single-clock ping/pong RTT samples (in ms)
        this.rttSamples = [];
        this.maxRttSamples = 30;
    }

    onConnect() {
        this.activeConnections++;
    }

    onDisconnect() {
        if (this.activeConnections > 0) {
            this.activeConnections--;
        }
    }

    /**
     * Records a chat message routed through the server.
     */
    recordMessage() {
        const now = Date.now();
        this.totalMessages++;
        this.messageTimestamps.push(now);
        this._prune(now);
    }

    /**
     * Records incoming or outgoing WebSocket payload bytes.
     */
    recordBytes(byteCount) {
        if (!byteCount || byteCount <= 0) return;
        const now = Date.now();
        this.totalBytes += byteCount;
        this.byteEvents.push({ ts: now, bytes: byteCount });
        this._prune(now);
    }

    /**
     * Records a round-trip latency sample computed strictly on the server's clock:
     *   rttMs = serverNow - serverPingSentTimestamp
     * Using a single clock avoids clock-skew bugs between phones and the laptop.
     */
    recordLatency(rttMs) {
        if (!Number.isFinite(rttMs) || rttMs < 0 || rttMs > 30000) return;
        this.rttSamples.push(rttMs);
        if (this.rttSamples.length > this.maxRttSamples) {
            this.rttSamples.shift();
        }
    }

    /**
     * Removes sliding-window events older than 1000 ms.
     */
    _prune(now) {
        const cutoff = now - 1000;
        while (this.messageTimestamps.length > 0 && this.messageTimestamps[0] < cutoff) {
            this.messageTimestamps.shift();
        }
        while (this.byteEvents.length > 0 && this.byteEvents[0].ts < cutoff) {
            this.byteEvents.shift();
        }
    }

    /**
     * Returns a full live snapshot for the /metrics SSE stream and /api/metrics JSON endpoint.
     */
    getSnapshot(clientDetails = []) {
        const now = Date.now();
        this._prune(now);

        const messagesPerSec = this.messageTimestamps.length;
        const bytesPerSec = this.byteEvents.reduce((sum, ev) => sum + ev.bytes, 0);

        const avgLatencyMs =
            this.rttSamples.length > 0
                ? Number(
                    (
                        this.rttSamples.reduce((sum, v) => sum + v, 0) / this.rttSamples.length
                    ).toFixed(2)
                )
                : 0;

        const protocolCounts = { a: 0, b: 0 };
        const connectedUsers = [];

        for (const c of clientDetails) {
            if (c.protoKey === 'b') protocolCounts.b++;
            else protocolCounts.a++;
            if (c.user && !connectedUsers.includes(c.user)) {
                connectedUsers.push(c.user);
            }
        }

        return {
            timestamp: now,
            uptimeSec: Math.floor((now - this.startedAt) / 1000),
            activeConnections: this.activeConnections,
            messagesPerSec,
            bytesPerSec,
            totalMessages: this.totalMessages,
            totalBytes: this.totalBytes,
            avgLatencyMs,
            protocolCounts,
            connectedUsers,
            clients: clientDetails,
        };
    }
}

module.exports = MetricsCollector;