// tools/benchmark.js

/**
 * AUTOMATED BOT CLIENTS, GAP/DUPLICATE VERIFIER & 3-METRIC BENCHMARK SUITE (Member 4 Scope)
 * Evaluates all 3 required rubric performance metrics (30+ samples each on a single clock):
 *   1. Protocol Comparison: Protocol A (JSON) vs Protocol B (Pipe Text) — RTT & Wire Bytes/msg
 *   2. Scalability: 2, 4, 8, 16 active simultaneous bot connections — Throughput & Latency
 *   3. Additional-Feature Cost: Persistent SQLite WAL vs In-Memory Store + Group Size 3 vs 10
 * Also verifies 0 lost messages and 0 duplicate sequence numbers.
 */

const http = require('node:http');
const { performance } = require('node:perf_hooks');
const WebSocket = require('ws');
const { WebSocketServer } = require('ws');

const MetricsCollector = require('../server/metrics/collector');
const ConnectionManager = require('../server/net/connectionManager');
const SqliteStore = require('../server/storage/sqliteStore');
const InMemoryStore = require('../server/chat/inMemoryStore');
const createRouter = require('../server/chat/router');
const { selectProtocol, encodeFrame, decodeFrame } = require('../server/net/protocolBridge');

const PAYLOAD_100B = 'CSEN503_Benchmark_Payload_Arabic_مرحبا_Pipes|Quotes"Braces{}_1234567890_ABCDEFGHIJKLMN';

function stats(arr) {
    const sorted = [...arr].sort((a, b) => a - b);
    const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
    const variance = arr.reduce((s, v) => s + (v - mean) ** 2, 0) / arr.length;
    return {
        mean: mean.toFixed(2),
        min: sorted[0].toFixed(2),
        max: sorted[sorted.length - 1].toFixed(2),
        sd: Math.sqrt(variance).toFixed(2),
    };
}

async function startTempServer(useSqlite = true) {
    const metrics = new MetricsCollector();
    const connManager = new ConnectionManager(metrics);
    const store = useSqlite ? new SqliteStore({ inMemory: false, dbPath: ':memory:', seed: false }) : new InMemoryStore();
    // When testing true disk SQLite vs InMemory, use a temporary disk DB file
    let tempDbPath = null;
    let activeStore = store;
    if (useSqlite === 'disk') {
        const os = require('node:os');
        const path = require('node:path');
        tempDbPath = path.join(os.tmpdir(), `csen503_bench_${Date.now()}.db`);
        activeStore = new SqliteStore({ dbPath: tempDbPath, seed: false });
    }

    const router = createRouter({ connManager, store: activeStore, metrics });
    const server = http.createServer();
    const wss = new WebSocketServer({ server });

    wss.on('connection', (ws, req) => {
        const protoKey = selectProtocol(req, ws.protocol);
        const conn = connManager.addConnection(ws, protoKey, '127.0.0.1');
        ws.on('message', (data, isBinary) => router.handleRawFrame(conn, data, isBinary));
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    return {
        port,
        store: activeStore,
        async close() {
            wss.close();
            await new Promise((r) => server.close(r));
            if (typeof activeStore.close === 'function') activeStore.close();
            if (tempDbPath) {
                const fs = require('node:fs');
                for (const ext of ['', '-wal', '-shm']) {
                    try { fs.unlinkSync(tempDbPath + ext); } catch (_) { }
                }
            }
        },
    };
}

function connectBot(port, username, protoKey) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/?proto=${protoKey}`);
        const receivedNumbers = [];
        const seenSeq = new Set();
        let duplicateCount = 0;
        const listeners = [];

        ws.on('open', () => {
            ws.send(encodeFrame(protoKey, { type: 'join', user: username }));
        });

        ws.on('message', (raw) => {
            const msg = decodeFrame(protoKey, raw.toString('utf8'));
            if (msg.type === 'joined') {
                resolve({
                    ws,
                    receivedNumbers,
                    getDuplicates: () => duplicateCount,
                    onDelivery: (fn) => listeners.push(fn),
                    send(to, id, body) {
                        const frame = encodeFrame(protoKey, { type: 'msg', id, to, body });
                        ws.send(frame);
                        return Buffer.byteLength(frame, 'utf8');
                    },
                });
            } else if (msg.type === 'dlv' && msg.from !== username) {
                if (seenSeq.has(msg.seq)) duplicateCount++;
                seenSeq.add(msg.seq);
                for (const fn of listeners) fn(msg);
            }
        });

        ws.on('error', reject);
    });
}

async function measureProtocol(protoKey, samples = 35) {
    const srv = await startTempServer(true);
    const sender = await connectBot(srv.port, 'bot_sender', protoKey);
    const receiver = await connectBot(srv.port, 'bot_receiver', protoKey);

    const latencies = [];
    let wireBytes = 0;
    let pendingResolve = null;

    receiver.onDelivery((msg) => {
        const num = Number(msg.body.split(':')[0]);
        if (Number.isFinite(num)) receiver.receivedNumbers.push(num);
        if (pendingResolve) pendingResolve();
    });

    // Warmup (5 samples discarded per guide Phase 12)
    for (let i = 0; i < samples; i++) {
        const t0 = performance.now();
        const done = new Promise((r) => { pendingResolve = r; });
        wireBytes = sender.send('bot_receiver', `id_${i}`, `${i}:${PAYLOAD_100B}`);
        await done;
        const dt = performance.now() - t0;
        if (i >= 5) latencies.push(dt);
    }

    // Gap & Duplicate Check
    let gaps = 0;
    for (let i = 0; i < samples; i++) {
        if (receiver.receivedNumbers[i] !== i) gaps++;
    }

    sender.ws.close();
    receiver.ws.close();
    await srv.close();

    return {
        samples: latencies.length,
        wireBytes,
        gaps,
        duplicates: receiver.getDuplicates(),
        ...stats(latencies),
    };
}

async function measureScalability(clientCount, msgsPerPair = 30) {
    const srv = await startTempServer(true);
    const bots = [];
    for (let i = 0; i < clientCount; i++) {
        bots.push(await connectBot(srv.port, `scale_${i}`, 'a'));
    }

    const latencies = [];
    const tStart = performance.now();

    for (let m = 0; m < msgsPerPair; m++) {
        const roundPromises = [];
        for (let i = 0; i < clientCount; i += 2) {
            const s = bots[i];
            const r = bots[i + 1];
            const t0 = performance.now();
            const p = new Promise((resolve) => {
                const handler = (dlv) => {
                    if (dlv.id === `sc_${i}_${m}`) {
                        latencies.push(performance.now() - t0);
                        resolve();
                    }
                };
                r.onDelivery(handler);
            });
            s.send(`scale_${i + 1}`, `sc_${i}_${m}`, PAYLOAD_100B);
            roundPromises.push(p);
        }
        await Promise.all(roundPromises);
    }

    const totalSec = (performance.now() - tStart) / 1000;
    const totalMsgs = (clientCount / 2) * msgsPerPair;
    for (const b of bots) b.ws.close();
    await srv.close();

    return {
        clientCount,
        throughput: (totalMsgs / totalSec).toFixed(1),
        ...stats(latencies),
    };
}

async function measureStorageMode(mode, samples = 35) {
    const srv = await startTempServer(mode);
    const sender = await connectBot(srv.port, 'st_a', 'a');
    const receiver = await connectBot(srv.port, 'st_b', 'a');
    const latencies = [];
    let pending = null;
    receiver.onDelivery(() => { if (pending) pending(); });

    for (let i = 0; i < samples; i++) {
        const t0 = performance.now();
        const p = new Promise((r) => { pending = r; });
        sender.send('st_b', `st_${i}`, PAYLOAD_100B);
        await p;
        if (i >= 5) latencies.push(performance.now() - t0);
    }

    sender.ws.close();
    receiver.ws.close();
    await srv.close();
    return stats(latencies);
}
async function measureGroupSize(memberCount, samples = 35) {
    const srv = await startTempServer(true);
    const names = Array.from({ length: memberCount }, (_, i) => `gm_${i}`);
    const bots = [];
    for (const n of names) bots.push(await connectBot(srv.port, n, 'a'));
    for (const n of names) srv.store.registerUser(n, 'pass1234');
    const made = srv.store.createGroup('bench', names, names[0]);
    if (!made.ok) throw new Error(made.text);
    const latencies = [];
       
    for (let i = 0; i < samples; i++) {
        const id = `grp_${memberCount}_${i}`, t0 = performance.now();
        const arrived = bots.slice(1).map((b) => new Promise((resolve) =>
            b.onDelivery((d) => { if (d.id === id) resolve(); })));
        bots[0].send(made.group.id, id, PAYLOAD_100B);
        await Promise.all(arrived); 
        if (i >= 5) latencies.push(performance.now() - t0); 
    }
    
    for (const b of bots) b.ws.close();
    await srv.close();
    return stats(latencies);
}

(async () => {
    console.log('Running CSEN 503 Automated Reliability & Performance Suite (N=30 samples/condition)...\n');

    const protoA = await measureProtocol('a', 35);
    const protoB = await measureProtocol('b', 35);
    console.log('=== 1. PROTOCOL COMPARISON (100-byte payload, single clock, N=30) ===');
    console.table([
        { Protocol: 'Protocol A (JSON)', 'Bytes/Frame': protoA.wireBytes, 'Mean (ms)': protoA.mean, 'Min (ms)': protoA.min, 'Max (ms)': protoA.max, 'SD (ms)': protoA.sd, Gaps: protoA.gaps, Duplicates: protoA.duplicates },
        { Protocol: 'Protocol B (Pipe)', 'Bytes/Frame': protoB.wireBytes, 'Mean (ms)': protoB.mean, 'Min (ms)': protoB.min, 'Max (ms)': protoB.max, 'SD (ms)': protoB.sd, Gaps: protoB.gaps, Duplicates: protoB.duplicates },
    ]);

    console.log('\n=== 2. SCALABILITY (Protocol A, varying active connections, N>=30) ===');
    const scaleRows = [];
    for (const n of [2, 4, 8, 16]) {
        const res = await measureScalability(n, 30);
        scaleRows.push({ 'Active Clients': n, 'Msgs/sec': res.throughput, 'Mean Latency (ms)': res.mean, 'Min (ms)': res.min, 'Max (ms)': res.max, 'SD (ms)': res.sd });
    }
    console.table(scaleRows);

    console.log('\n=== 3. ADDITIONAL FEATURE COST: SQLite Disk WAL vs In-Memory Store (N=30) ===');
    const diskRes = await measureStorageMode('disk', 35);
    const memRes = await measureStorageMode(false, 35);
    console.table([
        { Storage: 'Persistent SQLite (Disk WAL)', 'Mean (ms)': diskRes.mean, 'Min (ms)': diskRes.min, 'Max (ms)': diskRes.max, 'SD (ms)': diskRes.sd },
        { Storage: 'In-Memory Store (No Disk I/O)', 'Mean (ms)': memRes.mean, 'Min (ms)': memRes.min, 'Max (ms)': memRes.max, 'SD (ms)': memRes.sd },
    ]);
      console.log('\n=== 3b. GROUP SIZE: fan-out latency to the LAST member (N=30) ===');
    const g3 = await measureGroupSize(3);
    const g10 = await measureGroupSize(10);
    console.table([
        { 'Group size': 3, 'Mean (ms)': g3.mean, 'Min (ms)': g3.min, 'Max (ms)': g3.max, 'SD (ms)': g3.sd },
        { 'Group size': 10, 'Mean (ms)': g10.mean, 'Min (ms)': g10.min, 'Max (ms)': g10.max, 'SD (ms)': g10.sd },
    ]);
})();
