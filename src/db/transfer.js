const fs = require('node:fs');
const path = require('node:path');
const { STORAGE_ROOT, UPLOAD_ROOT } = require('../config');
const { getUserUploadRoot } = require('../storage');
const { storedAttachmentExists } = require('../upload');
const { references } = require('./messages');
const { SINGLE } = require('./records');

const JOURNAL = path.join(STORAGE_ROOT, '.upload-transfer.json');
const COMMITTED = path.join(STORAGE_ROOT, '.upload-transfer.committed.json');

function hasData(sql, owner = SINGLE) {
  return Boolean(sql.get(`SELECT 1 FROM user_state WHERE user_id = ? AND
    (last_activity IS NOT NULL OR EXISTS (SELECT 1 FROM messages WHERE user_id = ?)
      OR EXISTS (SELECT 1 FROM groups WHERE user_id = ?)
      OR EXISTS (SELECT 1 FROM collections WHERE user_id = ?))`, owner, owner, owner, owner));
}

function transfer(sql, id) {
  if (!sql.get('SELECT 1 FROM users WHERE id = ?', id)) throw new Error('转交目标账号不存在');
  if (!hasData(sql)) return { migrated: false };
  const target = getUserUploadRoot(id);
  if (hasData(sql, id) || hasFiles(target)) {
    return { migrated: false, conflict: true };
  }
  const files = [];
  const source = path.resolve(UPLOAD_ROOT);
  for (const ref of references(sql, SINGLE)) {
    if (storedAttachmentExists(source, ref)) files.push(ref);
    else console.warn('转交时附件已缺失，保留消息和引用', ref);
  }
  // 只复制消息实际引用的文件。保留挂载点，直到 SQL 提交后才删除原件。
  if (fs.existsSync(JOURNAL) || fs.existsSync(COMMITTED)) throw new Error('存在未完成的转交，请核对并重启服务');
  fs.writeFileSync(JOURNAL + '.tmp', JSON.stringify({ id, source, files }), { mode: 0o600, flush: true });
  fs.renameSync(JOURNAL + '.tmp', JOURNAL);
  try {
    for (const ref of files) {
      const from = path.join(source, ref);
      const to = path.join(target, ref);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      if (fs.statSync(from).size !== fs.statSync(to).size) throw new Error('附件转交校验失败');
    }
    sql.transaction(() => {
      sql.run(`INSERT INTO groups SELECT ?, id, name, sort_order, never_expire
        FROM groups WHERE user_id = ?`, id, SINGLE);
      sql.run('UPDATE messages SET user_id = ? WHERE user_id = ?', id, SINGLE);
      sql.run(`UPDATE user_state SET last_activity = (SELECT last_activity FROM user_state
        WHERE user_id = ?) WHERE user_id = ?`, SINGLE, id);
      sql.run('DELETE FROM groups WHERE user_id = ?', SINGLE);
      sql.run('UPDATE user_state SET last_activity = NULL WHERE user_id = ?', SINGLE);
    });
  } catch (error) {
    recoverTransfer(sql);
    throw error;
  }
  try {
    recoverTransfer(sql);
  } catch (error) {
    console.error('单用户数据已转交，源文件清理失败，请核对挂载和权限后重启:', error);
    return { migrated: true, cleanupPending: true };
  }
  return { migrated: true };
}

function recoverTransfer(sql) {
  const marked = fs.existsSync(COMMITTED);
  if (!marked && !fs.existsSync(JOURNAL)) return;
  const { id, source, files } = JSON.parse(fs.readFileSync(marked ? COMMITTED : JOURNAL, 'utf8'));
  if (source !== path.resolve(UPLOAD_ROOT)) throw new Error('转交未完成，请恢复原 UPLOAD_ROOT 挂载');
  // 仅在提交与标记之间中断时通过归属判断。清理期间单用户区可能已重新写入。
  const committed = marked || !hasData(sql);
  if (committed && !marked) fs.renameSync(JOURNAL, COMMITTED);
  const target = getUserUploadRoot(id);
  for (const ref of files) {
    const from = path.resolve(source, ref);
    const to = path.resolve(target, ref);
    if (!from.startsWith(source + path.sep) || !to.startsWith(path.resolve(target) + path.sep) ||
        !fs.statSync(committed ? to : from).isFile()) throw new Error('请核对未完成转交的附件');
    fs.rmSync(committed ? from : to, { force: true });
  }
  fs.unlinkSync(committed ? COMMITTED : JOURNAL);
}

function hasFiles(dir) {
  if (!fs.existsSync(dir)) return false;
  return fs.readdirSync(dir, { withFileTypes: true }).some((entry) =>
    !entry.isDirectory() || hasFiles(path.join(dir, entry.name)));
}

module.exports = { hasData, transfer, recoverTransfer };
