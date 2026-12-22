const { parentPort } = require('node:worker_threads');
const { openStorage, totals } = require('./migrations/import-json');
const { ownerId } = require('./db/records');
const messages = require('./db/messages');
const links = require('./db/links');
const accounts = require('./db/accounts');
const sessions = require('./db/sessions');
const { hasData, transfer, recoverTransfer } = require('./db/transfer');

let sql;

const reads = {
  groups: messages.groups, groupSummary: messages.groupSummary, page: messages.page,
  favorites: messages.favorites, message: messages.message,
  collections: links.collections, shares: links.shares
};
const writes = {
  createSession: sessions.createSession,
  updateGroups: messages.updateGroups, insert: messages.insert, update: messages.update,
  batch: messages.batch, remove: messages.remove, clear: messages.clear,
  createCollection: links.createCollection, closeCollection: links.closeCollection,
  deleteHistory: links.deleteHistory, createShare: links.createShare,
  deleteShare: (sql, owner, id) => sql.run('DELETE FROM shares WHERE user_id = ? AND id = ?', owner, id)
};
const globalReads = {
  totals, stats: accounts.stats, legacyDataExists: hasData, transfer,
  references: (sql, id) => messages.references(sql, ownerId(id)),
  checkLink: links.checkLink, loadShare: links.loadShare, sharedMessage: links.sharedMessage,
  shareCount: (sql) => sql.get('SELECT count(*) AS n FROM shares WHERE expires_at IS NULL OR expires_at >= ?', Date.now()).n
};
const globalWrites = {
  renewSession: sessions.renewSession, deleteSession: sessions.deleteSession, cleanupSessions: sessions.cleanupSessions,
  createUser: accounts.createUser, updateUser: accounts.updateUser, deleteUser: accounts.deleteUser,
  saveSettings: accounts.saveSettings, expire: messages.expire,
  cleanupLinks: links.cleanupLinks, deliver: links.deliver, viewShare: links.viewShare,
  upgradeShare: (sql, id, hash) => sql.run('UPDATE shares SET password = ? WHERE id = ?', hash, id)
};

function execute(operation, args) {
  if (operation === 'open') {
    sql = openStorage();
    messages.registerFilters(sql.db);
    recoverTransfer(sql);
    const snapshot = accounts.initialize(sql);
    return { ...snapshot, sessions: sessions.loadSessions(sql) };
  }
  if (operation === 'close') {
    sql.db.close();
    return;
  }
  if (Object.hasOwn(globalReads, operation)) return globalReads[operation](sql, ...args);
  if (Object.hasOwn(globalWrites, operation)) return sql.transaction(() => globalWrites[operation](sql, ...args));

  const [userId, ...params] = args;
  const active = userId === null ? !sql.get('SELECT 1 FROM users LIMIT 1') :
    typeof userId === 'string' && sql.get('SELECT 1 FROM users WHERE id = ? AND enabled = 1', userId);
  if (!active) throw Object.assign(new Error('账号不可用或运行模式已变化'), { code: 'ACCOUNT_UNAVAILABLE' });
  const owner = ownerId(userId);
  if (Object.hasOwn(reads, operation)) return reads[operation](sql, owner, ...params);
  if (Object.hasOwn(writes, operation)) return sql.transaction(() => writes[operation](sql, owner, ...params));
  throw new Error(`未知数据库操作 ${operation}`);
}

parentPort.on('message', ({ id, operation, args }) => {
  try {
    const value = execute(operation, args);
    parentPort.postMessage({ id, value });
  } catch (error) {
    // Worker 序列化 Error 时不会保留自定义 code。
    parentPort.postMessage({ id, error, code: error.code });
  } finally {
    if (operation === 'close') parentPort.close();
  }
});
