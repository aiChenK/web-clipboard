const { toUploadUrl, normalizeImageIncomingContent } = require('./utils');
const { getSettings } = require('./settings');

function validateTextContent(content) {
  if (typeof content !== 'string' || !content.trim()) {
    return { status: 400, error: '文本内容不能为空' };
  }
  const { textMessageMaxLength } = getSettings();
  if (content.length > textMessageMaxLength) {
    return { status: 413, error: `文本内容过长，上限 ${textMessageMaxLength} 字符` };
  }
  return null;
}

// 列表和收藏共用来源、类型和关键词筛选。
function readMessageFilters(req, res, next) {
  const { source = 'all', collectionId, keyword, category } = req.query;
  if (!['all', 'self', 'collection'].includes(source) || (collectionId !== undefined && typeof collectionId !== 'string')) {
    return res.status(400).json({ error: '来源筛选条件无效' });
  }
  req.filters = {
    source, collectionId, groupId: req.groupId,
    keyword: typeof keyword === 'string' ? keyword.trim() : '',
    category: typeof category === 'string' ? category.trim() : 'all'
  };
  const { before, beforeId, resumeId, limit } = req.query;
  req.pagination = {
    before: Number(before), limit: Number(limit),
    beforeId: typeof beforeId === 'string' ? beforeId : undefined,
    resumeId: typeof resumeId === 'string' ? resumeId : undefined
  };
  next();
}

// 转换为公开消息格式
function toPublicMessage(message, userId = null) {
  const result = {
    ...message,
    favorite: Boolean(message.favorite),
    remark: typeof message.remark === 'string' ? message.remark : ''
  };

  if (message.type === 'image') {
    const content = message.content;

    if (content && typeof content === 'object' && typeof content.thumbnailPath === 'string') {
      const thumbnailUrl = toUploadUrl(content.thumbnailPath, userId);
      result.content = {
        ...(message.collectionSource ? { name: content.name, size: content.size } : {}),
        thumbnail: thumbnailUrl,
        hasOriginal: Boolean(content.hasOriginal),
        mimeType: content.thumbnailMimeType || content.originalMimeType || 'image/png'
      };
      return result;
    }

    const legacy = normalizeImageIncomingContent(content);
    if (legacy) {
      result.content = {
        thumbnail: legacy.thumbnail,
        hasOriginal: legacy.original !== legacy.thumbnail
      };
      return result;
    }

    result.content = { thumbnail: '', hasOriginal: false };
    return result;
  }

  if (message.type === 'file') {
    const content = message.content;
    if (content && typeof content === 'object' && typeof content.filePath === 'string') {
      result.content = {
        name: content.name,
        size: content.size,
        mimeType: content.mimeType,
        url: toUploadUrl(content.filePath, userId)
      };
      return result;
    }
  }

  return result;
}

module.exports = {
  validateTextContent,
  toPublicMessage,
  readMessageFilters
};
