/**
 * WebSocket 实时通信模块 (基于 Socket.IO 封装)
 */

import { state } from './state.js';

let socketInstance = null;

export function getSocket() {
  if (!socketInstance && typeof io !== 'undefined') {
    socketInstance = io({
      autoConnect: false,
      auth: (cb) => cb({ webSession: state.webSession })
    });
  }
  return socketInstance;
}

export function initSocketConnection(callbacks = {}) {
  const socket = getSocket();
  if (!socket) return null;

  const {
    onStatusChange,
    onSync,
    onProfileUpdated,
    onNewMessage,
    onDeleteMessage,
    onClearMessages,
    onBatchMessages,
    onFavoriteMessage,
    onRemarkMessage,
    onGroupsUpdated,
    onMessageGroup,
    onUploadLimit,
    onShareConfig,
    onCollectionConfig,
    onAuthError
  } = callbacks;

  socket.on('connect', () => {
    if (!state.isAuthenticated) return;

    if (state.currentMode === 'multi' && state.userId) {
      socket.emit('join', state.userId);
    }
  });

  socket.on('disconnect', (reason) => {
    if (reason === 'io server disconnect') onAuthError();
    if (onStatusChange) onStatusChange('disconnected', '已断开');
  });

  socket.on('connect_error', (err) => {
    console.error('Socket 连接失败:', err.message);
    if (err.message.includes('too many attempts')) {
      setTimeout(() => {
        if (state.isAuthenticated && !socket.connected) socket.connect();
      }, 60000);
    } else if (err.message.includes('Authentication error')) {
      if (onAuthError) onAuthError();
    }
  });

  socket.on('sync', (data) => {
    if (!state.isAuthenticated) return;
    if (onStatusChange) onStatusChange('connected', '已连接');
    state.emit('socket:reconnect');
    if (onSync) onSync(data);
  });

  socket.on('profile-updated', ({ userId, displayName }) => {
    if (state.isAuthenticated && state.userId === userId) onProfileUpdated(displayName);
  });

  socket.on('message-new', (msg) => {
    if (!state.isAuthenticated) return;
    if (onNewMessage) onNewMessage(msg);
  });

  socket.on('message-delete', (id) => {
    if (!state.isAuthenticated) return;
    if (onDeleteMessage) onDeleteMessage(id);
  });

  socket.on('messages-clear', (data) => {
    if (!state.isAuthenticated) return;
    if (onClearMessages) onClearMessages(data);
  });

  socket.on('messages-batch', ({ sourceSocketId, ...result }) => {
    if (sourceSocketId && sourceSocketId === socket.id) return;
    if (state.isAuthenticated) onBatchMessages(result);
  });

  socket.on('message-favorite', (data) => {
    if (!state.isAuthenticated) return;
    if (onFavoriteMessage) onFavoriteMessage(data);
  });

  socket.on('message-remark', (data) => {
    if (!state.isAuthenticated) return;
    if (onRemarkMessage) onRemarkMessage(data);
  });

  socket.on('groups-updated', (data) => {
    if (state.isAuthenticated && onGroupsUpdated) onGroupsUpdated(data);
  });

  socket.on('message-group', ({ sourceSocketId, ...message }) => {
    if (sourceSocketId && sourceSocketId === socket.id) return;
    if (state.isAuthenticated && onMessageGroup) onMessageGroup(message);
  });

  socket.on('upload-limit', (maxSizeMiB) => {
    if (state.isAuthenticated && onUploadLimit) onUploadLimit(maxSizeMiB);
  });

  socket.on('collection-config', (config) => {
    if (state.isAuthenticated) onCollectionConfig(config);
  });

  socket.on('share-config', (config) => {
    if (state.isAuthenticated && onShareConfig) onShareConfig(config);
  });

  return socket;
}

export function connectSocket() {
  const socket = getSocket();
  if (socket) socket.connect();
}

export function disconnectSocket() {
  const socket = getSocket();
  if (socket) {
    socket.disconnect();
  }
}
