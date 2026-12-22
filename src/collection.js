const { getSettings } = require('./settings');
const { request, queueWrite } = require('./database');
const { getUser, isMultiUserMode } = require('./users');
const { createMessageId } = require('./utils');
const { saveUpload } = require('./upload');

function ownerAvailable(userId) {
  return isMultiUserMode() ? Boolean(userId && getUser(userId)?.enabled) : userId === null;
}

function checkLink(id, alreadyStarted = false) {
  return request('checkLink', id, alreadyStarted);
}

function commitUpload({ id, userId, file, thumbnail, type, content: text, uploaderName }, isCancelled) {
  return queueWrite(async () => {
    const link = await checkLink(id, true);
    if (link.error) return link;
    if (link.record.userId !== userId) return { status: 410, error: '链接归属已变化' };
    const size = type === 'text' ? Buffer.byteLength(text, 'utf8') : file.size;
    if (size > link.remainingBytes) return { status: 409, error: '剩余容量不足，请减少发送内容' };
    if (isCancelled()) return { status: 400, error: '上传已取消' };

    const messageId = createMessageId();
    const content = type === 'text'
      ? text
      : await saveUpload({ id: messageId, userId, type, file, thumbnail, collected: true });
    // 路由的 finally 负责回收未提交的文件，包括已移动的附件。
    return request('deliver', id, userId, { id: messageId, type, content }, size, uploaderName);
  });
}

function reconcileCollections() {
  return queueWrite(() => request('cleanupLinks', getSettings().collectionEnabled));
}

module.exports = { ownerAvailable, checkLink, commitUpload, reconcileCollections };
