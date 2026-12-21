const { getSettings, getShareConfig, getCollectionConfig } = require('./settings');
const { readSession, revokeSessions } = require('./sessions');
const { resolveIdentity, matchesUser } = require('./middleware/auth');
const { getMessagesPage } = require('./storage');
const { toPublicMessage } = require('./message');

// 握手失败限流：同来源 1 分钟内最多 10 次失败，与 HTTP 独立计数
const HANDSHAKE_FAIL_LIMIT = 10;
const HANDSHAKE_FAIL_WINDOW_MS = 60 * 1000;
const MAX_HANDSHAKE_SOURCES = 4096;
const handshakeFailures = new Map();

function getHandshakeKey(socket) {
  const forwarded = socket.handshake.headers && socket.handshake.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return socket.handshake.address || 'unknown';
}

function isHandshakeBlocked(key) {
  const entry = handshakeFailures.get(key);
  if (!entry) return false;
  if (Date.now() - entry.windowStart >= HANDSHAKE_FAIL_WINDOW_MS) {
    handshakeFailures.delete(key);
    return false;
  }
  return entry.count >= HANDSHAKE_FAIL_LIMIT;
}

function recordHandshakeFailure(key) {
  const now = Date.now();
  const entry = handshakeFailures.get(key);
  if (!entry || now - entry.windowStart >= HANDSHAKE_FAIL_WINDOW_MS) {
    if (entry) handshakeFailures.delete(key);
    if (handshakeFailures.size >= MAX_HANDSHAKE_SOURCES) {
      handshakeFailures.delete(handshakeFailures.keys().next().value);
    }
    handshakeFailures.set(key, { windowStart: now, count: 1 });
    return;
  }
  entry.count += 1;
}

// Socket.io 广播辅助对象（userId 为空即单用户模式，广播给所有连接）
const socketHelper = {
  io: null,

  // 设置 io 实例
  setIo(ioInstance) {
    this.io = ioInstance;
  },

  // 广播新消息
  broadcastMessage(userId, message, sourceClientId) {
    // 来源标识只用于实时提示，不写入消息存储。
    const payload = { ...message, sourceClientId };
    if (userId) {
      this.io.to(userId).emit('message-new', payload);
    } else {
      this.io.emit('message-new', payload);
    }
  },

  // 广播删除消息
  broadcastDelete(userId, messageId) {
    if (userId) {
      this.io.to(userId).emit('message-delete', messageId);
    } else {
      this.io.emit('message-delete', messageId);
    }
  },

  // 广播清空消息
  broadcastClear(userId, data) {
    if (userId) {
      this.io.to(userId).emit('messages-clear', data);
    } else {
      this.io.emit('messages-clear', data);
    }
  },

  // 广播收藏状态变更
  broadcastFavorite(userId, data) {
    if (userId) {
      this.io.to(userId).emit('message-favorite', data);
    } else {
      this.io.emit('message-favorite', data);
    }
  },

  // 广播备注变更
  broadcastRemark(userId, data) {
    if (userId) {
      this.io.to(userId).emit('message-remark', data);
    } else {
      this.io.emit('message-remark', data);
    }
  },

  broadcastGroups(userId, data) {
    if (userId) {
      this.io.to(userId).emit('groups-updated', data);
    } else {
      this.io.emit('groups-updated', data);
    }
  },

  broadcastMessageGroup(userId, message, sourceSocketId) {
    const payload = { ...message, sourceSocketId };
    if (userId) {
      this.io.to(userId).emit('message-group', payload);
    } else {
      this.io.emit('message-group', payload);
    }
  },

  broadcastBatch(userId, result, sourceSocketId) {
    const target = userId ? this.io.to(userId) : this.io;
    target.emit('messages-batch', { ...result, sourceSocketId });
  },

  broadcastUploadLimit(maxSizeMiB) {
    this.io.emit('upload-limit', maxSizeMiB);
  },

  broadcastCollectionConfig(config) {
    this.io.emit('collection-config', config);
  },

  broadcastShareConfig(config) {
    this.io.emit('share-config', config);
  },

  // 尚未 join 的连接也必须断开。模式切换时清除所有身份。
  disconnectUser(userId) {
    revokeSessions(userId);
    if (!this.io) return;
    for (const socket of this.io.sockets.sockets.values()) {
      if (userId === undefined || socket.userId === userId) socket.disconnect(true);
    }
  }
};

function setupSocket(io) {
  socketHelper.setIo(io);
  const cleanup = setInterval(() => {
    for (const key of handshakeFailures.keys()) isHandshakeBlocked(key);
  }, HANDSHAKE_FAIL_WINDOW_MS).unref();
  io.httpServer.once('close', () => clearInterval(cleanup));

  io.use((socket, next) => {
    const sourceKey = getHandshakeKey(socket);
    if (isHandshakeBlocked(sourceKey)) {
      return next(new Error('Authentication error: too many attempts, please retry later'));
    }

    const { userId, password, webSession } = socket.handshake.auth || {};
    const session = readSession(socket.request);
    const credentials = password === undefined ? null : { userId, password };
    // 白名单内的其他来源也可能自动携带 Cookie，不能仅凭它订阅推送。
    const missingToken = session && !credentials && !webSession;
    const result = resolveIdentity(session, webSession, credentials);
    if (missingToken || !result.ok || (userId !== undefined && !matchesUser(userId, result.userId))) {
      recordHandshakeFailure(sourceKey);
      return next(new Error('Authentication error: invalid credentials'));
    }

    socket.userId = result.userId;
    if (session) {
      session.sockets.add(socket);
      socket.once('disconnect', () => session.sockets.delete(socket));
    }
    handshakeFailures.delete(sourceKey);
    next();
  });

  io.on('connection', (socket) => {
    console.log('用户连接:', socket.id, '绑定用户ID:', socket.userId);
    socket.emit('upload-limit', getSettings().uploadMaxFileSizeMiB);
    socket.emit('collection-config', getCollectionConfig());
    socket.emit('share-config', getShareConfig());

    if (socket.userId) {
      socket.on('join', (userId) => {
        // 安全防御：只能加入经由认证绑定到该 Socket 实例的自身房间
        if (userId && userId === socket.userId) {
          socket.join(userId);
          console.log(`用户 ${socket.id} 成功加入自身房间: ${userId}`);

          const initialPage = getMessagesPage({
            before: Number.NaN,
            limit: getSettings().socketSyncLimit,
            userId
          });

          socket.emit('sync', {
            ...initialPage,
            messages: initialPage.messages.map((msg) => toPublicMessage(msg, userId))
          });
        } else {
          console.warn(`用户 ${socket.id} 企图越权加入房间: ${userId}，已被拦截`);
          socket.emit('error', '越权访问被拒绝');
        }
      });
    } else {
      const initialPage = getMessagesPage({
        before: Number.NaN,
        limit: getSettings().socketSyncLimit
      });

      socket.emit('sync', {
        ...initialPage,
        messages: initialPage.messages.map((msg) => toPublicMessage(msg))
      });
    }

    socket.on('disconnect', () => {
      console.log('用户断开连接:', socket.id);
    });
  });
}

module.exports = {
  setupSocket,
  socketHelper
};
