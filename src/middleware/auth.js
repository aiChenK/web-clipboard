const { ACCESS_PASSWORD } = require('../config');
const { isMultiUserMode, authenticate, normalizeUserId } = require('../users');
const { timingSafeCompare } = require('../utils');
const { readSession, renewSession } = require('../sessions');
const { isSameOrigin } = require('../connection');
const { limitPasswordAttempt } = require('./rateLimit');

async function requireAuth(req, res, next) {
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const session = readSession(req);
  if (write && (session || req.headers.origin !== undefined) && !isSameOrigin(req)) {
    return res.status(403).json({ error: '请求来源不允许' });
  }

  const token = req.get('x-web-session');
  if (write && session && !token) {
    return res.status(403).json({ error: '缺少同源会话凭证' });
  }

  const header = { userId: req.get('x-user-id'), password: req.get('x-access-password') };
  const body = req.body || {};
  const query = req.query;
  // 创建链接时 body.password 是访客口令。旧脚本仍可用同一来源的完整账号凭据。
  const link = /^\/api\/(share|collections)$/i.test(req.baseUrl) && req.method === 'POST';
  const sources = link && (session || header.password || query.password)
    ? [header, query] : [header, body, query];
  const credentials = sources.find((source) => source.password !== undefined);
  const result = await resolveIdentity(session, token, credentials, req.ip);
  if (!result.ok) return res.status(result.status).json({ error: result.error });

  if ([header, body, query].some(({ userId }) => userId !== undefined && !matchesUser(userId, result.userId))) {
    return res.status(403).json({ error: '请求身份不一致' });
  }
  if (session && !await renewSession(req, res, session)) {
    return res.status(401).json({ error: '会话已失效' });
  }
  req.userId = result.userId;
  next();
}

function matchesUser(value, userId) {
  return typeof value === 'string' && normalizeUserId(value) === (userId || '');
}

async function resolveIdentity(session, token, credentials, ip) {
  const multi = isMultiUserMode();
  const expectedToken = !multi && !ACCESS_PASSWORD ? 'public' : session?.token;
  if (token !== undefined && token !== expectedToken) {
    return { ok: false, status: 401, error: '会话已失效' };
  }
  if (session && !credentials) return { ok: true, userId: session.userId };

  const { password, userId } = credentials || {};
  // 登录路由已经使用 authLimiter，其他入口仅在实际提交密码时占用额度。
  if (ip && password !== undefined && (multi || ACCESS_PASSWORD)) {
    return limitPasswordAttempt(ip, () => checkPassword(multi, session, userId, password));
  }
  return checkPassword(multi, session, userId, password);
}

async function checkPassword(multi, session, userId, password) {
  if (multi) {
    if (typeof password !== 'string' || !password) {
      return { ok: false, status: 401, error: '用户名或密码错误' };
    }
    const result = await authenticate(userId, password);
    if (!result.ok) {
      return { ok: false, status: result.code === 'disabled' ? 403 : 401, error: result.error };
    }
    if (session && session.userId !== result.user.id) {
      return { ok: false, status: 403, error: '请求身份不一致' };
    }
    return { ok: true, userId: result.user.id };
  }
  if (ACCESS_PASSWORD && !timingSafeCompare(password, ACCESS_PASSWORD)) {
    return { ok: false, status: 401, error: '未授权访问：密码错误' };
  }
  return { ok: true, userId: null };
}

module.exports = { requireAuth, resolveIdentity, matchesUser };
