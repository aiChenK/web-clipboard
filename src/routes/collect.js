const express = require('express');
const { createHmac, randomBytes } = require('crypto');
const { BYTES_PER_MIB } = require('../config');
const { getSettings } = require('../settings');
const { collectionVerifyLimiter } = require('../middleware/rateLimit');
const { verifyPassword } = require('../users');
const { timingSafeCompare } = require('../utils');
const { checkLink, commitUpload } = require('../collection');
const { uploadFields, discardUpload } = require('../upload');
const { toPublicMessage, validateTextContent } = require('../message');

const router = express.Router();
const tokenKey = randomBytes(32);
const MAX_THUMBNAIL_BYTES = 2 * BYTES_PER_MIB;
const MAX_UPLOADER_NAME_LENGTH = 30;

function uploadToken(record) {
  return createHmac('sha256', tokenKey).update(record.id).digest('base64url');
}

router.use('/:id', async (req, res, next) => {
  const link = await checkLink(req.params.id);
  if (link.error) return res.status(link.status).json({ error: link.error });
  req.link = link;
  req.verified = !link.record.password || timingSafeCompare(req.get('X-Collection-Token'), uploadToken(link.record));
  next();
});

router.get('/:id', (req, res) => {
  if (!req.verified) return res.json({ requirePassword: true });
  const { record, remainingFiles, remainingBytes } = req.link;
  const { uploadMaxFileSizeMiB, textMessageMaxLength } = getSettings();
  res.json({
    name: record.name, description: record.description, expiresAt: record.expiresAt,
    uploadMaxFileSizeMiB, textMessageMaxLength, remainingFiles, remainingBytes
  });
});

router.post('/:id/verify', collectionVerifyLimiter, async (req, res) => {
  const { record } = req.link;
  const password = req.body?.password;
  if (typeof password !== 'string' || !await verifyPassword(record.password, password)) {
    return res.status(401).json({ error: '访问密码错误' });
  }
  res.json({ token: uploadToken(record) });
});

router.post('/:id/upload', (req, res, next) => {
  if (!req.verified) return res.status(401).json({ error: '请重新验证访问密码' });
  if (req.is('application/json')) return next();
  const { uploadMaxFileSizeMiB } = getSettings();
  uploadFields(uploadMaxFileSizeMiB * BYTES_PER_MIB)(req, res, async (error) => {
    if (!error) return next();
    await discardUpload(req.files);
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `单个文件不能超过 ${uploadMaxFileSizeMiB} MiB` });
    }
    if (error.syscall) return next(error);
    return res.status(400).json({ error: '接收文件失败，请重新选择文件' });
  });
}, async (req, res) => {
  const file = req.files?.file?.[0];
  const thumbnail = req.files?.thumbnail?.[0];
  const { type, content, uploaderName = '' } = req.body ?? {};
  const { id, userId } = req.link.record;
  let result;
  try {
    if (typeof uploaderName !== 'string' || [...uploaderName.trim()].length > MAX_UPLOADER_NAME_LENGTH) {
      return res.status(400).json({ error: `称呼最多 ${MAX_UPLOADER_NAME_LENGTH} 字` });
    }
    if (type === 'text' && !file && !thumbnail) {
      const invalid = validateTextContent(content);
      if (invalid) return res.status(invalid.status).json({ error: invalid.error });
    } else if (!file || !['image', 'file'].includes(type) ||
        (thumbnail && (type !== 'image' || !thumbnail.mimetype.startsWith('image/'))) ||
        (type === 'image' && !file.mimetype.startsWith('image/'))) {
      return res.status(400).json({ error: '请提供一个有效文件和正确的文件类型' });
    } else if (thumbnail && thumbnail.size > MAX_THUMBNAIL_BYTES) {
      return res.status(400).json({ error: '预览缩略图过大，请重新选择图片' });
    }
    result = await commitUpload({ id, userId, file, thumbnail, type, content, uploaderName: uploaderName.trim() }, () => res.destroyed);
  } finally {
    if (req.files && !result?.message) await discardUpload(req.files);
  }
  if (result.error) return res.status(result.status).json({ error: result.error });
  const { message, remainingFiles, remainingBytes } = result;
  req.app.get('io').broadcastMessage(userId, toPublicMessage(message, userId));
  res.json({ success: true, remainingFiles, remainingBytes });
});

module.exports = router;
