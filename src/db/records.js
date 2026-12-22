const SINGLE = '@single';

function ownerId(userId) {
  return userId === null ? SINGLE : userId;
}

function externalId(owner) {
  return owner === SINGLE ? null : owner;
}

function readUsers(sql) {
  return sql.all(`SELECT id, display_name AS displayName, salt, hash, enabled,
    created_at AS createdAt, updated_at AS updatedAt FROM users ORDER BY rowid`)
    .map((user) => ({ ...user, enabled: Boolean(user.enabled) }));
}

function addUser(sql, user) {
  sql.run('INSERT OR IGNORE INTO user_state(user_id) VALUES (?)', user.id);
  sql.run(`INSERT INTO users(id, display_name, salt, hash, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, user.id, user.displayName, user.salt, user.hash,
  Number(user.enabled), user.createdAt, user.updatedAt);
}

function readSettings(sql) {
  return Object.fromEntries(sql.all('SELECT key, value_json FROM settings')
    .map(({ key, value_json }) => [key, JSON.parse(value_json)]));
}

function writeSettings(sql, overrides) {
  for (const [key, value] of Object.entries(overrides)) {
    sql.run('INSERT OR REPLACE INTO settings(key, value_json) VALUES (?, ?)', key, JSON.stringify(value));
  }
}

function groups(sql, owner) {
  return sql.all(`SELECT id, name, never_expire FROM groups
    WHERE user_id = ? ORDER BY sort_order`, owner)
    .map(({ id, name, never_expire }) => ({ id, name, neverExpire: Boolean(never_expire) }));
}

function writeGroups(sql, owner, items) {
  items.forEach(({ id, name, neverExpire }, index) => {
    sql.run(`INSERT INTO groups(user_id, id, name, sort_order, never_expire) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, id) DO UPDATE SET name=excluded.name,
      sort_order=excluded.sort_order, never_expire=excluded.never_expire`,
    owner, id, name, index, Number(neverExpire));
  });
}

function insertMessage(sql, owner, message) {
  const { id, type, content, remark = '', favorite = false, groupId, timestamp, collectionSource } = message;
  sql.run(`INSERT INTO messages(user_id, id, type, content, remark, favorite, group_id, timestamp,
    collection_id, collection_name, uploader_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  owner, id, type, type === 'text' ? content : JSON.stringify(content), remark, Number(favorite),
  groupId, timestamp, collectionSource?.id ?? null, collectionSource?.name ?? null,
  collectionSource?.uploaderName ?? null);
}

function messageFromRow(row) {
  if (!row) return null;
  const message = {
    id: row.id, type: row.type,
    content: row.type === 'text' ? row.content : JSON.parse(row.content),
    remark: row.remark, favorite: Boolean(row.favorite), groupId: row.group_id, timestamp: row.timestamp
  };
  if (row.collection_id !== null) {
    message.collectionSource = { id: row.collection_id, name: row.collection_name, uploaderName: row.uploader_name };
  }
  return message;
}

function insertShare(sql, share) {
  sql.run(`INSERT INTO shares(id, user_id, message_id, password, created_by, created_at, expires_at, view_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, share.shareId, ownerId(share.userId), share.messageId,
  share.password, share.createdBy, share.createdAt, share.expiresAt, share.viewCount);
}

function shareFromRow(row) {
  if (!row) return null;
  return {
    shareId: row.id, userId: externalId(row.user_id), messageId: row.message_id,
    password: row.password, createdBy: row.created_by, createdAt: row.created_at,
    expiresAt: row.expires_at, viewCount: row.view_count
  };
}

function insertCollection(sql, record) {
  sql.run(`INSERT INTO collections(id, user_id, group_id, name, description, password,
    created_at, expires_at, expires_hours, max_files, max_size_mib, closed_at, close_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, record.id, ownerId(record.userId),
  record.groupId, record.name, record.description, record.password && JSON.stringify(record.password),
  record.createdAt, record.expiresAt, record.expiresHours, record.maxFiles, record.maxSizeMiB,
  record.closedAt, record.closeReason);
}

function collectionFromRow(row) {
  if (!row) return null;
  return {
    id: row.id, userId: externalId(row.user_id), groupId: row.group_id, name: row.name,
    description: row.description, password: row.password && JSON.parse(row.password),
    createdAt: row.created_at, expiresAt: row.expires_at, expiresHours: row.expires_hours,
    maxFiles: row.max_files, maxSizeMiB: row.max_size_mib, closedAt: row.closed_at,
    closeReason: row.close_reason
  };
}

function readState(sql, owner) {
  const usage = sql.all(`SELECT collection_id, file_count AS fileCount, total_bytes AS totalBytes,
    last_upload_at AS lastUploadAt FROM collection_usage WHERE user_id = ?`, owner);
  return {
    groups: groups(sql, owner),
    messages: sql.all('SELECT * FROM messages WHERE user_id = ? ORDER BY seq', owner).map(messageFromRow),
    collectionUsage: Object.fromEntries(usage.map(({ collection_id, ...value }) => [collection_id, value])),
    lastActivity: sql.get('SELECT last_activity FROM user_state WHERE user_id = ?', owner).last_activity
  };
}

module.exports = {
  SINGLE, ownerId, externalId, readUsers, addUser, readSettings, writeSettings, groups, writeGroups,
  insertMessage, messageFromRow, insertShare, shareFromRow, insertCollection, collectionFromRow, readState
};
