const express = require('express');
const { ACCESS_PASSWORD, BYTES_PER_MIB, JSON_BODY_LIMIT } = require('../config');
const { getSettings } = require('../settings');
const { getUser, isMultiUserMode } = require('../users');
const { requireAuth } = require('../middleware/auth');
const { getUserState, getMessagesPage, schedulePersist, filterMessages } = require('../storage');
const { uploadFields, saveUpload, discardUpload, resolveUploadAbsolute, deleteMessageFiles } = require('../upload');
const { readMessageFilters, toPublicMessage, validateTextContent, UploadSizeError, persistImageContent, persistFileContent } = require('../message');
const { createMessageId, normalizeImageIncomingContent, decodeDataUrl } = require('../utils');
const { deleteSharesByMessageId, deleteSharesByMessageIds } = require('../share');
const { issueDownloadTicket, requireDownloadTicket, sendDownload } = require('../download');

const { getMessageCounts, parseGroupId, validateGroup } = require('../groups');

const router = express.Router();
const parseStandardJson = express.json({ limit: JSON_BODY_LIMIT });

function sendUploadTooLarge(res, uploadMaxFileSizeMiB) {
  return res.status(413).json({ error: `单个文件不能超过 ${uploadMaxFileSizeMiB} MiB` });
}

function parseMessageBody(req, res, next) {
  const { uploadMaxFileSizeMiB } = getSettings();
  req.uploadMaxFileSizeMiB = uploadMaxFileSizeMiB;
  const multiUser = isMultiUserMode();
  const hasAuthHeaders = req.get('x-access-password') && (!multiUser || req.get('x-user-id'));

  if ((multiUser || ACCESS_PASSWORD) && !hasAuthHeaders) {
    // 保留旧客户端在请求体里传凭证的方式，大请求先用请求头认证。
    return parseStandardJson(req, res, (error) => {
      if (error?.type === 'entity.too.large') {
        return res.status(413).json({ error: '较大的 JSON 上传请通过请求头传递登录凭证' });
      }
      if (error) return next(error);
      return requireAuth(req, res, next);
    });
  }

  return requireAuth(req, res, () => {
    const maxFileSizeBytes = uploadMaxFileSizeMiB * BYTES_PER_MIB;
    const maxBase64Bytes = 4 * Math.ceil(maxFileSizeBytes / 3);
    const parseUploadJson = express.json({ limit: 2 * maxBase64Bytes + JSON_BODY_LIMIT });
    parseUploadJson(req, res, (error) => {
      if (error?.type === 'entity.too.large') return sendUploadTooLarge(res, uploadMaxFileSizeMiB);
      return next(error);
    });
  });
}

// 获取消息列表（支持关键词搜索与分类筛选）
router.get('/', requireAuth, validateGroup('query', true), readMessageFilters, (req, res) => {
  const userId = req.userId;
  const before = Number(req.query.before);
  const beforeId = typeof req.query.beforeId === 'string' ? req.query.beforeId : undefined;
  const limit = Number(req.query.limit);
  const excludeFavorites = req.query.excludeFavorites === 'true';
  const page = getMessagesPage({ before, beforeId, limit, userId, ...req.filters, excludeFavorites });

  const state = getUserState(userId);
  const scopedMessages = filterMessages(state.messages, { groupId: req.groupId });
  const counts = getMessageCounts(state);

  const { expireHours, uploadMaxFileSizeMiB } = getSettings();
  res.json({
    ...page,
    messages: page.messages.map((msg) => toPublicMessage(msg, userId)),
    counts,
    allMessagesTotal: counts.messages,
    allFavoritesTotal: counts.favorites,
    totalMessages: scopedMessages.length,
    totalFavorites: scopedMessages.filter((msg) => msg.favorite).length,
    expireHours,
    uploadMaxFileSizeMiB
  });
});

// 创建文本消息，也兼容以 Data URL 上传附件的客户端。
const createMessage = [parseMessageBody, validateGroup('body'), async (req, res) => {
  const userId = req.userId;
  const state = getUserState(userId);
  const { type, content, remark: incomingRemark } = req.body || {};

  if (!type || !content) {
    return res.status(400).json({ error: '缺少必要参数' });
  }

  const remark = typeof incomingRemark === 'string' ? incomingRemark.trim().slice(0, 500) : '';

  const message = {
    id: createMessageId(),
    type,
    content,
    remark,
    groupId: req.groupId,
    timestamp: Date.now()
  };

  const { uploadMaxFileSizeMiB } = req;
  const maxFileSizeBytes = uploadMaxFileSizeMiB * BYTES_PER_MIB;
  try {
    if (type === 'image') {
      await persistImageContent(message, content, userId, maxFileSizeBytes);
    } else if (type === 'file') {
      await persistFileContent(message, content, userId, maxFileSizeBytes);
    } else if (type === 'text') {
      const invalid = validateTextContent(content);
      if (invalid) return res.status(invalid.status).json({ error: invalid.error });
    } else {
      return res.status(400).json({ error: '不支持的消息类型' });
    }
  } catch (error) {
    if (error instanceof UploadSizeError) return sendUploadTooLarge(res, uploadMaxFileSizeMiB);
    console.error('处理消息失败:', error);
    return res.status(400).json({ error: '消息内容格式错误' });
  }

  state.messages.push(message);
  state.lastActivity = Date.now();
  schedulePersist(userId);

  const publicMessage = toPublicMessage(message, userId);

  // 广播消息（需要通过 app.js 传入 io）
  req.app.get('io').broadcastMessage(userId, publicMessage, req.get('x-client-id') || null);

  return res.json({ success: true, message: publicMessage });
}];

// multipart/form-data 上传
router.post('/upload', requireAuth, (req, res, next) => {
  const { uploadMaxFileSizeMiB } = getSettings();
  uploadFields(uploadMaxFileSizeMiB * BYTES_PER_MIB)(req, res, async (err) => {
    if (!err) return next();
    await discardUpload(req.files);
    if (err.code === 'LIMIT_FILE_SIZE') return sendUploadTooLarge(res, uploadMaxFileSizeMiB);
    console.error('上传中间件错误:', err);
    return res.status(400).json({ error: err.message || '文件上传失败' });
  });
}, async (req, res) => {
  const file = req.files?.file?.[0];
  const thumbnail = req.files?.thumbnail?.[0];
  const type = req.body?.type || 'file';
  if (!file || !['image', 'file'].includes(type)) {
    await discardUpload(req.files);
    return res.status(400).json({ error: !file ? '缺少文件' : '不支持的消息类型' });
  }

  const { userId } = req;
  const state = getUserState(userId);
  let groupId;
  try {
    groupId = parseGroupId(req.body.groupId, state.groups);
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
  state.messages.push(message);
  state.lastActivity = message.timestamp;
  schedulePersist(userId);

  const publicMessage = toPublicMessage(message, userId);
  req.app.get('io').broadcastMessage(userId, publicMessage, req.get('x-client-id') || null);
  return res.json({ success: true, message: publicMessage });
});

// 获取原图（二进制流式返回，消除 Base64 内存尖峰与 OOM 风险）
router.get('/:id/image-original', requireAuth, async (req, res) => {
  const userId = req.userId;
  const state = getUserState(userId);
  const { id } = req.params;
  const message = state.messages.find((item) => item.id === id);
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

function downloadMessageFile(req, res) {
  const userId = req.downloadTicket ? req.downloadTicket.userId : req.userId;
  const state = getUserState(userId);
  const { id } = req.params;
  const message = state.messages.find((item) => item.id === id);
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
  const state = getUserState(userId);
  if (action === 'move' && groupId !== null && !state.groups.some((group) => group.id === groupId)) {
    return res.status(400).json({ error: '请选择有效分组或未分组' });
  }

  const selected = new Set(ids);
  const messages = state.messages.filter((message) => selected.has(message.id));
  if (messages.length !== selected.size) {
    return res.status(409).json({ error: '所选消息已变化，请刷新后重试' });
  }

  let result;
  if (action === 'delete') {
    state.messages = state.messages.filter((message) => !selected.has(message.id));
    state.lastActivity = Date.now();
    result = { action, ids: [...selected] };
  } else {
    const changed = [];
    for (const message of messages) {
      if (action === 'move') {
        if (message.groupId === groupId) continue;
        message.groupId = groupId;
      } else {
        const favorite = action === 'favorite';
        if (Boolean(message.favorite) === favorite) continue;
        message.favorite = favorite;
      }
      changed.push(toPublicMessage(message, userId));
    }
    result = { action, messages: changed };
    if (!changed.length) return res.json(result);
  }

  schedulePersist(userId);
  req.app.get('io').broadcastBatch(userId, result, req.get('x-source-socket-id'));
  if (action === 'delete') {
    await deleteSharesByMessageIds(selected, userId);
    for (const message of messages) await deleteMessageFiles(message, userId);
  }
  res.json(result);
});

// 删除消息
router.delete('/:id', requireAuth, async (req, res) => {
  const userId = req.userId;
  const state = getUserState(userId);
  const { id } = req.params;

  const index = state.messages.findIndex((item) => item.id === id);
  if (index === -1) {
    return res.status(404).json({ error: '消息不存在' });
  }

  const [removed] = state.messages.splice(index, 1);
  state.lastActivity = Date.now();
  schedulePersist(userId);

  await deleteMessageFiles(removed, userId);

  // 删除该消息相关的所有分享
  await deleteSharesByMessageId(id, userId);

  req.app.get('io').broadcastDelete(userId, id);

  return res.json({ success: true });
});

// 清空消息
router.post('/clear', requireAuth, validateGroup('body', true), async (req, res) => {
  const userId = req.userId;
  const state = getUserState(userId);

  const scopedMessages = filterMessages(state.messages, { groupId: req.groupId });
  const favoriteCount = scopedMessages.filter((msg) => msg.favorite).length;
  const removedMessages = scopedMessages.filter((msg) => !msg.favorite);
  const removedIds = new Set(removedMessages.map((msg) => msg.id));

  state.messages = state.messages.filter((msg) => !removedIds.has(msg.id));
  state.lastActivity = Date.now();
  schedulePersist(userId);

  await Promise.allSettled(removedMessages.map((msg) => deleteMessageFiles(msg, userId)));

  // 删除被清空消息的所有相关分享
  await deleteSharesByMessageIds(removedIds, userId);

  req.app.get('io').broadcastClear(userId, { favoriteCount, groupId: req.groupId, ids: [...removedIds] });

  return res.json({ success: true, favoriteCount, ids: [...removedIds] });
});

router.patch('/:id/group', requireAuth, validateGroup('body'), (req, res) => {
  const state = getUserState(req.userId);
  const message = state.messages.find((item) => item.id === req.params.id);
  if (!message) return res.status(404).json({ error: '消息不存在' });

  message.groupId = req.groupId;
  schedulePersist(req.userId);
  const publicMessage = toPublicMessage(message, req.userId);
  req.app.get('io').broadcastMessageGroup(req.userId, publicMessage, req.get('x-source-socket-id'));
  res.json({ success: true, message: publicMessage });
});

// 修改消息备注
const handleUpdateRemark = async (req, res) => {
  const userId = req.userId;
  const state = getUserState(userId);
  const { id } = req.params;
  const message = state.messages.find((item) => item.id === id);
  if (!message) {
    return res.status(404).json({ error: '消息不存在' });
  }

  const remark = typeof req.body.remark === 'string' ? req.body.remark.trim().slice(0, 500) : '';
  message.remark = remark;
  state.lastActivity = Date.now();
  schedulePersist(userId);

  const publicMessage = toPublicMessage(message, userId);
  req.app.get('io').broadcastRemark(userId, { id, remark, message: publicMessage });

  return res.json({ success: true, message: publicMessage });
};

router.patch('/:id/remark', requireAuth, handleUpdateRemark);
router.post('/:id/remark', requireAuth, handleUpdateRemark);

module.exports = { router, createMessage };
