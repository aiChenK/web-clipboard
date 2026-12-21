const { randomBytes } = require('node:crypto');
const { isMultiUserMode, getUser } = require('./users');

const SESSION_COOKIE = 'web_clipboard_session';
const SESSION_PATTERN = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([\\w-]{43})(?:;|$)`);
const sessions = new Map();
const durationMinutes = new Map([
  ['10m', 10], ['30m', 30], ['1h', 60], ['6h', 360], ['12h', 720],
  ['24h', 1440], ['3d', 4320], ['7d', 10080], ['30d', 43200]
]);

function startSession(req, res, userId, minutes) {
  revokeSession(req.session);
  const id = randomBytes(32).toString('base64url');
  const maxAge = minutes * 60000;
  const session = {
    id, userId, expiresAt: Date.now() + maxAge, sockets: new Set(),
    // 页面内存中的 CSRF 令牌也绑定当前标签页的身份，不能单独用于认证。
    token: randomBytes(24).toString('base64url')
  };
  sessions.set(id, session);
  scheduleExpiry(session);
  res.cookie(SESSION_COOKIE, id, {
    httpOnly: true, sameSite: 'lax', path: '/', secure: req.secure, maxAge
  });
  res.set('X-Web-Session', session.token);
}

function scheduleExpiry(session) {
  const remaining = session.expiresAt - Date.now();
  if (remaining <= 0) return revokeSession(session);
  // 30 天超过 Node.js 单次定时器的上限。
  session.timer = setTimeout(() => scheduleExpiry(session), Math.min(remaining, 2147483647)).unref();
}

function readSession(req) {
  const id = req.headers.cookie?.match(SESSION_PATTERN)?.[1];
  const session = sessions.get(id);
  if (!session) return null;
  const active = isMultiUserMode() ? getUser(session.userId)?.enabled : session.userId === null;
  if (!active || session.expiresAt <= Date.now()) {
    revokeSession(session);
    return null;
  }
  return session;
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

module.exports = { SESSION_COOKIE, durationMinutes, startSession, readSession, revokeSession, revokeSessions };
