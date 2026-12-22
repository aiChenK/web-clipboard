const { PORT, MIGRATE_DEFAULT_USER, DATABASE_FILE } = require('./src/config');
const { getSettings, loadSettings } = require('./src/settings');
const { openDatabase, closeDatabase, request } = require('./src/database');
const { migrateLegacyData } = require('./src/storage');
const { startCleanupSchedulers, stopCleanupSchedulers } = require('./src/cleanup');
const { createApp } = require('./src/app');
const { loadUsers, isMultiUserMode, getUserCount, normalizeUserId } = require('./src/users');
const { loadSessions } = require('./src/sessions');

async function start() {
  const { users, settings, sessions } = await openDatabase((error) => {
    console.error('数据库 Worker 意外退出，服务终止:', error);
    process.exit(1);
  });
  loadSettings(settings);
  loadUsers(users);
  loadSessions(sessions);

  if (isMultiUserMode()) {
    const target = normalizeUserId(MIGRATE_DEFAULT_USER);
    if (target) {
      await migrateLegacyData(target);
    } else if (await request('legacyDataExists')) {
      console.warn('存在独立的单用户历史，需转交时请指定 MIGRATE_DEFAULT_USER');
    }
  }

  await startCleanupSchedulers();
  console.log('启动清理后', await request('totals'));
  const { server, io } = createApp();
  server.listen(PORT, () => {
    console.log(`服务器运行在 http://localhost:${PORT}`);
    console.log(`运行模式: ${isMultiUserMode() ? '多用户' : '单用户'}，账号数: ${getUserCount()}`);
    console.log(`数据库: ${DATABASE_FILE}，SQLite ${process.versions.sqlite}`);
    console.log(`密码保护: ${isMultiUserMode() || process.env.ACCESS_PASSWORD ? '已启用' : '未启用（无密码模式）'}`);
    console.log(`数据过期时间: ${getSettings().expireHours} 小时`);
    console.log(`孤儿文件清理间隔: ${getSettings().fileCleanupIntervalMinutes} 分钟`);
  });

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    // Socket.IO 关闭底层 HTTP 服务，等待在途请求结束后再释放数据库。
    await io.close().finally(stopCleanupSchedulers).finally(closeDatabase);
  }
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((error) => {
  console.error('服务启动失败:', error);
  process.exit(1);
});
