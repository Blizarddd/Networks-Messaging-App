// server/chat/inMemoryStore.js

/**
 * RELIABLE MESSAGE & INBOX STORE (Pluggable Interface for SQLite)
 * Implements the exact Phase 5 reliability guarantees:
 *  1. Idempotent deduplication on (sender, clientId) — client retries never duplicate.
 *  2. Monotonically increasing sequence number (`seq`) per inbox entry.
 *  3. Cursor-based offline sync (`getInboxAfter(user, lastSeq)`).
 *
 * Note: Member 4 can drop in a SQLite implementation exposing the exact same
 * `saveMessage`, `getInboxAfter`, and `getLatestSeq` methods.
 */

class InMemoryStore {
    constructor() {
        this.nextMsgInternalId = 1;
        this.nextSeq = 1;

        // Deduplication index: `${sender}:${clientId}` -> message record
        this.dedupIndex = new Map();

        // Per-user ordered inbox: username -> Array<{ seq, id, from, to, body, ts }>
        this.inboxes = new Map();
    }

    /**
     * Stores a message and appends an inbox entry for the recipient.
     * If (sender, clientId) was already stored, returns `{ duplicated: true }`
     * without creating a second inbox entry.
     */
    saveMessage({ sender, clientId, to, body, ts }) {
        const dedupKey = `${sender}:${clientId}`;
        if (this.dedupIndex.has(dedupKey)) {
            return {
                duplicated: true,
                delivery: this.dedupIndex.get(dedupKey),
            };
        }

        const seq = this.nextSeq++;
        const delivery = {
            internalId: this.nextMsgInternalId++,
            seq,
            id: clientId,
            from: sender,
            to,
            body,
            ts,
        };

        this.dedupIndex.set(dedupKey, delivery);

        if (!this.inboxes.has(to)) {
            this.inboxes.set(to, []);
        }
        this.inboxes.get(to).push(delivery);

        return {
            duplicated: false,
            delivery,
        };
    }

    /**
     * Returns all inbox deliveries for `recipient` with `seq > lastSeq`, ordered by `seq`.
     */
    getInboxAfter(recipient, lastSeq = 0) {
        const list = this.inboxes.get(recipient) || [];
        return list.filter((entry) => entry.seq > lastSeq);
    }

    /**
     * Returns the highest sequence number currently in `recipient`'s inbox (0 if empty).
     */
    getLatestSeq(recipient) {
        const list = this.inboxes.get(recipient);
        if (!list || list.length === 0) return 0;
        return list[list.length - 1].seq;
    }
}

module.exports = InMemoryStore;