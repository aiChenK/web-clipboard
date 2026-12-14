const express = require('express');
const fs = require('fs/promises');
const path = require('path');
const { ACCESS_PASSWORD, BYTES_PER_MIB, JSON_BODY_LIMIT } = require('../config');
const { getSettings } = require('../settings');
const { getUser, isMultiUserMode } = require('../users');
const { requireAuth } = require('../middleware/auth');
const { getUserState, getMessagesPage, schedulePersist, filterMessages } = require('../storage');
const { getUploadRoot, getUserUploadRoot } = require('../storage');
const { uploadFields, resolveUploadAbsolute, deleteMessageFiles, removeFileIfExists } = require('../upload');
const { toPublicMessage, UploadSizeError, persistImageContent, persistFileContent } = require('../message');
const { createMessageId, toDateFolder, sanitizeFilename, decodeFilename, extensionFromMime, ensureDir, toPosixPath, normalizeImageIncomingContent, decodeDataUrl } = require('../utils');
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
router.get('/', requireAuth, validateGroup('query', true), (req, res) => {
  const userId = req.userId;
  const before = Number(req.query.before);
  const beforeId = typeof req.query.beforeId === 'string' ? req.query.beforeId : undefined;
  const limit = Number(req.query.limit);
  const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim() : '';
  const category = typeof req.query.category === 'string' ? req.query.category.trim() : 'all';
  const excludeFavorites = req.query.excludeFavorites === 'true';
  const page = getMessagesPage({ before, beforeId, limit, userId, keyword, category, groupId: req.groupId, excludeFavorites });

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
      if (typeof content !== 'string' || !content.trim()) {
        return res.status(400).json({ error: '文本内容不能为空' });
      }
      const { textMessageMaxLength } = getSettings();
      if (content.length > textMessageMaxLength) {
        return res.status(413).json({ error: `文本内容过长，上限 ${textMessageMaxLength} 字符` });
      }
      message.content = content;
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
  uploadFields(uploadMaxFileSizeMiB * BYTES_PER_MIB)(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return sendUploadTooLarge(res, uploadMaxFileSizeMiB);
    if (err) {
      console.error('上传中间件错误:', err);
      return res.status(400).json({ error: err.message || '文件上传失败' });
    }
    next();
  });
}, async (req, res) => {
  const mainFile = req.files && req.files.file ? req.files.file[0] : req.file;
  const thumbFile = req.files && req.files.thumbnail ? req.files.thumbnail[0] : null;

  if (!mainFile) {
    if (thumbFile) await fs.unlink(thumbFile.path).catch(() => {});
    return res.status(400).json({ error: '缺少文件' });
  }

  const userId = req.userId;
  const state = getUserState(userId);
  const uploadRoot = getUploadRoot(userId);

  const type = req.body.type || 'file';
  if (type !== 'image' && type !== 'file') {
    await fs.unlink(mainFile.path).catch(() => {});
    if (thumbFile) await fs.unlink(thumbFile.path).catch(() => {});
    return res.status(400).json({ error: '不支持的消息类型' });
  }

  let groupId;
  try {
    groupId = parseGroupId(req.body.groupId, state.groups);
  } catch (error) {
    await fs.unlink(mainFile.path).catch(() => {});
    if (thumbFile) await fs.unlink(thumbFile.path).catch(() => {});
    return res.status(400).json({ error: error.message });
  }

  const mainOldPath = mainFile.path;
  const thumbOldPath = thumbFile ? thumbFile.path : null;

  try {
    const id = createMessageId();
    const category = type === 'image' ? 'images' : 'files';
    const dateDir = toDateFolder();
    const decodedName = decodeFilename(mainFile.originalname || 'file');
    const safeName = sanitizeFilename(decodedName);
    const parsed = path.parse(safeName);
    const ext = parsed.ext || extensionFromMime(mainFile.mimetype) || '';
    const suffix = type === 'image' ? '-orig' : '';
    const filename = category === 'files'
      ? `${id}-${parsed.name}${ext}`
      : `${id}${suffix}${ext}`;

    const mainRelativePath = path.join(category, dateDir, filename);
    const mainAbsolutePath = path.join(uploadRoot, mainRelativePath);

    await ensureDir(path.dirname(mainAbsolutePath));

    try {
      await fs.rename(mainOldPath, mainAbsolutePath);
    } catch (error) {
      await fs.copyFile(mainOldPath, mainAbsolutePath);
      await fs.unlink(mainOldPath).catch(() => {});
    }

    let thumbRelativePath = mainRelativePath;
    let thumbMimeType = mainFile.mimetype;

    if (type === 'image' && thumbFile) {
      const thumbExt = path.extname(thumbFile.originalname) || extensionFromMime(thumbFile.mimetype) || '.webp';
      const thumbFilename = `${id}-thumb${thumbExt}`;
      const thumbNewRelPath = path.join(category, dateDir, thumbFilename);
      const thumbNewAbsPath = path.join(uploadRoot, thumbNewRelPath);

      try {
        await fs.rename(thumbOldPath, thumbNewAbsPath);
        thumbRelativePath = thumbNewRelPath;
        thumbMimeType = thumbFile.mimetype;
      } catch (error) {
        try {
          await fs.copyFile(thumbOldPath, thumbNewAbsPath);
          await fs.unlink(thumbOldPath).catch(() => {});
          thumbRelativePath = thumbNewRelPath;
          thumbMimeType = thumbFile.mimetype;
        } catch (copyErr) {
          console.error('保存缩略图失败，回退使用原图:', copyErr);
        }
      }
    } else if (thumbFile) {
      await fs.unlink(thumbFile.path).catch(() => {});
    }

    const remark = typeof req.body.remark === 'string' ? req.body.remark.trim().slice(0, 500) : '';

    const message = {
      id,
      type,
      content: {},
      groupId,
      remark,
      timestamp: Date.now()
    };

    if (type === 'image') {
      message.content = {
        originalPath: mainRelativePath,
        thumbnailPath: thumbRelativePath,
        hasOriginal: Boolean(thumbRelativePath && thumbRelativePath !== mainRelativePath),
        originalMimeType: mainFile.mimetype,
        thumbnailMimeType: thumbMimeType
      };
    } else {
      message.content = {
        name: safeName,
        size: mainFile.size,
        mimeType: mainFile.mimetype,
        filePath: mainRelativePath
      };
    }

    state.messages.push(message);
    state.lastActivity = Date.now();
    schedulePersist(userId);

    const publicMessage = toPublicMessage(message, userId);

    req.app.get('io').broadcastMessage(userId, publicMessage, req.get('x-client-id') || null);

    return res.json({ success: true, message: publicMessage });
  } catch (err) {
    console.error('处理上传文件失败，清理临时文件:', err);
    await fs.unlink(mainOldPath).catch(() => {});
    if (thumbOldPath) await fs.unlink(thumbOldPath).catch(() => {});
    return res.status(500).json({ error: '处理上传文件失败' });
  }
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
  if (message.type !== 'file') {
    return res.status(400).json({ error: '该消息不是文件' });
  }

  const content = message.content;
  if (!content || typeof content !== 'object' || typeof content.filePath !== 'string') {
    return res.status(404).json({ error: '文件不存在' });
  }

  try {
    const absolute = resolveUploadAbsolute(content.filePath, userId);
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
