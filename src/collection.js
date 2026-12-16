const fs = require('fs/promises');
const path = require('path');
const { STORAGE_ROOT, BYTES_PER_MIB } = require('./config');
const { getSettings } = require('./settings');
const { peekUserState, getUserState, persistUserState, queueWrite, clearCollectionUsage } = require('./storage');
const { getUser, isMultiUserMode } = require('./users');
const { ensureDir, createMessageId } = require('./utils');
const { saveUpload } = require('./upload');

const COLLECTION_DIR = path.join(STORAGE_ROOT, 'collections');
const records = new Map();
const HISTORY_MS = 7 * 24 * 3600000;

async function loadCollections() {
  await ensureDir(COLLECTION_DIR);
  for (const filename of await fs.readdir(COLLECTION_DIR)) {
    if (!filename.endsWith('.json')) continue;
    const record = JSON.parse(await fs.readFile(path.join(COLLECTION_DIR, filename), 'utf8'));
    if (`${record.id}.json` !== filename || !Number.isFinite(record.expiresAt) ||
        !Number.isSafeInteger(record.maxFiles) || record.maxFiles < 1 ||
        !Number.isSafeInteger(record.maxSizeMiB) || record.maxSizeMiB < 1) {
      throw new Error(`收文件链接数据异常: ${filename}`);
    }
    records.set(record.id, record);
  }
}

async function saveCollection(record) {
  const file = path.join(COLLECTION_DIR, `${record.id}.json`);
  await fs.writeFile(`${file}.tmp`, JSON.stringify(record, null, 2), { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
  records.set(record.id, record);
}

function getCollection(id) {
  return records.get(id);
}

function ownerAvailable(userId) {
  return isMultiUserMode() ? Boolean(userId && getUser(userId)?.enabled) : userId === null;
}

function targetAvailable(record) {
  if (!ownerAvailable(record.userId)) return false;
  if (!record.groupId) return true;
  const state = peekUserState(record.userId);
  return Boolean(state && state.groups.some((group) => group.id === record.groupId));
}

function getStatus(record, now = Date.now()) {
  const usage = peekUserState(record.userId)?.collectionUsage[record.id];
  const fileCount = usage?.fileCount ?? 0;
  const totalBytes = usage?.totalBytes ?? 0;
  const remainingFiles = record.maxFiles - fileCount;
  const remainingBytes = record.maxSizeMiB * BYTES_PER_MIB - totalBytes;
  let status = 'active';
  let endedAt = null;
  if (record.closedAt) {
    status = 'closed';
    endedAt = record.closedAt;
  } else if ((remainingFiles <= 0 || remainingBytes <= 0) && usage.lastUploadAt < record.expiresAt) {
    // 跨过到期时间才提交的最后一个文件不能延长历史保留期。
    status = 'full';
    endedAt = usage.lastUploadAt;
  } else if (now >= record.expiresAt) {
    status = 'expired';
    endedAt = record.expiresAt;
  }
  return { status, endedAt, fileCount, totalBytes, remainingFiles, remainingBytes };
}

function checkLink(id, alreadyStarted = false) {
  const record = getCollection(id);
  if (!record) return { status: 404, error: '链接不存在或已删除' };
  if (!getSettings().collectionEnabled || record.closedAt || !targetAvailable(record)) {
    return { status: 410, error: '链接已关闭' };
  }
  const { status, remainingFiles, remainingBytes } = getStatus(record);
  if (status === 'expired' && !alreadyStarted) return { status: 410, error: '链接已过期' };
  if (remainingFiles <= 0 || remainingBytes <= 0) return { status: 410, error: '收取额度已满' };
  return { record, remainingFiles, remainingBytes };
}

function commitUpload({ id, userId, file, thumbnail, type, content: text, uploaderName }, isCancelled) {
  return queueWrite(async () => {
    const link = checkLink(id, true);
    if (link.error) return link;
    const size = type === 'text' ? Buffer.byteLength(text, 'utf8') : file.size;
    if (size > link.remainingBytes) return { status: 409, error: '剩余容量不足，请减少发送内容' };
    if (isCancelled()) return { status: 400, error: '上传已取消' };

    const state = getUserState(userId);
    const messageId = createMessageId();
    const content = type === 'text'
      ? text
      : await saveUpload({ id: messageId, userId, type, file, thumbnail, collected: true });
    const timestamp = Date.now();
    const message = {
      id: messageId, type, content, timestamp, groupId: link.record.groupId, remark: '',
      collectionSource: { id, name: link.record.name, uploaderName }
    };
    const previous = state.collectionUsage[id];
    const usage = {
      fileCount: (previous?.fileCount ?? 0) + 1,
      totalBytes: (previous?.totalBytes ?? 0) + size,
      lastUploadAt: timestamp
    };
    await persistUserState(userId, {
      ...state, messages: [...state.messages, message], lastActivity: timestamp,
      collectionUsage: { ...state.collectionUsage, [id]: usage }
    });

    // 落盘期间普通消息可继续变更，只发布本次提交的增量。
    state.messages.push(message);
    state.collectionUsage[id] = usage;
    state.lastActivity = Math.max(timestamp, state.lastActivity);
    return { message, remainingFiles: link.remainingFiles - 1, remainingBytes: link.remainingBytes - size };
  });
}

function ownerView(record) {
  const { id, name, description, groupId, createdAt, expiresAt, expiresHours, maxFiles, maxSizeMiB, closeReason } = record;
  return {
    id, name, description, groupId, createdAt, expiresAt, expiresHours, maxFiles, maxSizeMiB,
    closeReason, hasPassword: Boolean(record.password), url: `/collect/${id}`, ...getStatus(record)
  };
}

function listCollections(userId) {
  const cutoff = Date.now() - HISTORY_MS;
  return [...records.values()]
    .filter((record) => record.userId === userId)
    .map(ownerView)
    .filter(({ endedAt }) => !endedAt || endedAt > cutoff)
    .sort((a, b) => b.createdAt - a.createdAt);
}

async function closeCollections(reason, matches = () => true) {
  const closedAt = Date.now();
  for (const record of records.values()) {
    if (matches(record) && getStatus(record, closedAt).status === 'active') {
      await saveCollection({ ...record, closedAt, closeReason: reason });
    }
  }
}

async function removeRecord(record) {
  await fs.rm(path.join(COLLECTION_DIR, `${record.id}.json`), { force: true });
  records.delete(record.id);
}

async function deleteCollections(userId) {
  for (const record of [...records.values()]) {
    if (userId === undefined || record.userId === userId) await removeRecord(record);
  }
  await clearCollectionUsage(userId);
}

async function deleteHistory(record, persist, state) {
  await removeRecord(record);
  if (state?.collectionUsage[record.id]) {
    delete state.collectionUsage[record.id];
    await persist(state);
  }
}

async function cleanupCollections() {
  const cutoff = Date.now() - HISTORY_MS;
  for (const record of [...records.values()]) {
    const { endedAt } = getStatus(record);
    if (!endedAt || endedAt > cutoff) continue;
    await queueWrite(async () => {
      const current = records.get(record.id);
      if (!current) return;
      const state = peekUserState(current.userId);
      await deleteHistory(current, (nextState) => persistUserState(current.userId, nextState), state);
    });
  }
}

async function reconcileCollections() {
  if (!getSettings().collectionEnabled) await closeCollections('site');
  await closeCollections('account', (record) => !ownerAvailable(record.userId));
  await closeCollections('group', (record) => !targetAvailable(record));
  await cleanupCollections();
}

module.exports = {
  loadCollections, saveCollection, getCollection, ownerAvailable, targetAvailable, getStatus,
  checkLink, commitUpload, ownerView, listCollections, closeCollections, deleteCollections, deleteHistory, cleanupCollections,
  reconcileCollections
};
