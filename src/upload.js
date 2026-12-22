const fs = require('fs/promises');
const { realpathSync, statSync } = require('node:fs');
const path = require('path');
const multer = require('multer');
const { STORAGE_ROOT } = require('./config');
const { getUploadRoot } = require('./storage');
const { ensureDir, toDateFolder, createMessageId, decodeFilename, sanitizeFilename, extensionFromMime, toPosixPath } = require('./utils');

// Multer 配置用于 multipart/form-data 上传
const multerStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    const tempDir = path.join(STORAGE_ROOT, 'temp', toDateFolder());
    ensureDir(tempDir).then(() => cb(null, tempDir), cb);
  },
  filename: (req, file, cb) => {
    const id = createMessageId();
    const ext = path.extname(file.originalname) || extensionFromMime(file.mimetype) || '';
    cb(null, `${id}${ext}`);
  }
});

function uploadFields(maxFileSizeBytes) {
  return multer({
    storage: multerStorage,
    limits: { fileSize: maxFileSizeBytes }
  }).fields([
    { name: 'file', maxCount: 1 },
    { name: 'thumbnail', maxCount: 1 }
  ]);
}

async function discardUpload(files) {
  await Promise.allSettled(Object.values(files || {}).flat().map((file) => fs.rm(file.path, { force: true })));
}

async function saveUpload({ id, userId, type, file, thumbnail, collected = false }) {
  const root = getUploadRoot(userId);
  const dir = path.join(type === 'image' ? 'images' : 'files', toDateFolder());
  await ensureDir(path.join(root, dir));
  const name = sanitizeFilename(decodeFilename(file.originalname));
  const parsed = path.parse(name);
  const ext = parsed.ext || extensionFromMime(file.mimetype);
  const metadata = { name, size: file.size };

  if (type === 'file') {
    if (thumbnail) await fs.unlink(thumbnail.path);
    const filePath = await move(file, `${id}-${parsed.name}${ext}`);
    return { ...metadata, filePath, mimeType: file.mimetype };
  }

  const originalPath = await move(file, `${id}-orig${ext}`);
  let thumbnailPath = originalPath;
  if (thumbnail) {
    const thumbExt = path.extname(thumbnail.originalname) || extensionFromMime(thumbnail.mimetype) || '.webp';
    try {
      thumbnailPath = await move(thumbnail, `${id}-thumb${thumbExt}`);
    } catch (error) {
      if (collected) throw error;
      console.error('保存缩略图失败，回退使用原图:', error);
      await fs.rm(thumbnail.path, { force: true });
    }
  }
  return {
    ...(collected ? metadata : {}),
    originalPath, thumbnailPath,
    hasOriginal: thumbnailPath !== originalPath,
    originalMimeType: file.mimetype,
    thumbnailMimeType: thumbnailPath === originalPath ? file.mimetype : thumbnail.mimetype
  };

  // 移动后同步更新路径，提交失败时可统一回收临时文件和已移动的附件。
  async function move(part, filename) {
    const relative = path.join(dir, filename);
    const target = path.join(root, relative);
    try {
      await fs.rename(part.path, target);
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
      await fs.copyFile(part.path, target);
      await fs.unlink(part.path);
    }
    part.path = target;
    return toPosixPath(relative);
  }
}

// 解析上传文件绝对路径
function resolveUploadAbsolute(relativePath, userId = null) {
  const uploadRoot = getUploadRoot(userId);
  const absolutePath = path.resolve(uploadRoot, relativePath);
  const rootWithSep = `${path.resolve(uploadRoot)}${path.sep}`;
  if (absolutePath !== path.resolve(uploadRoot) && !absolutePath.startsWith(rootWithSep)) {
    throw new Error('invalid upload path');
  }
  return absolutePath;
}

// 迁移和转交允许历史附件已缺失，但不接受越界路径或非文件。
function storedAttachmentExists(root, ref, location = ref) {
  const absolute = path.resolve(root, ref);
  if (path.isAbsolute(ref) || !absolute.startsWith(path.resolve(root) + path.sep) ||
      toPosixPath(path.relative(root, absolute)) !== ref) {
    throw new Error(`附件路径无效，请核对 ${location}`);
  }
  const stat = statSync(absolute, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || !realpathSync(absolute).startsWith(realpathSync(root) + path.sep)) {
    throw new Error(`附件无效，请核对 ${location}`);
  }
  return true;
}

// 删除文件（如存在）
async function removeFileIfExists(relativePath, userId = null) {
  if (!relativePath) return;
  try {
    const absolute = resolveUploadAbsolute(relativePath, userId);
    await fs.unlink(absolute);
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return;
    console.error('删除文件失败:', relativePath, error);
  }
}

// 获取消息文件引用
function getMessageFileRefs(message) {
  if (!message || typeof message !== 'object') return [];

  if (message.type === 'image' && message.content && typeof message.content === 'object') {
    const refs = [];
    if (typeof message.content.thumbnailPath === 'string') refs.push(message.content.thumbnailPath);
    if (typeof message.content.originalPath === 'string') refs.push(message.content.originalPath);
    return [...new Set(refs)];
  }

  if (message.type === 'file' && message.content && typeof message.content === 'object') {
    return typeof message.content.filePath === 'string' ? [message.content.filePath] : [];
  }

  return [];
}

// 删除消息相关文件
async function deleteMessageFiles(message, userId = null) {
  const refs = getMessageFileRefs(message);
  for (const filePath of refs) {
    await removeFileIfExists(filePath, userId);
  }
}

module.exports = {
  uploadFields,
  saveUpload,
  discardUpload,
  resolveUploadAbsolute,
  storedAttachmentExists,
  removeFileIfExists,
  getMessageFileRefs,
  deleteMessageFiles
};
