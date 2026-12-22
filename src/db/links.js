const { BYTES_PER_MIB } = require('../config');
const {
  insertMessage, insertCollection, collectionFromRow, insertShare, shareFromRow, messageFromRow, ownerId
} = require('./records');

const HISTORY_MS = 7 * 24 * 3600000;
const COLLECTIONS = `SELECT c.*, u.file_count, u.total_bytes, u.last_upload_at,
  CASE WHEN c.user_id = '@single' THEN NOT EXISTS (SELECT 1 FROM users)
    ELSE EXISTS (SELECT 1 FROM users WHERE id = c.user_id AND enabled = 1) END AS available,
  (c.group_id IS NULL OR EXISTS (SELECT 1 FROM groups g
    WHERE g.user_id = c.user_id AND g.id = c.group_id)) AS valid_group
  FROM collections c LEFT JOIN collection_usage u ON u.user_id = c.user_id AND u.collection_id = c.id`;

function status(row, now) {
  const fileCount = row.file_count ?? 0;
  const totalBytes = row.total_bytes ?? 0;
  const remainingFiles = row.max_files - fileCount;
  const remainingBytes = row.max_size_mib * BYTES_PER_MIB - totalBytes;
  const usage = { fileCount, totalBytes, remainingFiles, remainingBytes };
  if (row.closed_at) return { ...usage, status: 'closed', endedAt: row.closed_at };
  // 到期前开始、到期后提交的最后一项不能延长历史保留期。
  if ((remainingFiles <= 0 || remainingBytes <= 0) && row.last_upload_at < row.expires_at) {
    return { ...usage, status: 'full', endedAt: row.last_upload_at };
  }
  if (now >= row.expires_at) return { ...usage, status: 'expired', endedAt: row.expires_at };
  return { ...usage, status: 'active', endedAt: null };
}

function ownerView(row, now) {
  const { password, userId, closedAt, ...item } = collectionFromRow(row);
  return { ...item, hasPassword: Boolean(password), url: `/collect/${item.id}`, ...status(row, now) };
}

function collections(sql, owner) {
  const now = Date.now();
  return sql.all(COLLECTIONS + ' WHERE c.user_id = ? ORDER BY c.created_at DESC', owner)
    .map((row) => ownerView(row, now))
    .filter(({ endedAt }) => !endedAt || endedAt > now - HISTORY_MS);
}

function createCollection(sql, owner, record) {
  if (ownerId(record.userId) !== owner) throw new Error('链接归属错误');
  insertCollection(sql, record);
  return ownerView(sql.get(COLLECTIONS + ' WHERE c.id = ?', record.id), Date.now());
}

function checkLink(sql, id, alreadyStarted = false) {
  const row = sql.get(COLLECTIONS + ' WHERE c.id = ?', id);
  if (!row) return { status: 404, error: '链接不存在或已删除' };
  if (!row.available || !row.valid_group || row.closed_at ||
      sql.get("SELECT 1 FROM settings WHERE key='collectionEnabled' AND value_json='false'")) {
    return { status: 410, error: '链接已关闭' };
  }
  const usage = status(row, Date.now());
  if (usage.status === 'expired' && !alreadyStarted) return { status: 410, error: '链接已过期' };
  if (usage.remainingFiles <= 0 || usage.remainingBytes <= 0) return { status: 410, error: '收取额度已满' };
  return { record: collectionFromRow(row), ...usage };
}

function deliver(sql, id, userId, item, size, uploaderName) {
  const link = checkLink(sql, id, true);
  if (link.error) return link;
  if (link.record.userId !== userId) return { status: 410, error: '链接归属已变化' };
  if (size > link.remainingBytes) return { status: 409, error: '剩余容量不足，请减少发送内容' };
  const owner = ownerId(userId);
  const timestamp = Date.now();
  const message = {
    ...item, timestamp, groupId: link.record.groupId, remark: '',
    collectionSource: { id, name: link.record.name, uploaderName }
  };
  insertMessage(sql, owner, message);
  sql.run(`INSERT OR REPLACE INTO collection_usage(user_id, collection_id, file_count, total_bytes, last_upload_at)
    VALUES (?, ?, ?, ?, ?)`, owner, id, link.fileCount + 1, link.totalBytes + size, timestamp);
  sql.run('UPDATE user_state SET last_activity = ? WHERE user_id = ?', timestamp, owner);
  return { message, remainingFiles: link.remainingFiles - 1, remainingBytes: link.remainingBytes - size };
}

function close(sql, row, reason, now) {
  sql.run('UPDATE collections SET closed_at = ?, close_reason = ? WHERE user_id = ? AND id = ?',
    now, reason, row.user_id, row.id);
}

function closeActive(sql, reason, owner, groupId) {
  let where = ' WHERE c.closed_at IS NULL AND c.expires_at > ?';
  const now = Date.now();
  const args = [now];
  if (owner !== undefined) {
    where += ' AND c.user_id = ?';
    args.push(owner);
  }
  if (groupId !== undefined) {
    where += ' AND c.group_id = ?';
    args.push(groupId);
  }
  for (const row of sql.all(COLLECTIONS + where, ...args)) {
    if (status(row, now).status === 'active') close(sql, row, reason, now);
  }
}

function changeHistory(sql, owner, id, deleting) {
  const now = Date.now();
  const row = sql.get(COLLECTIONS + ' WHERE c.user_id = ? AND c.id = ?', owner, id);
  if (!row) return { status: 404, error: '链接不存在' };
  const active = status(row, now).status === 'active';
  if (deleting) {
    if (active) return { status: 409, error: '请先关闭链接' };
    sql.run('DELETE FROM collections WHERE user_id = ? AND id = ?', owner, id);
    return { success: true };
  }
  if (!active) return { status: 409, error: '链接已结束' };
  close(sql, row, 'owner', now);
  return ownerView({ ...row, closed_at: now, close_reason: 'owner' }, now);
}

function cleanupLinks(sql, enabled) {
  const now = Date.now();
  sql.run('DELETE FROM shares WHERE expires_at IS NOT NULL AND expires_at < ?', now);
  for (const row of sql.all(COLLECTIONS)) {
    const { endedAt } = status(row, now);
    if (endedAt && endedAt <= now - HISTORY_MS) {
      sql.run('DELETE FROM collections WHERE id = ?', row.id);
    } else if (!endedAt) {
      if (!enabled) close(sql, row, 'site', now);
      else if (!row.available) close(sql, row, 'account', now);
      else if (!row.valid_group) close(sql, row, 'group', now);
    }
  }
}

function shares(sql, owner) {
  return sql.all(`SELECT id AS shareId, message_id AS messageId, expires_at AS expiresAt,
    created_at AS createdAt, view_count AS viewCount, password FROM shares
    WHERE user_id = ? AND (expires_at IS NULL OR expires_at >= ?) ORDER BY created_at DESC`, owner, Date.now())
    .map(({ password, ...share }) => ({ ...share, hasPassword: Boolean(password) }));
}

function createShare(sql, owner, share) {
  if (owner !== ownerId(share.userId)) throw new Error('分享归属错误');
  if (!sql.get('SELECT 1 FROM messages WHERE user_id = ? AND id = ?', owner, share.messageId)) {
    throw Object.assign(new Error('消息不存在'), { code: 'MESSAGE_NOT_FOUND' });
  }
  insertShare(sql, share);
}

function loadShare(sql, id) {
  return shareFromRow(sql.get('SELECT * FROM shares WHERE id = ?', id));
}

function sharedMessage(sql, id) {
  const share = loadShare(sql, id);
  if (!share || (share.expiresAt && Date.now() > share.expiresAt)) return null;
  const message = messageFromRow(sql.get('SELECT * FROM messages WHERE user_id = ? AND id = ?',
    ownerId(share.userId), share.messageId));
  return { share, message };
}

function viewShare(sql, id) {
  const result = sharedMessage(sql, id);
  if (!result) return null;
  sql.run('UPDATE shares SET view_count = view_count + 1 WHERE id = ?', id);
  result.share.viewCount++;
  return result;
}

module.exports = {
  collections, createCollection, checkLink, deliver, closeActive, cleanupLinks,
  closeCollection: (sql, owner, id) => changeHistory(sql, owner, id, false),
  deleteHistory: (sql, owner, id) => changeHistory(sql, owner, id, true),
  shares, createShare, loadShare, sharedMessage, viewShare
};
