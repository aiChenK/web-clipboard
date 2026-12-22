const express = require('express');
const { randomBytes, createHmac } = require('node:crypto');
const { timingSafeCompare } = require('../utils');
const { requireAuth } = require('../middleware/auth');
const { shareVerifyLimiter } = require('../middleware/rateLimit');
const { createShare, getShareInfo, verifySharePassword, getShareContent, deleteShare, getShareList, loadShare } = require('../share');
const { getShareConfig } = require('../settings');
const { request, queueWrite } = require('../database');
const { resolveUploadAbsolute } = require('../upload');
const { issueDownloadTicket, requireDownloadTicket, sendDownload } = require('../download');

const router = express.Router();
const tokenKey = randomBytes(32);
const TOKEN_TTL_MS = 30 * 60 * 1000;

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

// 获取分享创建配置（必须放在 /:shareId 之前）
router.get('/config', (req, res) => {
  res.json({ ...getShareConfig(), supportsShareToken: true });
});

// 获取用户的分享列表（必须放在 /:shareId 之前）
router.get('/list', requireAuth, async (req, res) => {
  const shares = await getShareList(req.userId);
  return res.json({ shares });
});

// 创建分享
router.post('/', requireAuth, (req, res) => queueWrite(async () => {
  const { creationDisabled, passwordRequired, defaultExpiresHours, maxExpiresHours } = getShareConfig();
  if (creationDisabled) {
    return res.status(403).json({ error: '管理员已禁止新建分享' });
  }

  const userId = req.userId;
  const { messageId, password, expiresHours } = req.body || {};

  if (typeof messageId !== 'string' || !messageId) {
    return res.status(400).json({ error: '缺少消息ID' });
  }
  if (password != null && typeof password !== 'string') {
    return res.status(400).json({ error: '分享密码格式无效' });
  }
  if (passwordRequired && !password?.trim()) {
    return res.status(400).json({ error: '新建分享必须设置访问密码' });
  }

  const requestedHours = Number(expiresHours || defaultExpiresHours);
  if (!Number.isFinite(requestedHours) || requestedHours <= 0) {
    return res.status(400).json({ error: '分享有效期必须为正数' });
  }

  const share = await createShare({
    messageId,
    userId,
    password: password || null,
    expiresHours: Math.min(requestedHours, maxExpiresHours)
  });
  return res.json({
    success: true,
    shareId: share.shareId,
    shareUrl: `/share/${share.shareId}`,
    expiresAt: share.expiresAt,
    hasPassword: Boolean(share.password)
  });
}));

// 获取分享基本信息
router.get('/:shareId', async (req, res) => {
  const { shareId } = req.params;

  try {
    const shareInfo = await getShareInfo(shareId);
    if (!shareInfo) {
      return res.status(404).json({ error: '分享不存在或已过期' });
    }

    return res.json(shareInfo);
  } catch (error) {
    console.error('获取分享信息失败:', error);
    return res.status(500).json({ error: '获取分享信息失败' });
  }
});

router.post('/:shareId/verify', shareVerifyLimiter, async (req, res) => {
  const { shareId } = req.params;
  const result = await verifySharePassword(shareId, req.body?.password);
  if (!result.success) return res.status(401).json({ error: result.error });

  const expiresAt = Date.now() + TOKEN_TTL_MS;
  return res.json({ success: true, token: `${expiresAt}.${signToken(shareId, expiresAt)}` });
});

function signToken(shareId, expiresAt) {
  return createHmac('sha256', tokenKey).update(JSON.stringify([shareId, expiresAt])).digest('base64url');
}

// 旧客户端直接提交口令。凭证请求和无密码访问只使用普通 API 限流。
function limitLegacyPassword(req, res, next) {
  if (req.downloadTicket || req.get('x-share-token')) return next();
  req.sharePassword = req.get('x-share-password') || req.query.password;
  if (!req.sharePassword) return next();
  return shareVerifyLimiter(req, res, next);
}

async function authorizeShare(req, res, next) {
  const { shareId } = req.params;
  const share = await loadShare(shareId);
  if (!share || (share.expiresAt && Date.now() > share.expiresAt)) {
    return res.status(404).json({ error: '分享不存在或已过期' });
  }
  req.shareOwner = share.userId;
  if (!share.password || req.downloadTicket) return next();

  const token = req.get('x-share-token');
  if (token) {
    const match = /^(\d{1,15})\.([\w-]{43})$/.exec(token);
    if (match && Number(match[1]) > Date.now() &&
        timingSafeCompare(match[2], signToken(shareId, Number(match[1])))) return next();
    return res.status(401).json({ error: '请重新验证分享密码' });
  }

  if (req.sharePassword && (await verifySharePassword(shareId, req.sharePassword)).success) return next();
  return res.status(401).json({ error: '需要密码或密码错误' });
}

const requireShareAccess = [limitLegacyPassword, authorizeShare];

router.get('/:shareId/content', requireShareAccess, async (req, res) => {
  const content = await getShareContent(req.params.shareId);
  if (!content) return res.status(404).json({ error: '分享不存在或已过期' });
  return res.json(content);
});

router.get('/:shareId/image', requireShareAccess, async (req, res) => {
  const message = (await request('sharedMessage', req.params.shareId))?.message;
  if (message?.type !== 'image' || !message.content) {
    return res.status(404).json({ error: '分享的图片已不存在' });
  }
  const targetPath = message.content.thumbnailPath || message.content.originalPath;
  if (!targetPath) return res.status(404).json({ error: '图片文件不存在' });
  return res.sendFile(resolveUploadAbsolute(targetPath, req.shareOwner), { cacheControl: false });
});

router.get('/:shareId/file', requireShareAccess, downloadSharedFile);
router.route('/:shareId/file/browser')
  .post(requireShareAccess, downloadSharedFile)
  .get(requireDownloadTicket(), requireShareAccess, downloadSharedFile);

async function downloadSharedFile(req, res) {
  const message = (await request('sharedMessage', req.params.shareId))?.message;
  if (message?.type !== 'file' || !message.content?.filePath) {
    return res.status(404).json({ error: '分享的文件已不存在' });
  }

  const absolute = resolveUploadAbsolute(message.content.filePath, req.shareOwner);
  if (req.method === 'POST') return issueDownloadTicket(req, res);
  return sendDownload(req, res, {
    filePath: absolute,
    filename: message.content.name || 'file',
    source: 'share',
    messageId: message.id
  });
}

// 取消分享
router.delete('/:shareId', requireAuth, async (req, res) => {
  const userId = req.userId;
  const { shareId } = req.params;

  const share = await loadShare(shareId);
  if (!share) return res.status(404).json({ error: '分享不存在或已过期' });
  if (share.userId !== userId) return res.status(403).json({ error: '无权取消此分享' });

  await deleteShare(shareId, userId);
  return res.json({ success: true });
});

module.exports = router;
