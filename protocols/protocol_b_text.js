// protocols/protocol_b_text.js

/**
 * PROTOCOL B: Pipe-Delimited Text Codec
 *
 * Implements all Phase 8 application-layer wire frames:
 *   C -> S : JOIN|user
 *   S -> C : WELCOME|user|last_seq
 *   C -> S : MSG|id|to|body            (body is everything after 3rd pipe)
 *   S -> C : ACK|id
 *   S -> C : DLV|seq|id|from|ts|body   (body is everything after 5th pipe)
 *   C -> S : SYNC|last_seq
 *   S -> C : USERS|u1,u2,u3
 *   Both   : PING|ts  /  PONG|ts
 *   S -> C : ERR|code|text             (text is everything after 2nd pipe)
 *
 * CRITICAL RULE (Body-Last Rule):
 * Free-text fields (`body` and error `text`) are ALWAYS placed last and we split
 * only on the first N pipes, so pipes ('|'), quotes, backslashes, Arabic text,
 * and real line breaks inside messages survive completely intact.
 */

/**
 * Splits `frameString` on AT MOST the first `maxPipes` pipe characters.
 * Everything after the Nth pipe stays untouched in the final element.
 */
function splitFirstNPipes(frameString, maxPipes) {
    const parts = [];
    let start = 0;
    let count = 0;

    for (let i = 0; i < frameString.length; i++) {
        if (frameString[i] === '|') {
            parts.push(frameString.slice(start, i));
            start = i + 1;
            count++;
            if (count === maxPipes) {
                parts.push(frameString.slice(start));
                return parts;
            }
        }
    }

    parts.push(frameString.slice(start));
    return parts;
}

// 1. THE ENCODER (Internal Object -> Pipe-Delimited Wire String)
function encode(internalMessage) {
    const rawType = String(internalMessage.type || internalMessage.t || '').toLowerCase();

    switch (rawType) {
        case 'join':
            return `JOIN|${internalMessage.user}`;
        case 'joined':
        case 'welcome':
            return `WELCOME|${internalMessage.user}|${internalMessage.last_seq ?? 0}`;
        case 'msg':
            return `MSG|${internalMessage.id}|${internalMessage.to}|${internalMessage.body ?? ''}`;
        case 'ack':
            return `ACK|${internalMessage.id}`;
        case 'dlv':
            return `DLV|${internalMessage.seq}|${internalMessage.id}|${internalMessage.from}|${internalMessage.ts}|${internalMessage.body ?? ''}`;
        case 'sync':
            return `SYNC|${internalMessage.last_seq ?? 0}`;
        case 'users':
            return `USERS|${Array.isArray(internalMessage.users) ? internalMessage.users.join(',') : ''}`;
        case 'ping':
            return `PING|${internalMessage.ts}`;
        case 'pong':
            return `PONG|${internalMessage.ts}`;
        case 'err':
            return `ERR|${internalMessage.code || 'ERROR'}|${internalMessage.text || ''}`;
        default:
            throw new Error(`Unsupported Protocol B message type: ${rawType}`);
    }
}

// 2. THE DECODER (Pipe-Delimited Wire String -> Internal Object)
function decode(frameString) {
    try {
        if (typeof frameString !== 'string' || frameString.length === 0) {
            throw new Error('Empty or non-string frame');
        }

        const firstPipe = frameString.indexOf('|');
        if (firstPipe === -1) {
            throw new Error('Missing pipe delimiter');
        }

        const head = frameString.slice(0, firstPipe).trim().toUpperCase();

        switch (head) {
            case 'JOIN': {
                const parts = splitFirstNPipes(frameString, 1);
                if (!parts[1]) throw new Error('JOIN requires username');
                return { type: 'join', user: parts[1].trim() };
            }
            case 'WELCOME': {
                const parts = splitFirstNPipes(frameString, 2);
                if (parts.length < 3) throw new Error('WELCOME requires user and last_seq');
                return { type: 'joined', user: parts[1], last_seq: Number(parts[2]) || 0 };
            }
            case 'MSG': {
                const parts = splitFirstNPipes(frameString, 3);
                if (parts.length < 4) throw new Error('MSG requires id, to, and body');
                return { type: 'msg', id: parts[1], to: parts[2], body: parts[3] };
            }
            case 'ACK': {
                const parts = splitFirstNPipes(frameString, 1);
                if (!parts[1]) throw new Error('ACK requires message id');
                return { type: 'ack', id: parts[1] };
            }
            case 'DLV': {
                const parts = splitFirstNPipes(frameString, 5);
                if (parts.length < 6) throw new Error('DLV requires seq, id, from, ts, and body');
                return {
                    type: 'dlv',
                    seq: Number(parts[1]),
                    id: parts[2],
                    from: parts[3],
                    ts: Number(parts[4]),
                    body: parts[5],
                };
            }
            case 'SYNC': {
                const parts = splitFirstNPipes(frameString, 1);
                const lastSeq = Number(parts[1]);
                if (!Number.isFinite(lastSeq) || lastSeq < 0) throw new Error('Invalid SYNC cursor');
                return { type: 'sync', last_seq: Math.floor(lastSeq) };
            }
            case 'USERS': {
                const parts = splitFirstNPipes(frameString, 1);
                const list = parts[1] ? parts[1].split(',').filter(Boolean) : [];
                return { type: 'users', users: list };
            }
            case 'PING': {
                const parts = splitFirstNPipes(frameString, 1);
                return { type: 'ping', ts: Number(parts[1]) || 0 };
            }
            case 'PONG': {
                const parts = splitFirstNPipes(frameString, 1);
                return { type: 'pong', ts: Number(parts[1]) || 0 };
            }
            case 'ERR': {
                const parts = splitFirstNPipes(frameString, 2);
                return { type: 'err', code: parts[1] || 'ERROR', text: parts[2] || '' };
            }
            default:
                return { type: 'err', code: 'UNKNOWN_FRAME', text: `Unknown frame type: ${head}` };
        }
    } catch (error) {
        console.error('Protocol B Decode Error:', error.message);
        return { type: 'err', code: 'MALFORMED_FRAME', text: error.message };
    }
}

module.exports = {
    encode,
    decode,
    splitFirstNPipes,
    name: 'Protocol B (Pipe Text)',
};