// JavaScript source code
// protocols/selector.js

/**
 * PROTOCOL SELECTOR MODULE
 * Maps WebSocket subprotocol names ('chat.json', 'chat.text') or URL query
 * parameters ('?proto=a', '?proto=b') to the corresponding Protocol A or B codec.
 */

const protocolA = require('./protocol_a_json');
const protocolB = require('./protocol_b_text');

const SUBPROTOCOL_TO_KEY = {
    'chat.json': 'a',
    'chat.text': 'b',
};

function resolveProtocolKey({ subprotocol = '', queryProto = '', defaultProto = 'a' } = {}) {
    const cleanSub = String(subprotocol).trim().toLowerCase();
    if (SUBPROTOCOL_TO_KEY[cleanSub]) {
        return SUBPROTOCOL_TO_KEY[cleanSub];
    }

    const cleanQuery = String(queryProto).trim().toLowerCase();
    if (cleanQuery === 'b' || cleanQuery === 'text' || cleanQuery === 'pipe') {
        return 'b';
    }
    if (cleanQuery === 'a' || cleanQuery === 'json') {
        return 'a';
    }

    return String(defaultProto).toLowerCase() === 'b' ? 'b' : 'a';
}

function getCodec(protoKey) {
    return protoKey === 'b' ? protocolB : protocolA;
}

module.exports = {
    SUBPROTOCOL_TO_KEY,
    SUPPORTED_SUBPROTOCOLS: Object.keys(SUBPROTOCOL_TO_KEY),
    resolveProtocolKey,
    getCodec,
};