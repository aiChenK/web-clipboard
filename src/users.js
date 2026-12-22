const crypto = require('crypto');
const { promisify } = require('node:util');
const { USER_ID_PATTERN } = require('./config');
const { request } = require('./database');

const PASSWORD_MIN_LENGTH = 4;
const PASSWORD_MAX_LENGTH = 128;
const DISPLAY_NAME_MAX_LENGTH = 32;

const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const scrypt = promisify(crypto.scrypt);
const MAX_ACTIVE_HASHES = 2;
const MAX_QUEUED_HASHES = 64;
const waiting = [];
let activeHashes = 0;

// 凭证缓存：避免每个 API 请求都跑一次 scrypt（key 为 userId + sha256(password)，不落盘、不含明文）
const CREDENTIAL_CACHE_TTL_MS = 10 * 60 * 1000;
const CREDENTIAL_CACHE_MAX = 500;
const credentialCache = new Map();

// userId -> 用户记录 { id, displayName, salt, hash, enabled, createdAt, updatedAt }
const users = new Map();

// 用户不存在时用于对齐耗时的哑哈希（防止通过响应时间枚举用户名）
const DUMMY_RECORD = { salt: crypto.randomBytes(16).toString('hex'), hash: crypto.randomBytes(SCRYPT_KEYLEN).toString('hex') };

// ========== 基础工具 ==========

function normalizeUserId(rawUserId) {
  if (typeof rawUserId !== 'string') return '';
  return rawUserId.trim().toLowerCase();
}

function isValidUserId(userId) {
  return USER_ID_PATTERN.test(userId);
}

async function deriveKey(password, saltHex) {
  if (activeHashes < MAX_ACTIVE_HASHES) {
    activeHashes++;
  } else {
    if (waiting.length >= MAX_QUEUED_HASHES) {
      throw Object.assign(new Error('密码校验繁忙，请稍后重试'), { code: 'HASH_BUSY' });
    }
    await new Promise((resolve) => waiting.push(resolve));
  }
  try {
    return await scrypt(password, Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN, SCRYPT_OPTIONS);
  } finally {
    if (waiting.length) waiting.shift()();
    else activeHashes--;
  }
}

// 启动导入在数据库 Worker 的同步事务中执行。
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, Buffer.from(salt, 'hex'), SCRYPT_KEYLEN, SCRYPT_OPTIONS).toString('hex');
  return { salt, hash };
}

async function hashPasswordAsync(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: (await deriveKey(password, salt)).toString('hex') };
}

async function verifyPassword(record, password) {
  if (!record || typeof record.salt !== 'string' || typeof record.hash !== 'string') return false;
  const stored = Buffer.from(record.hash, 'hex');
  const derived = await deriveKey(password, record.salt);
  if (stored.length !== derived.length) return false;
  return crypto.timingSafeEqual(stored, derived);
}

// ========== 模式判定 ==========

function isMultiUserMode() {
  return users.size > 0;
}

function getUserCount() {
  return users.size;
}

function getEnabledUserCount() {
  let count = 0;
  for (const user of users.values()) {
    if (user.enabled) count += 1;
  }
  return count;
}

// ========== 查询 ==========

// 对外暴露的用户视图（不含 salt/hash）
function toPublicUser(record) {
  if (!record) return null;
  return {
    id: record.id,
    displayName: record.displayName || '',
    enabled: Boolean(record.enabled),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  };
}

function getUser(userId) {
  const normalized = normalizeUserId(userId);
  return normalized ? users.get(normalized) || null : null;
}

function listUsers() {
  return Array.from(users.values())
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .map(toPublicUser);
}

function listUserIds() {
  return Array.from(users.keys());
}

// 认证只读取已经提交的账号快照。
function loadUsers(records) {
  users.clear();
  for (const record of records) users.set(record.id, record);
  invalidateCredentialCache();
}

function invalidateCredentialCache() {
  credentialCache.clear();
}

// ========== 变更操作 ==========

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH) {
    return `密码长度不能少于 ${PASSWORD_MIN_LENGTH} 位`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `密码长度不能超过 ${PASSWORD_MAX_LENGTH} 位`;
  }
  return null;
}

function parseDisplayName(value) {
  if (typeof value !== 'string') {
    return { ok: false, code: 'invalid_display_name', error: '显示名必须是字符串' };
  }
  const displayName = value.trim();
  if ([...displayName].length > DISPLAY_NAME_MAX_LENGTH) {
    return { ok: false, code: 'invalid_display_name', error: `显示名最多 ${DISPLAY_NAME_MAX_LENGTH} 个字符` };
  }
  return { ok: true, displayName };
}

async function createUser({ id, password, displayName = '', enabled = true }) {
  const userId = normalizeUserId(id);

  if (!userId) return { ok: false, code: 'invalid_id', error: '用户名不能为空' };
  if (!isValidUserId(userId)) {
    return {
      ok: false,
      code: 'invalid_id',
      error: '用户名仅允许小写字母、数字、下划线、连字符，长度 1-32'
    };
  }
  if (users.has(userId)) return { ok: false, code: 'exists', error: `用户名 "${userId}" 已存在` };

  const passwordError = validatePassword(password);
  if (passwordError) return { ok: false, code: 'invalid_password', error: passwordError };
  const name = parseDisplayName(displayName);
  if (!name.ok) return name;

  const { salt, hash } = await hashPasswordAsync(password);
  const now = Date.now();
  const record = {
    id: userId,
    displayName: name.displayName,
    salt,
    hash,
    enabled: enabled !== false,
    createdAt: now,
    updatedAt: now
  };

  await request('createUser', record);
  users.set(userId, record);
  invalidateCredentialCache();

  return { ok: true, user: toPublicUser(record) };
}

async function updateUser(userId, patch = {}) {
  const current = getUser(userId);
  if (!current) return { ok: false, code: 'not_found', error: '用户不存在' };

  const record = { ...current };
  // 先完成全部校验，再落到内存，避免校验失败时留下半成品修改
  if (Object.hasOwn(patch, 'displayName')) {
    const name = parseDisplayName(patch.displayName);
    if (!name.ok) return name;
    record.displayName = name.displayName;
  }

  const wantsPassword = patch.password !== undefined && patch.password !== null && patch.password !== '';
  let nextPasswordHash = null;

  if (wantsPassword) {
    const passwordError = validatePassword(patch.password);
    if (passwordError) return { ok: false, code: 'invalid_password', error: passwordError };
    nextPasswordHash = await hashPasswordAsync(patch.password);
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'enabled')) {
    const nextEnabled = Boolean(patch.enabled);
    if (!nextEnabled && record.enabled && getEnabledUserCount() <= 1) {
      return { ok: false, code: 'last_user', error: '至少保留一个可用用户，无法禁用最后一个用户' };
    }
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'enabled')) {
    record.enabled = Boolean(patch.enabled);
  }

  if (nextPasswordHash) {
    record.salt = nextPasswordHash.salt;
    record.hash = nextPasswordHash.hash;
  }

  record.updatedAt = Date.now();
  await request('updateUser', record);
  users.set(record.id, record);
  if (nextPasswordHash || record.enabled !== current.enabled) invalidateCredentialCache();

  return { ok: true, user: toPublicUser(record) };
}

async function deleteUser(userId, { allowLastUser = false, purge = false } = {}) {
  const record = getUser(userId);
  if (!record) return { ok: false, code: 'not_found', error: '用户不存在' };

  // 删掉最后一个用户会让系统退回单用户模式（分享数据全部清理），
  // 因此默认拒绝，必须由管理端显式带上 allowLastUser 才放行。
  if (users.size <= 1 && !allowLastUser) {
    return {
      ok: false,
      code: 'last_user',
      error: '这是最后一个用户，删除后系统将退回单用户模式，请再次确认'
    };
  }

  const sharesDeleted = await request('deleteUser', record.id, purge);
  users.delete(record.id);
  invalidateCredentialCache();
  return { ok: true, user: toPublicUser(record), sharesDeleted };
}

// ========== 凭证校验 ==========

function credentialCacheKey(userId, password) {
  const digest = crypto.createHash('sha256').update(String(password)).digest('hex');
  return `${userId}:${digest}`;
}

function hitCredentialCache(userId, password) {
  const key = credentialCacheKey(userId, password);
  const expiresAt = credentialCache.get(key);
  if (!expiresAt) return false;
  if (Date.now() > expiresAt) {
    credentialCache.delete(key);
    return false;
  }
  return true;
}

function storeCredentialCache(userId, password) {
  if (credentialCache.size >= CREDENTIAL_CACHE_MAX) {
    credentialCache.clear();
  }
  credentialCache.set(credentialCacheKey(userId, password), Date.now() + CREDENTIAL_CACHE_TTL_MS);
}

/**
 * 校验用户名 + 密码。
 * @returns {Promise<{ok: true, user: object} | {ok: false, code: 'invalid'|'disabled', error: string}>}
 */
async function authenticate(rawUserId, password) {
  const userId = normalizeUserId(rawUserId);
  const record = users.get(userId);
  if (!record || typeof password !== 'string' || !password) {
    await verifyPassword(DUMMY_RECORD, typeof password === 'string' ? password : '');
    return { ok: false, code: 'invalid', error: '用户名或密码错误' };
  }

  if (!hitCredentialCache(userId, password)) {
    // 异步派生期间可能改密或禁用，旧快照不能重新写回凭据缓存。
    if (!await verifyPassword(record, password) || users.get(userId) !== record) {
      return { ok: false, code: 'invalid', error: '用户名或密码错误' };
    }
    storeCredentialCache(userId, password);
  }

  if (!record.enabled) {
    return { ok: false, code: 'disabled', error: '该账号已被禁用，请联系管理员' };
  }

  return { ok: true, user: record };
}

module.exports = {
  // 模式
  isMultiUserMode,
  getUserCount,
  getEnabledUserCount,

  // 查询
  getUser,
  listUsers,
  listUserIds,
  toPublicUser,

  // 生命周期
  loadUsers,
  createUser,
  updateUser,
  deleteUser,

  // 认证
  authenticate,
  normalizeUserId,
  isValidUserId,
  hashPassword,
  hashPasswordAsync,
  verifyPassword,
  invalidateCredentialCache,

  // 常量
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH
};
