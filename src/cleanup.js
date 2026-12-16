const fs = require('fs/promises');
const path = require('path');
const { STORAGE_ROOT } = require('./config');
const { getSettings } = require('./settings');
const { isMultiUserMode } = require('./users');
const { getUserState, userStates, loadPersistedState, getUploadRoot, schedulePersist } = require('./storage');
const { deleteMessageFiles, getMessageFileRefs } = require('./upload');
const { toPosixPath } = require('./utils');
const { cleanupExpiredShares, deleteSharesByMessageId } = require('./share');
const { cleanupCollections } = require('./collection');
const { socketHelper } = require('./socket');

let cleanupRunning = false;
let orphanCleanupTimer;
let orphanCleanupIntervalMinutes;
const ORPHAN_FILE_GRACE_MS = 5 * 60 * 1000;

// 清理过期数据
async function cleanupExpiredData(userId = null) {
  const state = getUserState(userId);
  const cutoff = Date.now() - getSettings().expireHours * 60 * 60 * 1000;
  const protectedGroups = new Set(state.groups.filter((group) => group.neverExpire).map((group) => group.id));
  const keptMessages = [];
  const expiredMessages = [];

  for (const msg of state.messages) {
    if (msg.favorite || msg.timestamp >= cutoff || protectedGroups.has(msg.groupId)) {
      keptMessages.push(msg);
    } else {
      expiredMessages.push(msg);
    }
  }

  if (expiredMessages.length === 0) {
    return;
  }

  state.messages = keptMessages;
  schedulePersist(userId);

  // 广播通知客户端移除过期消息
  if (socketHelper.io) {
    socketHelper.broadcastClear(userId, { ids: expiredMessages.map((msg) => msg.id) });
  }

  // 清理关联分享
  await Promise.allSettled(expiredMessages.map((msg) => deleteSharesByMessageId(msg.id, userId))).catch((error) => {
    console.error('清理过期分享失败:', error);
  });

  // 清理过期文件
  Promise.allSettled(expiredMessages.map((msg) => deleteMessageFiles(msg, userId))).catch((error) => {
    console.error('清理过期文件失败:', error);
  });
}

// 清理所有用户过期数据
async function cleanupAllUsersExpiredData() {
  if (isMultiUserMode()) {
    const usersDir = path.join(STORAGE_ROOT, 'users');
    let userDirs = [];
    try {
      const entries = await fs.readdir(usersDir, { withFileTypes: true });
      userDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error('扫描用户目录失败:', error);
      }
      return;
    }

    for (const userId of userDirs) {
      if (!userStates.has(userId)) {
        await loadPersistedState(userId);
      }
      await cleanupExpiredData(userId);
    }
  } else {
    await cleanupExpiredData(null);
  }
}

// 递归列出所有文件
async function listAllFilesRecursive(baseDir) {
  const out = [];

  async function walk(currentDir) {
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === 'ENOENT') return;
      throw error;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        out.push(fullPath);
      }
    }
  }

  await walk(baseDir);
  return out;
}

// 递归删除空目录
async function removeEmptyDirsRecursive(dirPath, isRoot = true) {
  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    await removeEmptyDirsRecursive(path.join(dirPath, entry.name), false);
  }

  const after = await fs.readdir(dirPath, { withFileTypes: true }).catch((error) => {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  });

  if (!isRoot && after.length === 0) {
    await fs.rmdir(dirPath).catch((error) => {
      if (error && error.code === 'ENOENT') return;
      throw error;
    });
  }
}

// 清理孤儿磁盘文件
async function cleanupOrphanDiskFiles(userId = null, { graceMs = ORPHAN_FILE_GRACE_MS } = {}) {
  if (cleanupRunning) return;
  cleanupRunning = true;

  try {
    const uploadRoot = getUploadRoot(userId);
    const state = getUserState(userId);

    const referenced = new Set();
    for (const msg of state.messages) {
      const refs = getMessageFileRefs(msg);
      refs.forEach((item) => referenced.add(item));
    }

    const allFiles = await listAllFilesRecursive(uploadRoot);
    const now = Date.now();
    let removedCount = 0;

    for (const absolutePath of allFiles) {
      const relativePath = toPosixPath(path.relative(uploadRoot, absolutePath));
      if (!referenced.has(relativePath)) {
        if (graceMs > 0) {
          const stats = await fs.stat(absolutePath).catch((error) => {
            if (error && error.code === 'ENOENT') return null;
            throw error;
          });
          if (!stats || now - stats.mtimeMs < graceMs) continue;
        }
        await fs.unlink(absolutePath).catch((error) => {
          if (error && error.code === 'ENOENT') return;
          throw error;
        });
        removedCount += 1;
      }
    }

    await removeEmptyDirsRecursive(uploadRoot, true);

    if (removedCount > 0) {
      console.log(`孤儿文件清理完成，用户 ${userId || '单用户'} 删除 ${removedCount} 个文件`);
    }
  } catch (error) {
    console.error('孤儿文件清理失败:', error);
  } finally {
    cleanupRunning = false;
  }
}

// 清理所有用户孤儿文件
async function cleanupAllUsersOrphanFiles() {
  if (isMultiUserMode()) {
    const usersDir = path.join(STORAGE_ROOT, 'users');
    let userDirs = [];
    try {
      const entries = await fs.readdir(usersDir, { withFileTypes: true });
      userDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error('扫描用户目录失败:', error);
      }
    }

    for (const userId of userDirs) {
      await cleanupOrphanDiskFiles(userId);
    }
  } else {
    await cleanupOrphanDiskFiles(null);
  }
}

// 清理 temp 目录中的孤儿临时上传文件（默认清理超过 2 小时的遗留文件）
async function cleanupTempUploads(maxAgeMs = 2 * 60 * 60 * 1000) {
  const tempRoot = path.join(STORAGE_ROOT, 'temp');
  try {
    const allTempFiles = await listAllFilesRecursive(tempRoot);
    const now = Date.now();
    let removedCount = 0;

    for (const filePath of allTempFiles) {
      try {
        const stats = await fs.stat(filePath);
        if (now - stats.mtimeMs > maxAgeMs) {
          await fs.unlink(filePath).catch(() => {});
          removedCount += 1;
        }
      } catch (e) {
        // 文件可能在处理中被正常 rename，忽略 ENOENT
      }
    }

    await removeEmptyDirsRecursive(tempRoot, true);

    if (removedCount > 0) {
      console.log(`临时文件清理完成，删除 ${removedCount} 个过期临时文件`);
    }
  } catch (error) {
    if (error && error.code !== 'ENOENT') {
      console.error('临时文件清理失败:', error);
    }
  }
}

function scheduleOrphanFileCleanup(intervalMinutes) {
  if (intervalMinutes === orphanCleanupIntervalMinutes) return;
  clearInterval(orphanCleanupTimer);
  orphanCleanupTimer = setInterval(cleanupAllUsersOrphanFiles, intervalMinutes * 60 * 1000);
  orphanCleanupIntervalMinutes = intervalMinutes;
}

// 启动清理定时任务
function startCleanupSchedulers() {
  // 服务启动时立即执行一次过期数据、分享清理与临时上传清理
  cleanupAllUsersExpiredData().catch((error) => console.error('初始过期数据清理失败:', error));
  cleanupExpiredShares().catch((error) => console.error('初始过期分享清理失败:', error));
  cleanupTempUploads().catch((error) => console.error('初始临时文件清理失败:', error));

  setInterval(cleanupAllUsersExpiredData, 5 * 60 * 1000);
  scheduleOrphanFileCleanup(getSettings().fileCleanupIntervalMinutes);
  setInterval(() => cleanupCollections().catch((error) => console.error('清理收文件历史失败:', error)), 5 * 60 * 1000);
  setInterval(cleanupExpiredShares, 5 * 60 * 1000);
  setInterval(cleanupTempUploads, 30 * 60 * 1000); // 每 30 分钟清理一次遗留临时文件
}

module.exports = {
  cleanupExpiredData,
  cleanupAllUsersExpiredData,
  cleanupOrphanDiskFiles,
  cleanupAllUsersOrphanFiles,
  cleanupTempUploads,
  scheduleOrphanFileCleanup,
  startCleanupSchedulers
};
