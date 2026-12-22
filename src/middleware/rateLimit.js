const rateLimit = require('express-rate-limit');

// 登录、API、附件和 Socket.IO 的账号密码校验共用失败额度。
const authAttempts = new rateLimit.MemoryStore();
const AUTH_LIMIT = 5;
const AUTH_ERROR = '登录尝试过于频繁，请在 1 分钟后重试';
const authLimiter = rateLimit({
  store: authAttempts,
  windowMs: 60 * 1000,
  max: AUTH_LIMIT,
  message: { error: AUTH_ERROR },
  standardHeaders: true, // 返回 RateLimit-* 相关的 HTTP 头
  legacyHeaders: false, // 禁用 X-RateLimit-* 头
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode !== 401 && res.statusCode !== 403
});

async function limitPasswordAttempt(ip, verify) {
  const key = rateLimit.ipKeyGenerator(ip);
  const { totalHits } = await authAttempts.increment(key);
  let failed = false;
  try {
    if (totalHits > AUTH_LIMIT) return { ok: false, status: 429, error: AUTH_ERROR };
    const result = await verify();
    failed = !result.ok;
    return result;
  } finally {
    if (!failed) await authAttempts.decrement(key);
  }
}

// 针对敏感 API 的防刷限流限制：每个 IP 每 1 分钟最多 120 次请求
const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 120,
  message: { error: '请求过于频繁，请稍后再试' },
  standardHeaders: true,
  legacyHeaders: false,
});

// 分享和收文件分别限制每分钟密码校验失败次数。
const verifyOptions = {
  windowMs: 1 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode !== 401,
  message: { error: '密码尝试过于频繁，请在 1 分钟后重试' },
  standardHeaders: true,
  legacyHeaders: false
};
const shareVerifyLimiter = rateLimit(verifyOptions);
const collectionVerifyLimiter = rateLimit(verifyOptions);

// 针对管理端 /api/admin 的限流：管理操作本身较密集，只对失败请求计数
const adminLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 20,
  message: { error: '管理端请求过于频繁，请稍后再试' },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true
});

module.exports = {
  authLimiter,
  limitPasswordAttempt,
  apiLimiter,
  shareVerifyLimiter,
  collectionVerifyLimiter,
  adminLimiter
};
