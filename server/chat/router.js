// server/chat/router.js

/**
 * APPLICATION-LAYER MESSAGE ROUTER
 * Routes Registration/Login ('join'), 1-to-1 & Group Messages ('msg'),
 * Group Creation ('group_create'), Cursor Sync ('sync'), and Heartbeats.
 */

const { decodeFrame, MAX_BODY_CHARS } = require('../net/protocolBridge');

const USERNAME_REGEX = /^[A-Za-z0-9_]{1,24}$/;

function createRouter({ connManager, store, metrics }) {
  function sendUserGroups(username) {
    if (typeof store.getGroupsForUser !== 'function') return;
    const groups = store.getGroupsForUser(username);
    connManager.sendToUser(username, { type: 'groups', groups });
  }

  function handleRawFrame(conn, rawBuffer, isBinary) {
    try {
      if (isBinary) {
        connManager.safeSend(conn, { type: 'err', code: 'TEXT_ONLY', text: 'UTF-8 text only' });
        return;
      }

      const rawText = rawBuffer.toString('utf8');
      metrics.recordBytes(Buffer.byteLength(rawText, 'utf8'));
      conn.lastPong = Date.now();

      const msg = decodeFrame(conn.protoKey, rawText);
      if (msg.type === 'err') {
        connManager.safeSend(conn, msg);
        return;
      }

      switch (msg.type) {
        case 'join':
          return handleJoin(conn, msg);
        case 'msg':
          return handleChatMessage(conn, msg);
        case 'group_create':
          return handleGroupCreate(conn, msg);
        case 'sync':
          return handleSync(conn, msg);
        case 'ping':
          return connManager.safeSend(conn, { type: 'pong', ts: msg.ts || Date.now() });
        case 'pong':
          return connManager.handlePong(conn.connId, Number(msg.ts));
        default:
          return connManager.safeSend(conn, {
            type: 'err',
            code: 'UNKNOWN_TYPE',
            text: `Unsupported message type: ${msg.type}`,
          });
      }
    } catch (err) {
      console.error(`[ROUTER ERR] Conn #${conn.connId}: ${err.message}`);
      connManager.safeSend(conn, {
        type: 'err',
        code: 'INTERNAL_ERROR',
        text: 'Server failed to process frame',
      });
    }
  }

  function handleJoin(conn, msg) {
    const user = typeof msg.user === 'string' ? msg.user.trim() : '';
    if (!USERNAME_REGEX.test(user) || user.startsWith('grp_')) {
      connManager.safeSend(conn, {
        type: 'err',
        code: 'INVALID_USER',
        text: 'Username must be 1-24 letters/digits/underscores (cannot start with grp_)',
      });
      return;
    }

    let isAuthenticated = false;
    if (typeof store.authenticate === 'function') {
      const authResult = store.authenticate(user, msg.pass, msg.mode || 'auto');
      if (!authResult.ok) {
        connManager.safeSend(conn, {
          type: 'err',
          code: authResult.code,
          text: authResult.text,
        });
        return;
      }
      isAuthenticated = Boolean(authResult.authenticated);
    }

    const bindResult = connManager.tryBindUser(conn.connId, user, isAuthenticated);
    if (!bindResult.ok) {
      connManager.safeSend(conn, {
        type: 'err',
        code: 'USERNAME_TAKEN',
        text: bindResult.reason,
      });
      return;
    }

    const latestSeq = store.getLatestSeq(user);
    connManager.safeSend(conn, {
      type: 'joined',
      user,
      users: connManager.getOnlineUsers(),
      last_seq: latestSeq,
    });

    sendUserGroups(user);
    connManager.broadcastPresence();
  }

  function handleGroupCreate(conn, msg) {
    if (!conn.user) {
      return connManager.safeSend(conn, { type: 'err', code: 'NOT_JOINED', text: 'Login first' });
    }
    if (typeof store.createGroup !== 'function') {
      return connManager.safeSend(conn, { type: 'err', code: 'UNSUPPORTED', text: 'Groups disabled' });
    }

    const res = store.createGroup(msg.group, msg.members, conn.user);
    if (!res.ok) {
      return connManager.safeSend(conn, { type: 'err', code: res.code, text: res.text });
    }

    for (const member of res.group.members) {
      sendUserGroups(member);
    }
  }

  function handleChatMessage(conn, msg) {
    if (!conn.user) {
      return connManager.safeSend(conn, { type: 'err', code: 'NOT_JOINED', text: 'Login first' });
    }

    const id = typeof msg.id === 'string' || typeof msg.id === 'number' ? String(msg.id).trim() : '';
    const to = typeof msg.to === 'string' ? msg.to.trim() : '';
    const body = typeof msg.body === 'string' ? msg.body : '';

    if (!id || id.includes('|')) {
      return connManager.safeSend(conn, { type: 'err', code: 'INVALID_ID', text: 'Invalid message id' });
    }
    if (!USERNAME_REGEX.test(to)) {
      return connManager.safeSend(conn, { type: 'err', code: 'INVALID_TARGET', text: 'Invalid target' });
    }
    if (body.length === 0 || body.length > MAX_BODY_CHARS) {
      return connManager.safeSend(conn, {
        type: 'err',
        code: 'INVALID_BODY_LENGTH',
        text: `Body must be 1..${MAX_BODY_CHARS} chars`,
      });
    }

    // 1. COMMIT TO SQLITE FIRST
    const result = store.saveMessage({
      sender: conn.user,
      clientId: id,
      to,
      body,
      ts: Date.now(),
    });

    if (result.error) {
      return connManager.safeSend(conn, {
        type: 'err',
        code: result.error.code,
        text: result.error.text,
      });
    }

    // 2. SEND ACK ONLY AFTER DB COMMIT
    connManager.safeSend(conn, { type: 'ack', id });

    // 3. FAN-OUT TO RECIPIENT(S) IF NEW
    if (!result.duplicated) {
      metrics.recordMessage();
      const deliveries = result.deliveries || (result.delivery ? [{ ...result.delivery, recipient: to }] : []);
      for (const d of deliveries) {
        connManager.sendToUser(d.recipient, {
          type: 'dlv',
          recipient: d.recipient,
          seq: d.seq,
          id: d.id,
          from: d.from,
          to: d.to,
          isGroup: Boolean(d.isGroup),
          body: d.body,
          ts: d.ts,
        });
      }
    }
  }

  function handleSync(conn, msg) {
    if (!conn.user) {
      return connManager.safeSend(conn, { type: 'err', code: 'NOT_JOINED', text: 'Login first' });
    }
    const cursor =
      Number.isFinite(Number(msg.last_seq)) && Number(msg.last_seq) >= 0
        ? Math.floor(Number(msg.last_seq))
        : 0;

    const missed = store.getInboxAfter(conn.user, cursor);
    for (const item of missed) {
      connManager.safeSend(conn, {
        type: 'dlv',
        recipient: conn.user,
        seq: item.seq,
        id: item.id,
        from: item.from,
        to: item.to,
        isGroup: Boolean(item.isGroup),
        body: item.body,
        ts: item.ts,
      });
    }
  }

  return { handleRawFrame };
}

module.exports = createRouter;
