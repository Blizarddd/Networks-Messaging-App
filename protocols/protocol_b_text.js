// JavaScript source code
// protocols/protocol_b_text.js

/**
 * PROTOCOL B: Pipe-delimited Text Codec
 * 
 * Format: TYPE|id|to|body
 * 
 * CRITICAL RULE (The Body-Last Rule): 
 * The message body is ALWAYS the last field. We only split on the first 3 pipes.
 * This ensures that if a user types a pipe '|' in their message, it doesn't break the code.
 */

// 1. THE ENCODER (Internal Object -> Pipe String)
function encode(internalMessage) {
    // Example output: MSG|101|yassi|Hello from Protocol B!
    // We use template literals to join the fields with pipes.
    return `${internalMessage.type}|${internalMessage.id}|${internalMessage.to}|${internalMessage.body}`;
}

// 2. THE DECODER (Pipe String -> Internal Object)
function decode(frameString) {
    try {
        // We need to find the first 3 pipes to split the fields safely.
        let pipeCount = 0;
        let bodyStartIndex = -1;

        // Loop through the string to find the 3rd pipe
        for (let i = 0; i < frameString.length; i++) {
            if (frameString[i] === '|') {
                pipeCount++;
                if (pipeCount === 3) {
                    bodyStartIndex = i + 1; // The body starts right after this pipe
                    break;
                }
            }
        }

        // If we didn't find 3 pipes, the message is broken.
        if (pipeCount < 3) {
            throw new Error("Malformed frame: not enough fields");
        }

        // Now we manually extract the first 3 fields
        const partsBeforeBody = frameString.substring(0, bodyStartIndex - 1);
        const fields = partsBeforeBody.split('|');

        const type = fields[0];
        const id = fields[1];
        const to = fields[2];

        // The body is everything from the 3rd pipe to the end of the string.
        // This safely keeps any pipes inside the message body intact!
        const body = frameString.substring(bodyStartIndex);

        return { type, id, to, body };

    } catch (error) {
        console.error("Protocol B Decode Error:", error.message);
        return { type: 'err', code: 'MALFORMED_FRAME', text: 'Invalid pipe frame' };
    }
}

// 3. EXPORTS
module.exports = {
    encode,
    decode,
    name: 'Protocol B (Pipe Text)'
};