const { isMultiUserMode } = require('./users');

function getCurrentMode() {
  return isMultiUserMode() ? 'multi' : 'single';
}

// 仅在 Worker 的账号事务内调用，清除链接时外键同时清除累计用量。
function syncMode(sql) {
  const { saved_mode: previous } = sql.get('SELECT saved_mode FROM metadata WHERE id = 1');
  const mode = sql.get('SELECT 1 FROM users LIMIT 1') ? 'multi' : 'single';
  if (previous && previous !== mode) {
    sql.db.exec('DELETE FROM shares; DELETE FROM collections; DELETE FROM web_sessions;');
  } else {
    checkLinkOwners(sql, mode);
  }
  if (previous !== mode) sql.run('UPDATE metadata SET saved_mode = ? WHERE id = 1', mode);
}

function checkLinkOwners(sql, mode) {
  const invalid = sql.get(`SELECT id FROM (SELECT id, user_id FROM shares UNION ALL SELECT id, user_id FROM collections)
    WHERE (user_id = '@single') != ? OR (user_id != '@single' AND user_id NOT IN (SELECT id FROM users)) LIMIT 1`,
  Number(mode === 'single'));
  if (invalid) throw new Error(`链接归属与运行模式不符，请核对链接 ${invalid.id}`);
}

module.exports = { getCurrentMode, syncMode, checkLinkOwners };
