// server/net/protocolBridge.js

/**
 * APPLICATION LAYER PROTOCOL SELECTOR & BRIDGE
 * Supports all 1-to-1 chat, Auth (Register/Login), and Group Chat frames across BOTH:
 *  - Protocol A: JSON ('chat.json' / ?proto=a)
 *  - Protocol B: Pipe-delimited text ('chat.text' / ?proto=b)
 */

const protocolA = require('../../protocols/protocol_a_json');
const protocolB = require('../../protocols/protocol_b_text');

const MAX_FRAME_BYTES = 16384;
const MAX_BODY_CHARS = 4000;
const SUPPORTED_SUBPROTOCOLS = ['chat.json', 'chat.text'];

function selectProtocol(req, negotiatedSubprotocol) {
    if (negotiatedSubprotocol === 'chat.text') return 'b';
    if (negotiatedSubprotocol === 'chat.json') return 'a';

    try {
        const url = new URL(req.url || '/', 'http://localhost');
        const protoParam = (url.searchParams.get('proto') || '').toLowerCase();
        if (protoParam === 'b' || protoParam === 'text' || protoParam === 'pipe') return 'b';
        if (protoParam === 'a' || protoParam === 'json') return 'a';
    } catch (_) { }

    return (process.env.DEFAULT_PROTOCOL || 'a').toLowerCase() === 'b' ? 'b' : 'a';
}

function getProtocolLabel(protoKey) {
    return protoKey === 'b' ? protocolB.name : protocolA.name;
}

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
        return { ...decoded, type: String(decoded.type).toLowerCase() };
    }

    // --- PROTOCOL B: PIPE-DELIMITED TEXT ---
    const firstPipe = rawFrame.indexOf('|');
    const head = (firstPipe === -1 ? rawFrame : rawFrame.slice(0, firstPipe)).trim().toUpperCase();

    // AUTH|mode|user|password (password is last field so special characters in passwords are safe)
    if (head === 'AUTH') {
        const parts = splitFirstNPipes(rawFrame, 3);
        if (parts.length < 4 || !parts[2]) {
            return { type: 'err', code: 'MALFORMED_AUTH', text: 'Expected AUTH|mode|user|password' };
        }
        return { type: 'join', mode: parts[1].trim(), user: parts[2].trim(), pass: parts[3] };
    }

    // GRP_CREATE|groupName|u1,u2,u3
    if (head === 'GRP_CREATE') {
        const parts = splitFirstNPipes(rawFrame, 2);
        if (parts.length < 3 || !parts[1]) {
            return { type: 'err', code: 'MALFORMED_GROUP', text: 'Expected GRP_CREATE|name|u1,u2,u3' };
        }
        const members = parts[2].split(',').map((s) => s.trim()).filter(Boolean);
        return { type: 'group_create', group: parts[1].trim(), members };
    }

    return protocolB.decode(rawFrame);
}

function encodeFrame(protoKey, internalMessage) {
    const type = String(internalMessage.type || internalMessage.t || '').toLowerCase();

    if (protoKey !== 'b') {
        return protocolA.encode({ ...internalMessage, type, t: type });
    }

    // Protocol B extensions for Groups & Self-History routing
    if (type === 'groups') {
        const serialized = (internalMessage.groups || [])
            .map((g) => `${g.id}:${(g.members || []).join(',')}`)
            .join(';');
        return `GROUPS|${serialized}`;
    }

    if (type === 'dlv') {
        // Encode `from>to` in sender slot when needed for group chat or 2nd-device sent-history
        // while keeping the exact 5-pipe DLV|seq|id|fromField|ts|body format!
        const needsTargetTag =
            internalMessage.isGroup ||
            (internalMessage.to && internalMessage.to.startsWith('grp_')) ||
            (internalMessage.to && internalMessage.recipient === internalMessage.from);
        const fromField = needsTargetTag
            ? `${internalMessage.from}>${internalMessage.to}`
            : internalMessage.from;

        return protocolB.encode({
            ...internalMessage,
            type: 'dlv',
            from: fromField,
        });
    }

    return protocolB.encode({ ...internalMessage, type });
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