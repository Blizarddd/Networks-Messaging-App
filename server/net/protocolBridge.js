// server/net/protocolBridge.js

/**
 * APPLICATION LAYER PROTOCOL SELECTOR & BRIDGE
 * Connects the WebSocket server to Member 2's Protocol A (JSON) and
 * Protocol B (Pipe-delimited text) codecs behind a unified encode/decode API.
 *
 * Supported protocol selection per connection:
 *  1. WebSocket Subprotocol header: 'chat.json' (Proto A) or 'chat.text' (Proto B)
 *  2. URL Query Parameter: ?proto=a or ?proto=b
 */

const protocolA = require('../../protocols/protocol_a_json');
const protocolB = require('../../protocols/protocol_b_text');

const MAX_FRAME_BYTES = 16384; // 16 KB max frame safeguard
const MAX_BODY_CHARS = 4000;   // Max chat text characters per message
const SUPPORTED_SUBPROTOCOLS = ['chat.json', 'chat.text'];

/**
 * Determines whether a client connection uses Protocol A ('a') or Protocol B ('b').
 */
function selectProtocol(req, negotiatedSubprotocol) {
    if (negotiatedSubprotocol === 'chat.text') return 'b';
    if (negotiatedSubprotocol === 'chat.json') return 'a';

    try {
        const url = new URL(req.url || '/', 'http://localhost');
        const protoParam = (url.searchParams.get('proto') || '').toLowerCase();
        if (protoParam === 'b' || protoParam === 'text' || protoParam === 'pipe') {
            return 'b';
        }
        if (protoParam === 'a' || protoParam === 'json') {
            return 'a';
        }
    } catch (_) {
        // Fall back to default protocol if URL parsing fails
    }

    return (process.env.DEFAULT_PROTOCOL || 'a').toLowerCase() === 'b' ? 'b' : 'a';
}

function getProtocolLabel(protoKey) {
    return protoKey === 'b' ? protocolB.name : protocolA.name;
}

/**
 * Splits a string on AT MOST the first `maxPipes` pipe ('|') characters.
 * Everything after the Nth pipe is kept intact as the last element (Body-Last Rule).
 */
function splitFirstNPipes(str, maxPipes) {
    const result = [];
    let start = 0;
    let pipesFound = 0;

    for (let i = 0; i < str.length; i++) {
        if (str[i] === '|') {
            result.push(str.slice(start, i));
            start = i + 1;
            pipesFound++;
            if (pipesFound === maxPipes) {
                result.push(str.slice(start));
                return result;
            }
        }
    }
    result.push(str.slice(start));
    return result;
}

/**
 * Decodes an incoming UTF-8 WebSocket text frame into a normalized internal object.
 * Normalized objects always have a lowercase `type` field:
 *   'join' | 'msg' | 'sync' | 'ping' | 'pong' | 'err'
 */
function decodeFrame(protoKey, rawFrame) {
    if (typeof rawFrame !== 'string') {
        return { type: 'err', code: 'INVALID_FRAME', text: 'Frame must be UTF-8 text' };
    }

    if (Buffer.byteLength(rawFrame, 'utf8') > MAX_FRAME_BYTES) {
        return { type: 'err', code: 'FRAME_TOO_LARGE', text: `Max frame size is ${MAX_FRAME_BYTES} bytes` };
    }

    // --- PROTOCOL A: JSON ---
    if (protoKey !== 'b') {
        let decoded = protocolA.decode(rawFrame);

        // Compatibility check: also accept 't' if a client sends {"t":"join",...} per the PDF guide
        if (decoded && decoded.type === 'err' && decoded.code === 'MALFORMED_JSON') {
            try {
                const parsed = JSON.parse(rawFrame);
                if (parsed && typeof parsed === 'object' && parsed.t && !parsed.type) {
                    parsed.type = parsed.t;
                    decoded = parsed;
                }
            } catch (_) {
                return decoded;
            }
        }

        if (!decoded || typeof decoded !== 'object' || !decoded.type) {
            return { type: 'err', code: 'MALFORMED_JSON', text: 'Invalid JSON frame' };
        }

        return {
            ...decoded,
            type: String(decoded.type).toLowerCase(),
        };
    }

    // --- PROTOCOL B: PIPE-DELIMITED TEXT ---
    const firstPipe = rawFrame.indexOf('|');
    const head = (firstPipe === -1 ? rawFrame : rawFrame.slice(0, firstPipe)).trim().toUpperCase();

    switch (head) {
        case 'MSG': {
            // Delegate directly to Member 2's Protocol B codec (3-pipe body-last rule)
            const msgObj = protocolB.decode(rawFrame);
            if (msgObj.type === 'err') return msgObj;
            return {
                type: 'msg',
                id: msgObj.id,
                to: msgObj.to,
                body: msgObj.body,
            };
        }
        case 'JOIN': {
            const parts = splitFirstNPipes(rawFrame, 1);
            if (parts.length < 2 || !parts[1]) {
                return { type: 'err', code: 'MALFORMED_JOIN', text: 'Expected JOIN|user' };
            }
            return { type: 'join', user: parts[1].trim() };
        }
        case 'SYNC': {
            const parts = splitFirstNPipes(rawFrame, 1);
            const lastSeq = Number(parts[1]);
            if (parts.length < 2 || !Number.isFinite(lastSeq) || lastSeq < 0) {
                return { type: 'err', code: 'MALFORMED_SYNC', text: 'Expected SYNC|last_seq' };
            }
            return { type: 'sync', last_seq: Math.floor(lastSeq) };
        }
        case 'PING': {
            const parts = splitFirstNPipes(rawFrame, 1);
            return { type: 'ping', ts: Number(parts[1]) || Date.now() };
        }
        case 'PONG': {
            const parts = splitFirstNPipes(rawFrame, 1);
            return { type: 'pong', ts: Number(parts[1]) || 0 };
        }
        default:
            return { type: 'err', code: 'UNKNOWN_TYPE', text: `Unknown Protocol B frame: ${head}` };
    }
}

/**
 * Encodes an internal message object into a wire frame string for the client's protocol.
 */
function encodeFrame(protoKey, internalMessage) {
    const type = String(internalMessage.type || internalMessage.t || '').toLowerCase();

    // --- PROTOCOL A: JSON ---
    if (protoKey !== 'b') {
        return protocolA.encode({
            ...internalMessage,
            type,
            t: type, // Include 't' alias so any client following the PDF table also works seamlessly
        });
    }

    // --- PROTOCOL B: PIPE-DELIMITED TEXT ---
    switch (type) {
        case 'joined':
            return `WELCOME|${internalMessage.user}|${internalMessage.last_seq ?? 0}`;
        case 'msg':
            return protocolB.encode({
                type: 'MSG',
                id: internalMessage.id,
                to: internalMessage.to,
                body: internalMessage.body ?? '',
            });
        case 'ack':
            return `ACK|${internalMessage.id}`;
        case 'dlv':
            // Body is strictly the last field (after the 5th pipe) so pipes/newlines survive intact
            return `DLV|${internalMessage.seq}|${internalMessage.id}|${internalMessage.from}|${internalMessage.ts}|${internalMessage.body ?? ''}`;
        case 'users':
            return `USERS|${Array.isArray(internalMessage.users) ? internalMessage.users.join(',') : ''}`;
        case 'ping':
            return `PING|${internalMessage.ts}`;
        case 'pong':
            return `PONG|${internalMessage.ts}`;
        case 'err':
            return `ERR|${internalMessage.code || 'ERROR'}|${internalMessage.text || 'Request error'}`;
        default:
            return `ERR|UNSUPPORTED_ENCODE|Cannot encode frame type ${type}`;
    }
}

module.exports = {
    MAX_FRAME_BYTES,
    MAX_BODY_CHARS,
    SUPPORTED_SUBPROTOCOLS,
    selectProtocol,
    getProtocolLabel,
    decodeFrame,
    encodeFrame,
};