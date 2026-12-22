const { createHash, randomBytes } = require('node:crypto');
const { ACCESS_PASSWORD } = require('./config');
const { request, queueWrite } = require('./database');
const { isMultiUserMode, getUser } = require('./users');

const SESSION_COOKIE = 'web_clipboard_session';
const SESSION_PATTERN = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([\\w-]{43})(?:;|$)`);
const REMEMBER_MINUTES = 180 * 24 * 60;
const REMEMBER_MS = REMEMBER_MINUTES * 60000;
const RENEW_INTERVAL_MS = 60 * 1000;
const sessions = new Map();
const durationMinutes = new Map([
  ['remember', REMEMBER_MINUTES],
  ['10m', 10], ['30m', 30], ['1h', 60], ['6h', 360], ['12h', 720],
  ['24h', 1440], ['3d', 4320], ['7d', 10080], ['30d', 43200]
]);

function loadSessions(records) {
  revokeSessions();
  for (const record of records) trackSession(record);
}

function createWebSession(req, res, userId, minutes) {
  const account = getUser(userId);
  return queueWrite(async () => {
    if (getUser(userId) !== account) {
      throw Object.assign(new Error('账号已变化，请重新登录'), { code: 'ACCOUNT_UNAVAILABLE' });
    }
    const credentials = generateCredentials(userId, minutes);
    await request('createSession', userId, credentials.record, req.session?.id);
    startSession(req, res, userId, minutes, credentials);
  });
}

function generateCredentials(userId, minutes) {
  const cookie = randomBytes(32).toString('base64url');
  const record = {
    id: sessionId(cookie), userId, expiresAt: Date.now() + minutes * 60000,
    rolling: minutes === REMEMBER_MINUTES,
    // 页面内存中的 CSRF 令牌也绑定当前标签页的身份，不能单独用于认证。
    token: randomBytes(24).toString('base64url')
  };
  return { cookie, record };
}

function sessionId(cookie) {
  // 单用户密码来自环境变量，改密重启后旧 Cookie 不再匹配。
  const password = isMultiUserMode() ? '' : ACCESS_PASSWORD;
  return createHash('sha256').update(cookie).update(password).digest('base64url');
}

function startSession(req, res, userId, minutes, credentials = generateCredentials(userId, minutes)) {
  revokeSession(req.session);
  const { cookie, record } = credentials;
  trackSession(record);
  setCookie(req, res, cookie, minutes * 60000);
  res.set('X-Web-Session', record.token);
}

function trackSession(record) {
  const session = { ...record, sockets: new Set() };
  sessions.set(session.id, session);
  scheduleExpiry(session);
}

function setCookie(req, res, cookie, maxAge) {
  res.cookie(SESSION_COOKIE, cookie, {
    httpOnly: true, sameSite: 'lax', path: '/', secure: req.secure, maxAge
  });
}

function scheduleExpiry(session) {
  const remaining = session.expiresAt - Date.now();
  if (remaining <= 0) return revokeSession(session);
  // 长期会话超过 Node.js 单次定时器的上限。
  session.timer = setTimeout(() => scheduleExpiry(session), Math.min(remaining, 2147483647)).unref();
}

function readSession(req) {
  const cookie = req.headers.cookie?.match(SESSION_PATTERN)?.[1];
  if (!cookie) return null;
  const session = sessions.get(sessionId(cookie));
  if (!session) return null;
  const active = isMultiUserMode() ? getUser(session.userId)?.enabled : session.userId === null;
  if (!active || session.expiresAt <= Date.now()) {
    revokeSession(session);
    return null;
  }
  req.sessionCookie = cookie;
  return session;
}

async function renewSession(req, res, session) {
  if (!session.rolling) return true;
  const expiresAt = Date.now() + REMEMBER_MS;
  if (expiresAt - session.expiresAt < RENEW_INTERVAL_MS) return true;
  return queueWrite(async () => {
    if (!sessions.has(session.id)) return false;
    // 同一页面会并行加载多份数据，每分钟最多写一次。
    if (expiresAt - session.expiresAt < RENEW_INTERVAL_MS) return true;
    if (!await request('renewSession', session.id, expiresAt)) return false;
    session.expiresAt = expiresAt;
    clearTimeout(session.timer);
    scheduleExpiry(session);
    setCookie(req, res, req.sessionCookie, REMEMBER_MS);
    return true;
  });
}

function logoutSession(session) {
  return queueWrite(async () => {
    await request('deleteSession', session.id);
    revokeSession(session);
  });
}

function revokeSession(session) {
  if (!session) return;
  sessions.delete(session.id);
  clearTimeout(session.timer);
  for (const socket of session.sockets) socket.disconnect(true);
}

function revokeSessions(userId) {
  for (const session of sessions.values()) {
    if (userId === undefined || session.userId === userId) revokeSession(session);
  }
}

module.exports = {
  SESSION_COOKIE, durationMinutes, loadSessions, createWebSession, startSession, readSession,
  renewSession, logoutSession, revokeSession, revokeSessions
};
