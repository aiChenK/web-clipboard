const { toUploadUrl, decodeDataUrl, normalizeImageIncomingContent, extensionFromMime, isDataUrl, sanitizeFilename } = require('./utils');
const { writeBinaryToUpload } = require('./upload');
const { getSettings } = require('./settings');

class UploadSizeError extends Error {}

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

function decodeUploadDataUrl(dataUrl, maxFileSizeBytes) {
  const decoded = decodeDataUrl(dataUrl);
  if (decoded.buffer.length > maxFileSizeBytes) {
    throw new UploadSizeError();
  }
  return decoded;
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

// 持久化图片内容
async function persistImageContent(message, content, userId, maxFileSizeBytes) {
  const normalized = normalizeImageIncomingContent(content);
  if (!normalized) {
    throw new Error('图片内容格式错误');
  }

  const originalDecoded = decodeUploadDataUrl(normalized.original, maxFileSizeBytes);
  const thumbnailDecoded = normalized.thumbnail === normalized.original
    ? null
    : decodeUploadDataUrl(normalized.thumbnail, maxFileSizeBytes);
  const originalPath = await writeBinaryToUpload({
    category: 'images',
    id: message.id,
    buffer: originalDecoded.buffer,
    mimeType: originalDecoded.mimeType,
    filenameHint: `original${extensionFromMime(originalDecoded.mimeType) || '.png'}`,
    suffix: '-orig',
    userId
  });

  let thumbnailPath = originalPath;
  let thumbnailMimeType = originalDecoded.mimeType;

  if (thumbnailDecoded) {
    thumbnailPath = await writeBinaryToUpload({
      category: 'images',
      id: message.id,
      buffer: thumbnailDecoded.buffer,
      mimeType: thumbnailDecoded.mimeType,
      filenameHint: `thumbnail${extensionFromMime(thumbnailDecoded.mimeType) || '.jpg'}`,
      suffix: '-thumb',
      userId
    });
    thumbnailMimeType = thumbnailDecoded.mimeType;
  }

  message.content = {
    thumbnailPath,
    originalPath,
    hasOriginal: Boolean(thumbnailDecoded),
    thumbnailMimeType,
    originalMimeType: originalDecoded.mimeType
  };
}

// 持久化文件内容
async function persistFileContent(message, content, userId, maxFileSizeBytes) {
  if (!content || typeof content !== 'object') {
    throw new Error('文件内容格式错误');
  }

  if (!isDataUrl(content.dataUrl)) {
    throw new Error('文件 dataUrl 格式错误');
  }

  const decoded = decodeUploadDataUrl(content.dataUrl, maxFileSizeBytes);
  const originalName = sanitizeFilename(content.name || 'file');
  const filePath = await writeBinaryToUpload({
    category: 'files',
    id: message.id,
    buffer: decoded.buffer,
    mimeType: decoded.mimeType,
    filenameHint: originalName,
    userId
  });

  message.content = {
    name: originalName,
    size: decoded.buffer.length,
    mimeType: decoded.mimeType,
    filePath
  };
}

module.exports = {
  validateTextContent,
  toPublicMessage,
  readMessageFilters,
  UploadSizeError,
  persistImageContent,
  persistFileContent
};
