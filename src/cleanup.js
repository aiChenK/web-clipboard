const fs = require('fs/promises');
const path = require('path');
const { STORAGE_ROOT } = require('./config');
const { getSettings } = require('./settings');
const { isMultiUserMode, listUserIds } = require('./users');
const { request } = require('./database');
const { getUploadRoot } = require('./storage');
const { deleteMessageFiles } = require('./upload');
const { toPosixPath } = require('./utils');
const { reconcileCollections } = require('./collection');
const { socketHelper } = require('./socket');

let cleanupRunning = false;
let orphanCleanupTimer;
let orphanCleanupIntervalMinutes;
const ORPHAN_FILE_GRACE_MS = 5 * 60 * 1000;

async function cleanupAllUsersExpiredData() {
  const cutoff = Date.now() - getSettings().expireHours * 3600000;
  while (true) {
    const removed = await request('expire', cutoff);
    const byUser = new Map();
    for (const item of removed) {
      if (!byUser.has(item.userId)) byUser.set(item.userId, []);
      byUser.get(item.userId).push(item.id);
    }
    if (socketHelper.io) {
      for (const [userId, ids] of byUser) socketHelper.broadcastClear(userId, { ids });
    }
    for (const message of removed) await deleteMessageFiles(message, message.userId);
    if (removed.length < 500) return;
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
    const referenced = await request('references', userId);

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
async function cleanupAllUsersOrphanFiles(options) {
  const owners = isMultiUserMode() ? listUserIds() : [null];
  for (const userId of owners) await cleanupOrphanDiskFiles(userId, options);
}

// 清理 temp 目录中的孤儿临时上传文件（默认清理超过 2 小时的遗留文件）
async function cleanupTempUploads(maxAgeMs = 2 * 60 * 60 * 1000) {
  const tempRoot = path.join(STORAGE_ROOT, 'temp');
  try {
    const allTempFiles = await listAllFilesRecursive(tempRoot);
    const now = Date.now();
    let removedCount = 0;
    const failures = new Map();

    for (const filePath of allTempFiles) {
      try {
        const stats = await fs.stat(filePath);
        if (now - stats.mtimeMs > maxAgeMs) {
          await fs.unlink(filePath);
          removedCount += 1;
        }
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        if (!error.code) throw error;
        failures.set(error.code, (failures.get(error.code) || 0) + 1);
      }
    }

    if (failures.size) console.error('部分临时文件清理失败', Object.fromEntries(failures));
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

const timers = new Set();
const jobs = new Set();

function schedule(task, minutes) {
  const timer = setInterval(() => {
    const job = task().catch((error) => console.error('定时清理失败:', error))
      .finally(() => jobs.delete(job));
    jobs.add(job);
  }, minutes * 60000);
  timers.add(timer);
  return timer;
}

function scheduleOrphanFileCleanup(intervalMinutes) {
  if (intervalMinutes === orphanCleanupIntervalMinutes) return;
  clearInterval(orphanCleanupTimer);
  timers.delete(orphanCleanupTimer);
  orphanCleanupTimer = schedule(cleanupAllUsersOrphanFiles, intervalMinutes);
  orphanCleanupIntervalMinutes = intervalMinutes;
}

async function startCleanupSchedulers() {
  await reconcileCollections();
  await cleanupAllUsersExpiredData();
  await cleanupAllUsersOrphanFiles({ graceMs: 0 });
  await cleanupTempUploads();
  schedule(cleanupAllUsersExpiredData, 5);
  scheduleOrphanFileCleanup(getSettings().fileCleanupIntervalMinutes);
  schedule(reconcileCollections, 5);
  schedule(() => request('cleanupSessions'), 30);
  schedule(cleanupTempUploads, 30);
}

async function stopCleanupSchedulers() {
  for (const timer of timers) clearInterval(timer);
  await Promise.all(jobs);
}

module.exports = {
  cleanupAllUsersExpiredData, cleanupOrphanDiskFiles, scheduleOrphanFileCleanup,
  startCleanupSchedulers, stopCleanupSchedulers
};
