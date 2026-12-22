const path = require('path');
const express = require('express');
const { ACCESS_PASSWORD, ADMIN_PASSWORD, UPLOAD_ROOT, JSON_BODY_LIMIT } = require('../config');
const { isMultiUserMode } = require('../users');
const { getUserUploadRoot } = require('../storage');
const { requireAuth } = require('../middleware/auth');
const authRoutes = require('./auth');
const messagesRoutes = require('./messages');
const favoritesRoutes = require('./favorites');
const groupsRoutes = require('./groups');
const collectionsRoutes = require('./collections');
const collectRoutes = require('./collect');
const shareRoutes = require('./share');
const adminRoutes = require('./admin');
const { apiLimiter, adminLimiter } = require('../middleware/rateLimit');
const { databaseReady } = require('../database');

// 上传静态文件响应加固：nosniff + 风险类型强制下载
// （阻断 .html/.svg 等同源导航执行；<img>/<video> 嵌入渲染不受 Content-Disposition 影响）
const UPLOAD_RISKY_EXTENSIONS = new Set(['.html', '.htm', '.svg', '.xhtml', '.xml']);

function uploadStaticHardening(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (UPLOAD_RISKY_EXTENSIONS.has(path.extname(req.path || '').toLowerCase())) {
    res.setHeader('Content-Disposition', 'attachment');
  }
  next();
}

function serveSingleUserUploads(req, res, next) {
  const serveStatic = () => uploadStaticHardening(req, res, () => express.static(UPLOAD_ROOT)(req, res, next));

  if (ACCESS_PASSWORD) {
    return requireAuth(req, res, serveStatic);
  }

  return serveStatic();
}

// 设置静态文件路由（上传文件，增加权限控制与租户隔离）
// 多用户 / 单用户模式可运行期切换，因此两个分支都常驻注册，由 isMultiUserMode() 在请求时决定归属
function setupUploadRoutes(app) {
  // 单用户模式：多用户模式下直接放行给后一个处理链
  app.use('/uploads', (req, res, next) => {
    if (isMultiUserMode()) return next();
    return serveSingleUserUploads(req, res, next);
  });

  // 多用户模式：必须认证且仅允许访问属于当前登录用户的数据
  app.use('/uploads/:userId', (req, res, next) => {
    if (!isMultiUserMode()) return next();

    return requireAuth(req, res, () => {
      const targetUserId = req.params.userId;
      if (req.userId !== targetUserId) {
        return res.status(403).json({ error: '禁止访问：无权访问其他用户的私密附件' });
      }
      const userUploadRoot = getUserUploadRoot(targetUserId);
      uploadStaticHardening(req, res, () => express.static(userUploadRoot)(req, res, next));
    });
  });
}

// 设置 API 路由
function setupApiRoutes(app) {
  app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!databaseReady()) return res.status(503).json({ status: 'unavailable' });
    res.json({ status: 'ok' });
  });

  // 认证路由
  app.use('/api', authRoutes.router);

  // 超限的旧版 JSON 附件请求在进入消息路由前就会被解析器拒绝。
  app.use('/api/messages', (error, req, res, next) => {
    if (error.type !== 'entity.too.large' || req.method !== 'POST' || req.path !== '/') return next(error);
    res.status(413).json({ error: 'JSON 请求体过大，图片和文件请改用 multipart/form-data 上传至 /api/messages/upload' });
  });
  app.use('/api/messages', apiLimiter, messagesRoutes, favoritesRoutes);

  // 兼容旧的路由 /api/favorites
  app.use('/api/favorites', apiLimiter, favoritesRoutes);

  app.use('/api/groups', apiLimiter, groupsRoutes);

  app.use('/api/collections', apiLimiter, collectionsRoutes);
  app.use('/api/collect', apiLimiter, collectRoutes);

  // 分享路由
  app.use('/api/share', apiLimiter, shareRoutes);

  // 管理端路由（未配置 ADMIN_PASSWORD 时由 admin.js 内部统一返回 404）
  app.use('/api/admin', adminLimiter, adminRoutes);

  app.use('/api', (error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.code === 'HASH_BUSY') return res.status(503).json({ error: error.message });
    if (error.code === 'ACCOUNT_UNAVAILABLE') return res.status(403).json({ error: '账号不可用或运行模式已变化' });
    if (error.code === 'GROUP_NOT_FOUND') return res.status(400).json({ error: '分组不存在' });
    if (error.code === 'MESSAGE_NOT_FOUND') return res.status(400).json({ error: '创建分享失败' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: '请求格式错误' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: '请求内容过大' });
    if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: '请求失败' });
    console.error('API 请求失败:', error);
    res.status(500).json({ error: '服务内部错误，请稍后重试' });
  });
}

// 设置所有路由
function setupRoutes(app) {
  const publicPath = path.join(__dirname, '..', '..', 'public');

  // 管理端页面：未配置 ADMIN_PASSWORD 时连页面入口都不存在
  // 必须注册在静态目录之前，否则 admin.html 会被 express.static 直接放出去
  const adminPageHandler = (req, res, next) => {
    if (!ADMIN_PASSWORD) {
      return res.status(404).type('text/plain').send('Not Found');
    }
    return res.sendFile(path.join(publicPath, 'admin.html'));
  };
  app.get('/admin', adminPageHandler);
  app.get('/admin.html', adminPageHandler);

  // 修订号放在路径里，旧 Service Worker 忽略查询串时也不会命中旧模块。
  app.get('/app-shell/:revision/app.js', (req, res) => res.sendFile(path.join(publicPath, 'app.js')));
  app.get('/app-shell/:revision/share.js', (req, res) => res.sendFile(path.join(publicPath, 'share.js')));
  app.get('/app-shell/:revision/utils.js', (req, res) => res.sendFile(path.join(publicPath, 'utils.js')));
  app.get('/app-shell/:revision/style.css', (req, res) => res.sendFile(path.join(publicPath, 'style.css')));
  app.use('/app-shell/:revision/js', express.static(path.join(publicPath, 'js')));

  // 静态文件（前端）
  app.use(express.static(publicPath));

  // 上传文件受控静态路由
  setupUploadRoutes(app);

  app.use(['/api/collect', '/api/collections', '/collect'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.get('/collect/:id', (req, res) => res.sendFile(path.join(publicPath, 'collect.html')));
  app.use(express.json({ limit: JSON_BODY_LIMIT }));

  // API 路由
  setupApiRoutes(app);

  // 分享页面路由（需要在 API 路由之后，静态文件之前已处理）
  app.get('/share/:shareId', (req, res) => {
    res.sendFile(path.join(publicPath, 'share.html'));
  });
}

module.exports = {
  setupRoutes
};
