const path = require('path');

// 环境变量解析
const PORT = process.env.PORT || 3000;
const ACCESS_PASSWORD = process.env.ACCESS_PASSWORD || '';
const ACCESS_PASSWORDS = process.env.ACCESS_PASSWORDS || '';
// 管理端密码：未配置时 /admin 与 /api/admin/* 一律 404（不暴露入口存在）
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const MIGRATE_DEFAULT_USER = process.env.MIGRATE_DEFAULT_USER || '';
const BYTES_PER_MIB = 1024 * 1024;
const JSON_BODY_LIMIT = 10 * BYTES_PER_MIB;
const MAX_MESSAGE_PAGE_SIZE = 100;

const STORAGE_ROOT = process.env.STORAGE_ROOT || path.join(__dirname, '..', 'data');
const UPLOAD_ROOT = process.env.UPLOAD_ROOT || path.join(STORAGE_ROOT, 'uploads');

const DATABASE_FILE = path.join(STORAGE_ROOT, 'clipboard.db');
// 旧用户表只用于首次导入。
const USERS_FILE = process.env.USERS_FILE || path.join(STORAGE_ROOT, 'users.json');
// 用户数据根目录（每个用户一个子目录）
const USERS_DATA_ROOT = path.join(STORAGE_ROOT, 'users');

// 用户名规则：全链路小写，同时作为数据目录名与上传 URL 段
const USER_ID_PATTERN = /^[a-z0-9_-]{1,32}$/;

// 获取版本号
function getAppVersion() {
  try {
    return process.env.APP_VERSION || process.env.npm_package_version || require('../package.json').version || '1.0';
  } catch {
    return '1.0';
  }
}

const APP_VERSION = getAppVersion();

// MIME 类型到扩展名映射
const MIME_EXTENSION_MAP = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
  'text/plain': '.txt',
  'application/pdf': '.pdf',
  'application/zip': '.zip',
  'application/json': '.json',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx'
};

module.exports = {
  // 环境变量
  PORT,
  ACCESS_PASSWORD,
  ACCESS_PASSWORDS,
  ADMIN_PASSWORD,
  MIGRATE_DEFAULT_USER,
  BYTES_PER_MIB,
  JSON_BODY_LIMIT,
  MAX_MESSAGE_PAGE_SIZE,
  STORAGE_ROOT,
  UPLOAD_ROOT,
  APP_VERSION,

  // 用户表
  USERS_FILE,
  USERS_DATA_ROOT,
  USER_ID_PATTERN,
  DATABASE_FILE,

  MIME_EXTENSION_MAP
};
