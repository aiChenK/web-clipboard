const express = require('express');
const { ACCESS_PASSWORD, APP_VERSION } = require('../config');
const { isMultiUserMode, getUser, updateUser } = require('../users');
const { queueWrite } = require('../storage');
const { authLimiter, apiLimiter } = require('../middleware/rateLimit');
const { requireAuth, resolveIdentity, matchesUser } = require('../middleware/auth');
const {
  SESSION_COOKIE, durationMinutes, createWebSession, readSession, renewSession, logoutSession
} = require('../sessions');
const { isSameOrigin } = require('../connection');

const router = express.Router();

router.use('/auth', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.post('/auth', checkLoginSession, authLimiter, async (req, res) => {
  const { userId, password, duration = 'remember' } = req.body || {};
  const minutes = durationMinutes.get(duration);
  if (req.webLogin && !minutes) return res.status(400).json({ success: false, error: '无效的登录时长' });

  const multi = isMultiUserMode();
  if (!multi && !ACCESS_PASSWORD) {
    return res.json({ success: true, noPassword: true, mode: 'single' });
  }

  const result = await resolveIdentity(req.session, undefined, { userId, password });
  if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
  if ([userId, req.get('x-user-id'), req.query.userId].some((id) => id !== undefined && !matchesUser(id, result.userId))) {
    return res.status(403).json({ success: false, error: '请求身份不一致' });
  }

  if (req.webLogin) await createWebSession(req, res, result.userId, minutes);
  if (!multi) return res.json({ success: true, mode: 'single' });
  return res.json({
    success: true, mode: 'multi', userId: result.userId, displayName: getUser(result.userId).displayName
  });
});

function checkLoginSession(req, res, next) {
  req.webLogin = req.get('x-web-session') === 'login';
  if ((req.webLogin || req.headers.origin !== undefined) && !isSameOrigin(req)) {
    return res.status(403).json({ success: false, error: '请求来源不允许' });
  }
  req.session = readSession(req);
  // 其他标签页已登录时先处理冲突，不验证新密码，也不消耗失败额度。
  if (req.webLogin && req.session?.userId && !matchesUser(req.body?.userId, req.session.userId)) {
    return res.status(409).set('X-Web-Session', req.session.token).json({
      success: false, error: '此浏览器已登录其他账号，请先退出该账号。'
    });
  }
  next();
}

router.get('/auth/status', async (req, res) => {
  const session = readSession(req);
  const valid = session && await renewSession(req, res, session);
  const multi = isMultiUserMode();
  const status = { mode: multi ? 'multi' : 'single', requirePassword: multi || Boolean(ACCESS_PASSWORD) };
  if (valid) {
    res.set('X-Web-Session', session.token);
    if (multi) {
      status.userId = session.userId;
      status.displayName = getUser(session.userId).displayName;
    }
  }
  res.json(status);
});

router.patch('/auth/profile', apiLimiter, checkProfileFields, requireAuth, (req, res) => queueWrite(async () => {
  const { userId } = req;
  if (!userId || !getUser(userId)?.enabled) {
    return res.status(403).json({ error: '仅多用户模式下的可用账号可修改显示名' });
  }

  const result = await updateUser(userId, { displayName: req.body.displayName });
  if (!result.ok) return res.status(400).json({ error: result.error });

  const profile = { userId, displayName: result.user.displayName };
  req.app.get('io').broadcastProfile(profile);
  return res.json(profile);
}));

function checkProfileFields(req, res, next) {
  // 鉴权中间件兼容请求体里的账号密码，先排除所有非显示名字段。
  if (!Object.hasOwn(req.body ?? {}, 'displayName') || Object.keys(req.body).length !== 1) {
    return res.status(400).json({ error: '请仅提交 displayName 字段' });
  }
  next();
}

router.post('/auth/logout', async (req, res) => {
  const session = readSession(req);
  if (!isSameOrigin(req) || (session && req.get('x-web-session') !== session.token)) {
    return res.status(403).json({ error: '会话验证失败' });
  }
  if (session) await logoutSession(session);
  res.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: req.secure });
  res.json({ success: true });
});

router.get('/version', (req, res) => {
  res.json({ version: APP_VERSION, mode: isMultiUserMode() ? 'multi' : 'single' });
});

module.exports = { router };
