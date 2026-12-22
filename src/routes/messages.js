const express = require('express');
const { BYTES_PER_MIB } = require('../config');
const { getSettings } = require('../settings');
const { getUser, isMultiUserMode } = require('../users');
const { requireAuth, matchesUser } = require('../middleware/auth');
const { getUserStorage } = require('../storage');
const { uploadFields, saveUpload, discardUpload, resolveUploadAbsolute, deleteMessageFiles } = require('../upload');
const { readMessageFilters, toPublicMessage, validateTextContent } = require('../message');
const { createMessageId, normalizeImageIncomingContent, decodeDataUrl } = require('../utils');
const { issueDownloadTicket, requireDownloadTicket, sendDownload } = require('../download');

const { parseGroupId, validateGroup } = require('../groups');

const router = express.Router();

// 获取消息列表（支持关键词搜索与分类筛选）
router.get('/', requireAuth, validateGroup('query', true), readMessageFilters, async (req, res) => {
  const userId = req.userId;
  const excludeFavorites = req.query.excludeFavorites === 'true';
  const page = await getUserStorage(userId).page({ ...req.pagination, ...req.filters, excludeFavorites });

  const { counts } = page;
  const { expireHours, uploadMaxFileSizeMiB } = getSettings();
  res.json({
    ...page,
    messages: page.messages.map((msg) => toPublicMessage(msg, userId)),
    allMessagesTotal: counts.messages,
    allFavoritesTotal: counts.favorites,
    expireHours,
    uploadMaxFileSizeMiB
  });
});

// 创建文本消息
router.post('/', requireAuth, validateGroup('body'), async (req, res) => {
  const { type, content, remark: incomingRemark } = req.body || {};

  if (!type || !content) {
    return res.status(400).json({ error: '缺少必要参数' });
  }
  if (type !== 'text') {
    return res.status(400).json({ error: '仅支持文本消息，图片和文件请改用 multipart/form-data 上传至 /api/messages/upload' });
  }
  const invalid = validateTextContent(content);
  if (invalid) return res.status(invalid.status).json({ error: invalid.error });

  const { userId } = req;
  const remark = typeof incomingRemark === 'string' ? incomingRemark.trim().slice(0, 500) : '';

  const message = {
    id: createMessageId(),
    type,
    content,
    remark,
    groupId: req.groupId,
    timestamp: Date.now()
  };

  await getUserStorage(userId).insert(message);

  const publicMessage = toPublicMessage(message, userId);

  req.app.get('io').broadcastMessage(userId, publicMessage, req.get('x-client-id') || null);

  return res.json({ success: true, message: publicMessage });
});

// multipart/form-data 上传
router.post('/upload', requireAuth, (req, res, next) => {
  const { uploadMaxFileSizeMiB } = getSettings();
  uploadFields(uploadMaxFileSizeMiB * BYTES_PER_MIB)(req, res, async (err) => {
    if (!err) return next();
    await discardUpload(req.files);
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `单个文件不能超过 ${uploadMaxFileSizeMiB} MiB` });
    }
    console.error('上传中间件错误:', err);
    return res.status(400).json({ error: err.message || '文件上传失败' });
  });
}, async (req, res) => {
  const file = req.files?.file?.[0];
  if (req.body?.userId !== undefined && !matchesUser(req.body.userId, req.userId)) {
    await discardUpload(req.files);
    return res.status(403).json({ error: '请求身份不一致' });
  }
  const thumbnail = req.files?.thumbnail?.[0];
  const type = req.body?.type || 'file';
  if (!file || !['image', 'file'].includes(type)) {
    await discardUpload(req.files);
    return res.status(400).json({ error: !file ? '缺少文件' : '不支持的消息类型' });
  }

  const { userId } = req;
  let groupId;
  try {
    groupId = parseGroupId(req.body.groupId);
  } catch (error) {
    await discardUpload(req.files);
    return res.status(400).json({ error: error.message });
  }

  const id = createMessageId();
  let content;
  try {
    content = await saveUpload({ id, userId, type, file, thumbnail });
  } catch (error) {
    console.error('处理上传文件失败:', error);
    await discardUpload(req.files);
    return res.status(500).json({ error: '处理上传文件失败' });
  }

  const remark = typeof req.body.remark === 'string' ? req.body.remark.trim().slice(0, 500) : '';
  const message = { id, type, content, groupId, remark, timestamp: Date.now() };
  try {
    await getUserStorage(userId).insert(message);
  } catch (error) {
    await discardUpload(req.files);
    throw error;
  }

  const publicMessage = toPublicMessage(message, userId);
  req.app.get('io').broadcastMessage(userId, publicMessage, req.get('x-client-id') || null);
  return res.json({ success: true, message: publicMessage });
});

// 获取原图（二进制流式返回，消除 Base64 内存尖峰与 OOM 风险）
router.get('/:id/image-original', requireAuth, async (req, res) => {
  const userId = req.userId;
  const { id } = req.params;
  const message = await getUserStorage(userId).message(id);
  if (!message) {
    return res.status(404).json({ error: '消息不存在' });
  }
  if (message.type !== 'image') {
    return res.status(400).json({ error: '该消息不是图片' });
  }

  const content = message.content;

  if (content && typeof content === 'object' && typeof content.originalPath === 'string') {
    try {
      const absolute = resolveUploadAbsolute(content.originalPath, userId);
      return res.sendFile(absolute, {
        headers: {
          'Cache-Control': 'private, max-age=86400',
          'Content-Type': content.originalMimeType || 'image/png'
        }
      });
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return res.status(404).json({ error: '原图不存在' });
      }
      console.error('读取原图失败:', error);
      return res.status(500).json({ error: '读取原图失败' });
    }
  }

  const legacy = normalizeImageIncomingContent(content);
  if (legacy && legacy.original) {
    if (legacy.original.startsWith('data:')) {
      const decoded = decodeDataUrl(legacy.original);
      if (decoded && decoded.buffer) {
        return res.type(decoded.mimeType || 'image/png').send(decoded.buffer);
      }
    }
  }

  return res.status(404).json({ error: '原图不存在' });
});

// 浏览器下载凭证在用户禁用、改密或切换到另一种运行模式后失效。
function getFileDownloadAccessVersion(userId) {
  if (!isMultiUserMode()) return userId === null ? '' : null;

  const user = getUser(userId);
  return user?.enabled ? `${user.updatedAt}.${user.hash}` : null;
}

router.get('/:id/file-download', requireAuth, downloadMessageFile);
router.route('/:id/file-download/browser')
  .post(requireAuth, downloadMessageFile)
  .get(requireDownloadTicket(getFileDownloadAccessVersion), downloadMessageFile);

async function downloadMessageFile(req, res) {
  const userId = req.downloadTicket ? req.downloadTicket.userId : req.userId;
  const { id } = req.params;
  const message = await getUserStorage(userId).message(id);
  if (!message) {
    return res.status(404).json({ error: '消息不存在' });
  }
  const original = message.type === 'image' && message.collectionSource;
  if (message.type !== 'file' && !original) {
    return res.status(400).json({ error: '该消息不是文件' });
  }

  const content = message.content;
  const downloadPath = original ? content.originalPath : content?.filePath;
  if (typeof downloadPath !== 'string') {
    return res.status(404).json({ error: '文件不存在' });
  }

  try {
    const absolute = resolveUploadAbsolute(downloadPath, userId);
    if (req.method === 'POST') {
      return issueDownloadTicket(req, res, { userId, accessVersion: getFileDownloadAccessVersion(userId) });
    }
    return sendDownload(req, res, {
      filePath: absolute,
      filename: content.name,
      source: 'message',
      messageId: message.id
    });
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return res.status(404).json({ error: '文件不存在' });
    }
    console.error('下载文件失败:', error);
    return res.status(500).json({ error: '下载文件失败' });
  }
}

// 整批校验通过后才改动当前用户的消息，避免缺项时只处理部分选择。
router.post('/batch', requireAuth, async (req, res) => {
  const { action, ids, groupId } = req.body || {};
  if (!['move', 'favorite', 'unfavorite', 'delete'].includes(action)) {
    return res.status(400).json({ error: '不支持的批量操作' });
  }
  if (!Array.isArray(ids) || !ids.length || !ids.every((id) => typeof id === 'string' && id.trim())) {
    return res.status(400).json({ error: '请选择有效的消息' });
  }
  const userId = req.userId;
  const change = await getUserStorage(userId).batch(action, ids, groupId);
  if (change.error) return res.status(change.status).json({ error: change.error });
  const result = action === 'delete'
    ? { action, ids: change.ids }
    : { action, messages: change.messages.map((item) => toPublicMessage(item, userId)) };
  if (result.messages?.length === 0) return res.json(result);
  req.app.get('io').broadcastBatch(userId, result, req.get('x-source-socket-id'));
  if (change.removed) {
    for (const message of change.removed) await deleteMessageFiles(message, userId);
  }
  res.json(result);
});

// 删除消息
router.delete('/:id', requireAuth, async (req, res) => {
  const { userId } = req;
  const { id } = req.params;
  const removed = await getUserStorage(userId).remove(id);
  if (!removed) return res.status(404).json({ error: '消息不存在' });
  req.app.get('io').broadcastDelete(userId, id);
  await deleteMessageFiles(removed, userId);
  return res.json({ success: true });
});

// 清空消息
router.post('/clear', requireAuth, validateGroup('body', true), async (req, res) => {
  const { userId, groupId } = req;
  const { favoriteCount, removed } = await getUserStorage(userId).clear(groupId);
  const ids = removed.map((item) => item.id);
  req.app.get('io').broadcastClear(userId, { favoriteCount, groupId, ids });
  for (const message of removed) await deleteMessageFiles(message, userId);
  return res.json({ success: true, favoriteCount, ids });
});

router.patch('/:id/group', requireAuth, validateGroup('body'), async (req, res) => {
  const message = await getUserStorage(req.userId).update(req.params.id, 'groupId', req.groupId);
  if (!message) return res.status(404).json({ error: '消息不存在' });
  const publicMessage = toPublicMessage(message, req.userId);
  req.app.get('io').broadcastMessageGroup(req.userId, publicMessage, req.get('x-source-socket-id'));
  res.json({ success: true, message: publicMessage });
});

// 修改消息备注
const handleUpdateRemark = async (req, res) => {
  const userId = req.userId;
  const { id } = req.params;
  const remark = typeof req.body.remark === 'string' ? req.body.remark.trim().slice(0, 500) : '';
  const message = await getUserStorage(userId).update(id, 'remark', remark);
  if (!message) return res.status(404).json({ error: '消息不存在' });

  const publicMessage = toPublicMessage(message, userId);
  req.app.get('io').broadcastRemark(userId, { id, remark, message: publicMessage });

  return res.json({ success: true, message: publicMessage });
};

router.patch('/:id/remark', requireAuth, handleUpdateRemark);
router.post('/:id/remark', requireAuth, handleUpdateRemark);

module.exports = router;
