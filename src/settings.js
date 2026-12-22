const { BYTES_PER_MIB, MAX_MESSAGE_PAGE_SIZE } = require('./config');
const { request } = require('./database');

// Node.js 超出定时器延迟上限会按 1 毫秒执行。
const MAX_FILE_CLEANUP_INTERVAL_MINUTES = Math.floor(2_147_483_647 / (60 * 1000));
const NUMBER_SETTING_LABELS = {
  collectionMaxFiles: '单链接收取数量上限',
  collectionMaxSizeMiB: '单链接收取容量上限',
  expireHours: '消息保留期',
  shareDefaultExpireHours: '分享默认有效期',
  shareMaxExpireHours: '分享最长有效期',
  textMessageMaxLength: '单条文本长度上限',
  uploadMaxFileSizeMiB: '单个文件上传上限',
  messagePageSize: '消息分页大小',
  socketSyncLimit: 'WebSocket 首次同步条数',
  fileCleanupIntervalMinutes: '孤儿文件清理间隔'
};
const BOOLEAN_SETTING_LABELS = {
  collectionEnabled: '允许收文件',
  collectionPasswordRequired: '收文件必须设置密码',
  shareCreationDisabled: '禁止新建分享',
  sharePasswordRequired: '分享必须设置密码'
};

function readEnvInteger(name, fallback) {
  const value = Number.parseInt(process.env[name], 10);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

const shareMaxExpireHours = readEnvInteger('SHARE_MAX_EXPIRE_HOURS', 168);
const defaults = {
  expireHours: readEnvInteger('EXPIRE_HOURS', 168),
  shareDefaultExpireHours: Math.min(168, shareMaxExpireHours),
  shareMaxExpireHours,
  textMessageMaxLength: readEnvInteger('TEXT_MESSAGE_MAX_LENGTH', 100000),
  uploadMaxFileSizeMiB: 100,
  collectionEnabled: true,
  collectionPasswordRequired: false,
  collectionMaxFiles: 50,
  collectionMaxSizeMiB: 500,
  shareCreationDisabled: false,
  sharePasswordRequired: false,
  messagePageSize: Math.min(readEnvInteger('MESSAGE_PAGE_SIZE', 30), MAX_MESSAGE_PAGE_SIZE),
  socketSyncLimit: Math.min(readEnvInteger('SOCKET_SYNC_LIMIT', 20), MAX_MESSAGE_PAGE_SIZE),
  fileCleanupIntervalMinutes: Math.min(readEnvInteger('FILE_CLEANUP_INTERVAL_MINUTES', 30), MAX_FILE_CLEANUP_INTERVAL_MINUTES)
};
let overrides = {};
let settings = defaults;

function parseSettings(input, base = overrides) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('全站设置格式无效');
  const explicit = { ...base, ...input };
  input = { ...defaults, ...explicit };
  const parsed = {};
  for (const [key, label] of Object.entries(NUMBER_SETTING_LABELS)) {
    const value = input[key];
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`${label}必须为正整数`);
    }
    parsed[key] = value;
  }
  for (const [key, label] of Object.entries(BOOLEAN_SETTING_LABELS)) {
    const value = input[key];
    if (typeof value !== 'boolean') {
      throw new Error(`${label}必须为布尔值`);
    }
    parsed[key] = value;
  }
  // 未显式设置默认时长时，上限取合并后的值，避免重启后环境变化导致配置失效。
  if (!Object.hasOwn(explicit, 'shareDefaultExpireHours')) {
    parsed.shareDefaultExpireHours = Math.min(168, parsed.shareMaxExpireHours);
  } else if (parsed.shareDefaultExpireHours > parsed.shareMaxExpireHours) {
    throw new Error('分享默认有效期不能超过最长有效期');
  }
  if (!Number.isSafeInteger(parsed.collectionMaxSizeMiB * BYTES_PER_MIB)) {
    throw new Error('收文件容量上限超出可用范围');
  }
  if (!Number.isSafeInteger(parsed.uploadMaxFileSizeMiB * BYTES_PER_MIB)) {
    throw new Error('单个文件上传上限超出可用范围');
  }
  if (parsed.messagePageSize > MAX_MESSAGE_PAGE_SIZE || parsed.socketSyncLimit > MAX_MESSAGE_PAGE_SIZE) {
    throw new Error(`消息分页大小和 WebSocket 首次同步条数不能超过 ${MAX_MESSAGE_PAGE_SIZE} 条`);
  }
  if (parsed.fileCleanupIntervalMinutes > MAX_FILE_CLEANUP_INTERVAL_MINUTES) {
    throw new Error(`孤儿文件清理间隔不能超过 ${MAX_FILE_CLEANUP_INTERVAL_MINUTES} 分钟`);
  }
  return parsed;
}

function loadSettings(stored) {
  settings = parseSettings(stored, {});
  overrides = stored;
}

function getSettings() {
  return settings;
}

function getShareConfig(current = settings) {
  return {
    defaultExpiresHours: current.shareDefaultExpireHours,
    maxExpiresHours: current.shareMaxExpireHours,
    creationDisabled: current.shareCreationDisabled,
    passwordRequired: current.sharePasswordRequired
  };
}

function getCollectionConfig() {
  return {
    enabled: settings.collectionEnabled,
    passwordRequired: settings.collectionPasswordRequired,
    defaultExpiresHours: Math.min(24, settings.shareMaxExpireHours),
    maxExpiresHours: settings.shareMaxExpireHours,
    maxFiles: settings.collectionMaxFiles,
    maxSizeMiB: settings.collectionMaxSizeMiB,
    uploadMaxFileSizeMiB: settings.uploadMaxFileSizeMiB,
    maxActive: 10
  };
}

async function saveSettings(next, input) {
  const changes = Object.fromEntries(Object.entries(next).filter(([key]) => Object.hasOwn(input, key)));
  await request('saveSettings', changes);
  overrides = { ...overrides, ...changes };
  settings = next;
  return settings;
}

module.exports = { getSettings, getShareConfig, getCollectionConfig, loadSettings, parseSettings, saveSettings };
