// client/protocolAdapter.js

window.ChatApp = window.ChatApp || {};

(function () {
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

        if (protoKey === 'a') {
            return {
                protoKey: 'a',
                subprotocol: 'chat.json',
                label: 'Protocol A (JSON)',
                encode(msg) {
                    return JSON.stringify({ ...msg, t: msg.type });
                },
                decode(rawFrame) {
                    try {
                        const parsed = JSON.parse(rawFrame);
                        return { ...parsed, type: String(parsed.type || parsed.t || '').toLowerCase() };
                    } catch (_) {
                        return { type: 'err', code: 'MALFORMED_JSON', text: 'Invalid JSON received' };
                    }
                },
            };
        }

        return {
            protoKey: 'b',
            subprotocol: 'chat.text',
            label: 'Protocol B (Pipe Text)',
            encode(msg) {
                switch (msg.type) {
                    case 'join':
                        if (msg.pass || msg.mode) {
                            return `AUTH|${msg.mode || 'login'}|${msg.user}|${msg.pass || ''}`;
                        }
                        return 'JOIN|' + msg.user;
                    case 'group_create':
                        return `GRP_CREATE|${msg.group}|${(msg.members || []).join(',')}`;
                    case 'msg':
                        return 'MSG|' + msg.id + '|' + msg.to + '|' + msg.body;
                    case 'sync':
                        return 'SYNC|' + (msg.last_seq ?? 0);
                    case 'ping':
                        return 'PING|' + msg.ts;
                    case 'pong':
                        return 'PONG|' + msg.ts;
                    default:
                        throw new Error('Unsupported Protocol B type: ' + msg.type);
                }
            },
            decode(rawFrame) {
                const firstPipe = rawFrame.indexOf('|');
                const head = (firstPipe === -1 ? rawFrame : rawFrame.slice(0, firstPipe)).trim().toUpperCase();

                switch (head) {
                    case 'WELCOME': {
                        const p = splitFirstNPipes(rawFrame, 2);
                        return { type: 'joined', user: p[1], last_seq: Number(p[2]) || 0 };
                    }
                    case 'GROUPS': {
                        const p = splitFirstNPipes(rawFrame, 1);
                        const groups = (p[1] || '')
                            .split(';')
                            .filter(Boolean)
                            .map((entry) => {
                                const [id, membersCsv] = entry.split(':');
                                return { id, members: membersCsv ? membersCsv.split(',').filter(Boolean) : [] };
                            });
                        return { type: 'groups', groups };
                    }
                    case 'ACK': {
                        const p = splitFirstNPipes(rawFrame, 1);
                        return { type: 'ack', id: p[1] };
                    }
                    case 'DLV': {
                        const p = splitFirstNPipes(rawFrame, 5);
                        let from = p[3] || '';
                        let to = '';
                        if (from.includes('>')) {
                            const pair = from.split('>');
                            from = pair[0];
                            to = pair[1];
                        }
                        return {
                            type: 'dlv',
                            seq: Number(p[1]),
                            id: p[2],
                            from,
                            to,
                            isGroup: to.startsWith('grp_'),
                            ts: Number(p[4]),
                            body: p[5] ?? '',
                        };
                    }
                    case 'USERS': {
                        const p = splitFirstNPipes(rawFrame, 1);
                        return { type: 'users', users: p[1] ? p[1].split(',').filter(Boolean) : [] };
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