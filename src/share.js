const crypto = require('crypto');
const { createMessageId, timingSafeCompare } = require('./utils');
const { request } = require('./database');
const { getUserStorage } = require('./storage');
const { toPublicMessage } = require('./message');
const { hashPassword, hashPasswordAsync, verifyPassword } = require('./users');

const LEGACY_DIGEST = /^[0-9a-f]{64}$/;
const SCRYPT_V1 = /^scrypt-v1\$([0-9a-f]{32})\$([0-9a-f]{128})$/;

function encodePassword({ salt, hash }) {
  return `scrypt-v1$${salt}$${hash}`;
}

function importSharePassword(password) {
  if (!password || LEGACY_DIGEST.test(password)) return password;
  return encodePassword(hashPassword(password));
}

function loadShare(shareId) {
  return request('loadShare', shareId);
}

function deleteShare(shareId, userId) {
  return request('deleteShare', userId, shareId);
}

// 创建分享
async function createShare({ messageId, userId, password, expiresHours }) {
  const expiresAt = Date.now() + expiresHours * 60 * 60 * 1000;

  // 创建分享 ID
  const shareId = createMessageId();

  const share = {
    shareId,
    messageId,
    userId,
    password: password ? encodePassword(await hashPasswordAsync(password)) : null,
    expiresAt,
    createdAt: Date.now(),
    createdBy: userId,
    viewCount: 0
  };

  await request('createShare', userId, share);
  return share;
}

// 获取分享信息（公开信息，不含消息内容）
async function getShareInfo(shareId) {
  const share = await loadShare(shareId);
  if (!share) {
    return null;
  }

  // 检查是否过期
  if (share.expiresAt && Date.now() > share.expiresAt) {
    return null;
  }

  // 返回公开信息（不含密码）
  return {
    shareId: share.shareId,
    hasPassword: Boolean(share.password),
    expiresAt: share.expiresAt,
    createdAt: share.createdAt,
    createdBy: share.createdBy,
    viewCount: share.viewCount,
    expired: false
  };
}

// 验证分享密码
async function verifySharePassword(shareId, password) {
  const share = await loadShare(shareId);
  if (!share) {
    return { success: false, error: '分享不存在' };
  }

  // 检查是否过期
  if (share.expiresAt && Date.now() > share.expiresAt) {
    return { success: false, error: '分享已过期' };
  }

  // 无密码保护
  if (!share.password) {
    return { success: true };
  }

  const invalid = { success: false, error: '密码错误' };
  if (typeof password !== 'string' || !password) return invalid;
  const match = SCRYPT_V1.exec(share.password);
  if (match) {
    const ok = await verifyPassword({ salt: match[1], hash: match[2] }, password);
    return ok ? { success: true } : invalid;
  }

  // 旧摘要无法恢复原口令，在首次成功验证时升级。
  if (!LEGACY_DIGEST.test(share.password)) throw new Error('分享口令格式无效');
  const digest = crypto.createHash('sha256').update(password, 'utf8').digest('hex');
  if (!timingSafeCompare(digest, share.password)) return invalid;
  await request('upgradeShare', shareId, encodePassword(await hashPasswordAsync(password)));
  return { success: true };
}

async function getShareContent(shareId) {
  const result = await request('viewShare', shareId);
  if (!result) return null;
  const { password, userId, ...share } = result.share;
  const { collectionSource, ...message } = toPublicMessage(result.message, userId);
  return { share, message, deleted: false };
}

function getShareList(userId) {
  return getUserStorage(userId).shares();
}

module.exports = {
  importSharePassword,
  loadShare, deleteShare, createShare, getShareInfo, verifySharePassword, getShareContent, getShareList
};
