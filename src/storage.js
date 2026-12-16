const fs = require('fs/promises');
const path = require('path');
const { STORAGE_ROOT, UPLOAD_ROOT, USERS_DATA_ROOT } = require('./config');
const { ensureDir, clampPageSize } = require('./utils');
const { isMultiUserMode } = require('./users');

const userStates = new Map();
const singleUserState = emptyState();

function emptyState() {
  return { messages: [], groups: [], collectionUsage: {}, lastActivity: Date.now() };
}

const dirtyUserIds = new Set();
let persistRunning = false;
let persistQueue = Promise.resolve();

// 获取用户数据路径
function getUserDataDir(userId) {
  return path.join(STORAGE_ROOT, 'users', userId);
}

function getUserDataFile(userId) {
  return path.join(getUserDataDir(userId), 'messages.json');
}

function getUserUploadRoot(userId) {
  return path.join(getUserDataDir(userId), 'uploads');
}

// 单用户模式的数据文件路径
const SINGLE_USER_DATA_FILE = path.join(STORAGE_ROOT, 'messages.json');

// 根据模式获取数据文件路径
function getDataFile(userId) {
  if (isMultiUserMode() && userId) {
    return getUserDataFile(userId);
  }
  return SINGLE_USER_DATA_FILE;
}

// 根据模式获取上传目录
function getUploadRoot(userId) {
  if (isMultiUserMode() && userId) {
    return getUserUploadRoot(userId);
  }
  return UPLOAD_ROOT;
}

// 只读获取用户内存状态（不触发空状态初始化，避免已删用户幽灵复活）
function peekUserState(userId) {
  if (!isMultiUserMode()) {
    return userId === null ? singleUserState : null;
  }
  return userId ? userStates.get(userId) || null : null;
}

// 获取用户状态
function getUserState(userId) {
  if (!isMultiUserMode()) {
    return singleUserState;
  }

  if (!userStates.has(userId)) {
    userStates.set(userId, emptyState());
  }
  return userStates.get(userId);
}

// 丢弃用户内存态（删除用户后调用，避免残留消息继续占用内存）
function dropUserState(userId) {
  if (!userId) return false;
  return userStates.delete(userId);
}

// 规范化持久化状态
function normalizePersistedState(state) {
  if (!state || typeof state !== 'object') {
    return emptyState();
  }

  const { collectionUsage = {} } = state;
  if (!collectionUsage || typeof collectionUsage !== 'object' || Array.isArray(collectionUsage) ||
      Object.values(collectionUsage).some((usage) =>
        !Number.isSafeInteger(usage?.fileCount) || usage.fileCount < 0 ||
        !Number.isSafeInteger(usage.totalBytes) || usage.totalBytes < 0 ||
        !Number.isSafeInteger(usage.lastUploadAt) || usage.lastUploadAt < 0)) {
    throw new Error('收文件累计用量数据异常');
  }

  const groups = Array.isArray(state.groups)
    ? state.groups
      .filter((group) => group && typeof group.id === 'string' && typeof group.name === 'string')
      .map((group) => ({ ...group, neverExpire: group.neverExpire === true }))
    : [];
  const groupIds = new Set(groups.map((group) => group.id));
  const persistedMessages = Array.isArray(state.messages) ? state.messages : [];
  const normalizedMessages = persistedMessages
    .map((message) => {
      if (!message || typeof message !== 'object') return null;
      if (typeof message.id !== 'string') return null;
      if (typeof message.type !== 'string') return null;
      if (!Number.isFinite(message.timestamp)) return null;
      if (!['text', 'image', 'file'].includes(message.type)) return null;
      message.groupId = groupIds.has(message.groupId) ? message.groupId : null;
      message.favorite = Boolean(message.favorite);
      message.remark = typeof message.remark === 'string' ? message.remark : '';
      return message;
    })
    .filter(Boolean);

  const persistedLastActivity = Number.isFinite(state.lastActivity)
    ? state.lastActivity
    : Date.now();

  return {
    messages: normalizedMessages,
    collectionUsage,
    groups,
    lastActivity: persistedLastActivity
  };
}

// 加载持久化状态
async function loadPersistedState(userId = null) {
  const dataFile = getDataFile(userId);

  try {
    const raw = await fs.readFile(dataFile, 'utf8');
    const parsed = JSON.parse(raw);
    const normalized = normalizePersistedState(parsed);

    Object.assign(getUserState(userId), normalized);

    console.log(`已加载持久化数据: ${normalized.messages.length} 条, 用户: ${userId || '单用户'}, 文件: ${dataFile}`);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      console.log(`未找到持久化文件，使用空数据启动: ${dataFile}`);
      return;
    }
    throw new Error(`读取持久化数据失败: ${dataFile}`, { cause: error });
  }
}

// 持久化状态
async function persistState(dataFile, state) {
  const payload = JSON.stringify(
    {
      messages: state.messages,
      groups: state.groups,
      collectionUsage: state.collectionUsage,
      lastActivity: state.lastActivity
    },
    null,
    2
  );

  const dataDir = path.dirname(dataFile);
  const tmpFile = `${dataFile}.tmp`;

  await ensureDir(dataDir);
  try {
    await fs.writeFile(tmpFile, payload, 'utf8');
    await fs.rename(tmpFile, dataFile);
  } catch (error) {
    await fs.rm(tmpFile, { force: true });
    throw error;
  }
}

function persistUserState(userId, nextState) {
  const state = nextState || getUserState(userId);
  return persistState(getDataFile(userId), state);
}

function queuePersist(userId, write = (persist) => persist()) {
  return queueWrite(() => {
    const dataFile = getDataFile(userId);
    const state = getUserState(userId);
    return write((nextState = state) => persistState(dataFile, nextState), state);
  });
}

// 链接和归属变更与消息提交共用同一个写入顺序。
function queueWrite(run) {
  persistQueue = persistQueue.then(run, run);
  return persistQueue;
}

// 删除账号或切换模式时，旧归属的数据可能未加载，也可能已经迁移。
async function clearCollectionUsage(userId) {
  const targets = new Set(userId === undefined ? [null, ...userStates.keys()] : [userId]);
  if (userId === undefined) {
    const entries = await fs.readdir(USERS_DATA_ROOT, { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      if (entry.isDirectory()) targets.add(entry.name);
    }
  }

  for (const id of targets) {
    const state = id === null ? singleUserState : userStates.get(id);
    if (state) state.collectionUsage = {};
    const file = id === null ? SINGLE_USER_DATA_FILE : getUserDataFile(id);
    let data;
    try {
      data = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (data.collectionUsage && Object.keys(data.collectionUsage).length) {
      await persistState(file, { ...data, collectionUsage: {} });
    }
  }
}

// 迁移单用户数据到指定用户
async function migrateLegacyData(targetUserId) {
  const legacyFile = SINGLE_USER_DATA_FILE;
  const legacyUploadsDir = UPLOAD_ROOT;
  const targetDir = getUserDataDir(targetUserId);
  const targetFile = getUserDataFile(targetUserId);
  const targetUploadsDir = getUserUploadRoot(targetUserId);

  try {
    await fs.access(legacyFile);
  } catch {
    console.log('无单用户数据需要迁移');
    return false;
  }

  // 检查目标文件是否已存在，避免覆盖已有数据
  try {
    const targetStat = await fs.stat(targetFile);
    if (targetStat.size > 0) {
      console.log(`目标用户数据已存在，跳过迁移: ${targetFile}`);
      await fs.unlink(legacyFile);
      console.log(`已删除遗留的单用户数据文件: ${legacyFile}`);
      return false;
    }
  } catch {
    // 目标文件不存在，可以继续迁移
  }

  await ensureDir(targetDir);

  await fs.rename(legacyFile, targetFile);
  Object.assign(singleUserState, emptyState());
  console.log(`已迁移数据文件: ${legacyFile} -> ${targetFile}`);

  try {
    await fs.access(legacyUploadsDir);
    await fs.rename(legacyUploadsDir, targetUploadsDir);
    console.log(`已迁移上传目录: ${legacyUploadsDir} -> ${targetUploadsDir}`);
  } catch {
    console.log('上传目录不存在，跳过迁移');
  }

  console.log(`迁移完成，数据已迁移到用户: ${targetUserId}`);
  return true;
}

// 调度持久化（定向增量落盘，避免多用户写入放大）
function schedulePersist(userId = null) {
  dirtyUserIds.add(userId);
  if (persistRunning) return;

  setImmediate(async () => {
    if (dirtyUserIds.size === 0 || persistRunning) return;
    persistRunning = true;

    // 取出当前批次的脏用户集合
    const targetUsers = Array.from(dirtyUserIds);
    dirtyUserIds.clear();

    try {
      if (isMultiUserMode()) {
        for (const uid of targetUsers) {
          if (uid) {
            await queuePersist(uid);
          }
        }
      } else {
        await queuePersist(null);
      }
    } catch (error) {
      console.error('持久化消息失败:', error);
    } finally {
      persistRunning = false;
      if (dirtyUserIds.size > 0) {
        schedulePersist();
      }
    }
  });
}

// 判断消息是否为视频消息（前端 public/app.js 的 matchesCurrentSearch 存在等价实现，修改时需同步）
function isVideoMessage(item) {
  if (!item || item.type !== 'file' || !item.content) return false;
  const content = item.content;
  if (typeof content.mimeType === 'string' && content.mimeType.toLowerCase().startsWith('video/')) {
    return true;
  }
  const name = typeof content.name === 'string' ? content.name : '';
  return /\.(mp4|mov|webm|mkv|avi|m4v|flv|wmv)$/i.test(name);
}

// 检查单条消息是否符合分类要求
// 注意：前端 public/app.js 的 matchesCurrentSearch 存在等价实现，修改本组函数时需同步
function matchesCategory(item, category) {
  if (!category || category === 'all') return true;
  if (category === 'text') {
    return item.type === 'text';
  }
  if (category === 'image') {
    return item.type === 'image';
  }
  if (category === 'video') {
    return isVideoMessage(item);
  }
  if (category === 'file') {
    return item.type === 'file' && !isVideoMessage(item);
  }
  return true;
}

// 检查单条消息是否符合关键词搜索
function matchesKeyword(item, keyword) {
  if (!keyword) return true;
  const lowerKeyword = keyword.toLowerCase();

  const source = item.collectionSource;
  if (source && [source.name, source.uploaderName].some((text) => typeof text === 'string' && text.toLowerCase().includes(lowerKeyword))) {
    return true;
  }

  // 1. 匹配备注 remark
  if (item.remark && typeof item.remark === 'string' && item.remark.toLowerCase().includes(lowerKeyword)) {
    return true;
  }

  // 2. 匹配文本内容
  if (item.type === 'text') {
    return typeof item.content === 'string' && item.content.toLowerCase().includes(lowerKeyword);
  }

  // 3. 匹配文件/视频的文件名
  if ((item.type === 'file' || item.type === 'image') && item.content && typeof item.content.name === 'string') {
    return item.content.name.toLowerCase().includes(lowerKeyword);
  }

  return false;
}

// 统一过滤函数
function filterMessages(messages, { keyword, category, groupId, excludeFavorites, source = 'all', collectionId } = {}) {
  if (!collectionId && source === 'all' && groupId === undefined && !excludeFavorites &&
      !keyword && (!category || category === 'all')) {
    return messages;
  }

  return messages.filter((item) => {
    return (groupId === undefined || item.groupId === groupId)
      && (!excludeFavorites || !item.favorite)
      && (source !== 'self' || !item.collectionSource)
      && (source !== 'collection' || Boolean(item.collectionSource))
      && (!collectionId || item.collectionSource?.id === collectionId)
      && matchesCategory(item, category) && matchesKeyword(item, keyword);
  });
}

function messagesBefore(messages, before, beforeId) {
  if (beforeId) {
    const index = messages.findIndex((message) => message.id === beforeId);
    if (index !== -1) return messages.slice(0, index);
  }
  if (!Number.isFinite(before)) return messages;
  // 旧客户端只发时间戳时仍使用包含边界的分页。
  return messages.filter(({ timestamp }) => timestamp < before || (!beforeId && timestamp === before));
}

// 获取消息分页
function getMessagesPage({ before, beforeId, limit, userId = null, ...filters }) {
  const state = getUserState(userId);
  const pageLimit = clampPageSize(limit);
  const filteredMessages = filterMessages(state.messages, filters);
  const source = messagesBefore(filteredMessages, before, beforeId);
  const start = Math.max(source.length - pageLimit, 0);
  const page = source.slice(start);

  return {
    messages: page,
    hasMore: start > 0,
    total: filteredMessages.length
  };
}

// 停机前全量落盘：等待调度中的脏数据写完，避免 SIGTERM 丢失最后一批消息
async function flushAllPersist() {
  if (dirtyUserIds.size > 0) {
    schedulePersist();
  }
  const targets = isMultiUserMode() ? Array.from(userStates.keys()) : [null];
  for (const uid of targets) {
    try {
      await queuePersist(uid);
    } catch (error) {
      console.error(`停机前持久化失败 (用户: ${uid || '单用户'}):`, error);
    }
  }
}

module.exports = {
  // 状态变量
  userStates,

  // 目录路径函数
  getUserDataDir,
  getUserUploadRoot,
  getUploadRoot,
  SINGLE_USER_DATA_FILE,

  // 状态管理函数
  peekUserState,
  getUserState,
  dropUserState,

  // 持久化函数
  loadPersistedState,
  migrateLegacyData,
  schedulePersist,
  persistUserState,
  queuePersist,
  queueWrite,
  clearCollectionUsage,
  flushAllPersist,

  // 分页函数
  getMessagesPage,

  // 搜索与过滤工具函数
  filterMessages
};
