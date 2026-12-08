// JavaScript source code
// protocols/protocol_a_json.js

/**
 * PROTOCOL A: JSON Codec
 * 
 * This module translates our "Internal Message" into a JSON string 
 * to send over the WebSocket, and translates incoming JSON strings 
 * back into an "Internal Message".
 */

// 1. THE ENCODER (Internal Object -> JSON String)
function encode(internalMessage) {
    // We use the built-in JSON.stringify. 
    // RULE: Never build JSON by hand (e.g., '{"type":"' + type + '"}'). 
    // Using the built-in function guarantees special characters (like quotes or Arabic text) are escaped safely!
    return JSON.stringify(internalMessage);
}

// 2. THE DECODER (JSON String -> Internal Object)
function decode(jsonString) {
    try {
        // We use the built-in JSON.parse to safely turn the string back into an object.
        const internalMessage = JSON.parse(jsonString);

        // Basic validation: ensure it actually has a 'type' field so the server doesn't crash.
        if (!internalMessage.type) {
            throw new Error("Missing message type");
        }

        return internalMessage;
    } catch (error) {
        // If the JSON is malformed, we return an error object instead of crashing the server.
        console.error("Protocol A Decode Error:", error.message);
        return { type: 'err', code: 'MALFORMED_JSON', text: 'Invalid JSON frame' };
    }
}

// 3. EXPORTS (Making it available for the rest of the app to use)
module.exports = {
    encode,
    decode,
    name: 'Protocol A (JSON)'
};