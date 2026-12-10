// JavaScript source code
// client/protocolAdapter.js

/**
 * CLIENT-SIDE APPLICATION PROTOCOL ADAPTER
 * Provides a uniform `{ subprotocol, label, protoKey, encode, decode }` interface
 * in the browser so the UI and reconnect engine work identically on both:
 *  - Protocol A: JSON over WebSocket ('chat.json')
 *  - Protocol B: Pipe-delimited text over WebSocket ('chat.text')
 */

window.ChatApp = window.ChatApp || {};

(function () {
    /**
     * Splits `str` on AT MOST the first `maxPipes` pipe ('|') characters.
     * Preserves pipes, quotes, newlines, and Arabic characters inside the trailing body.
     */
    function splitFirstNPipes(str, maxPipes) {
        const parts = [];
        let start = 0;
        let pipes = 0;

        for (let i = 0; i < str.length; i++) {
            if (str[i] === '|') {
                parts.push(str.slice(start, i));
                start = i + 1;
                pipes++;
                if (pipes === maxPipes) {
                    parts.push(str.slice(start));
                    return parts;
                }
            }
        }

        parts.push(str.slice(start));
        return parts;
    }

    function createProtocolAdapter(requestedKey) {
        const protoKey = String(requestedKey || 'a').toLowerCase() === 'b' ? 'b' : 'a';

        // --- PROTOCOL A: JSON ---
        if (protoKey === 'a') {
            return {
                protoKey: 'a',
                subprotocol: 'chat.json',
                label: 'Protocol A (JSON)',

                encode(msg) {
                    // Always use native JSON.stringify — never concatenate strings manually
                    return JSON.stringify({ ...msg, t: msg.type });
                },

                decode(rawFrame) {
                    try {
                        const parsed = JSON.parse(rawFrame);
                        const type = String(parsed.type || parsed.t || '').toLowerCase();
                        return { ...parsed, type };
                    } catch (_) {
                        return { type: 'err', code: 'MALFORMED_JSON', text: 'Invalid JSON received' };
                    }
                },
            };
        }

        // --- PROTOCOL B: PIPE-DELIMITED TEXT ---
        return {
            protoKey: 'b',
            subprotocol: 'chat.text',
            label: 'Protocol B (Pipe Text)',

            encode(msg) {
                switch (msg.type) {
                    case 'join':
                        return 'JOIN|' + msg.user;
                    case 'msg':
                        return 'MSG|' + msg.id + '|' + msg.to + '|' + msg.body;
                    case 'sync':
                        return 'SYNC|' + (msg.last_seq ?? 0);
                    case 'ping':
                        return 'PING|' + msg.ts;
                    case 'pong':
                        return 'PONG|' + msg.ts;
                    default:
                        throw new Error('Cannot encode unknown type in Protocol B: ' + msg.type);
                }
            },

            decode(rawFrame) {
                const firstPipe = rawFrame.indexOf('|');
                const head = (firstPipe === -1 ? rawFrame : rawFrame.slice(0, firstPipe))
                    .trim()
                    .toUpperCase();

                switch (head) {
                    case 'WELCOME': {
                        const p = splitFirstNPipes(rawFrame, 2);
                        return { type: 'joined', user: p[1], last_seq: Number(p[2]) || 0 };
                    }
                    case 'ACK': {
                        const p = splitFirstNPipes(rawFrame, 1);
                        return { type: 'ack', id: p[1] };
                    }
                    case 'DLV': {
                        const p = splitFirstNPipes(rawFrame, 5);
                        return {
                            type: 'dlv',
                            seq: Number(p[1]),
                            id: p[2],
                            from: p[3],
                            ts: Number(p[4]),
                            body: p[5] ?? '',
                        };
                    }
                    case 'USERS': {
                        const p = splitFirstNPipes(rawFrame, 1);
                        const users = p[1] ? p[1].split(',').filter(Boolean) : [];
                        return { type: 'users', users };
                    }
                    case 'PING': {
                        const p = splitFirstNPipes(rawFrame, 1);
                        return { type: 'ping', ts: Number(p[1]) || 0 };
                    }
                    case 'PONG': {
                        const p = splitFirstNPipes(rawFrame, 1);
                        return { type: 'pong', ts: Number(p[1]) || 0 };
                    }
                    case 'ERR': {
                        const p = splitFirstNPipes(rawFrame, 2);
                        return { type: 'err', code: p[1] || 'ERROR', text: p[2] || 'Server error' };
                    }
                    default:
                        return { type: 'err', code: 'UNKNOWN_FRAME', text: 'Unrecognized frame: ' + head };
                }
            },
        };
    }

    window.ChatApp.createProtocolAdapter = createProtocolAdapter;
})();