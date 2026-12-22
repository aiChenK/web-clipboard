const { insertMessage, messageFromRow, groups, writeGroups, externalId } = require('./records');
const { closeActive } = require('./links');
const { getMessageFileRefs } = require('../upload');

function registerFilters(db) {
  db.function('is_video', (raw) => {
    const { mimeType, name } = JSON.parse(raw);
    return Number(mimeType?.toLowerCase().startsWith('video/') ||
      /\.(mp4|mov|webm|mkv|avi|m4v|flv|wmv)$/i.test(name || ''));
  });
  db.function('has_keyword', (keyword, type, content, remark, name, uploader) => {
    const text = type === 'text' ? content : JSON.parse(content)?.name;
    return Number([text, remark, name, uploader].some((item) =>
      typeof item === 'string' && item.toLowerCase().includes(keyword)));
  });
}

function requireGroup(sql, owner, groupId) {
  if (groupId != null && !sql.get('SELECT 1 FROM groups WHERE user_id = ? AND id = ?', owner, groupId)) {
    throw Object.assign(new Error('分组不存在'), { code: 'GROUP_NOT_FOUND' });
  }
}

function filters(sql, owner, options) {
  const { groupId, category, keyword, source, collectionId, excludeFavorites } = options;
  let where = 'user_id = ?';
  const args = [owner];
  if (groupId !== undefined) {
    requireGroup(sql, owner, groupId);
    where += ' AND group_id IS ?';
    args.push(groupId);
  }
  if (options.onlyFavorites) where += ' AND favorite = 1';
  else if (excludeFavorites) where += ' AND favorite = 0';
  if (source === 'self') where += ' AND collection_id IS NULL';
  if (source === 'collection') where += ' AND collection_id IS NOT NULL';
  if (collectionId) {
    where += ' AND collection_id = ?';
    args.push(collectionId);
  }
  if (category === 'text' || category === 'image') {
    where += ' AND type = ?';
    args.push(category);
  } else if (category === 'video' || category === 'file') {
    where += " AND CASE WHEN type = 'file' THEN is_video(content) END = ?";
    args.push(Number(category === 'video'));
  }
  if (keyword) {
    where += ' AND has_keyword(?, type, content, remark, collection_name, uploader_name)';
    args.push(keyword.toLowerCase());
  }
  return { where, args };
}

function counts(sql, owner, items = groups(sql, owner)) {
  const byGroup = Object.fromEntries(items.map(({ id }) => [id, 0]));
  const rows = sql.all(`SELECT group_id, count(*) AS total FROM messages
    WHERE user_id = ? GROUP BY group_id`, owner);
  let messages = 0;
  for (const row of rows) {
    messages += row.total;
    if (row.group_id !== null) byGroup[row.group_id] = row.total;
  }
  const { favorites } = sql.get('SELECT count(*) AS favorites FROM messages WHERE user_id = ? AND favorite = 1', owner);
  return { messages, favorites, groups: byGroup };
}

function summary(sql, owner, groupId) {
  const all = counts(sql, owner);
  if (groupId === undefined) return { counts: all, totalMessages: all.messages, totalFavorites: all.favorites };
  const scope = sql.get(`SELECT count(*) AS totalMessages, coalesce(sum(favorite), 0) AS totalFavorites
    FROM messages WHERE user_id = ? AND group_id IS ?`, owner, groupId);
  return { counts: all, ...scope };
}

function page(sql, owner, options) {
  const { before, beforeId, resumeId, limit, groupId, sync } = options;
  let { where, args } = filters(sql, owner, options);
  const stats = sync ? {} : summary(sql, owner, groupId);
  const total = where === 'user_id = ?' && !sync ? stats.counts.messages :
    sql.get(`SELECT count(*) AS total FROM messages WHERE ${where}`, ...args).total;
  // 游标消息移组后仍可定位。已删除时从上页多查的第一条未读消息继续。
  const locate = (id) => id && sql.get('SELECT seq FROM messages WHERE user_id = ? AND id = ?', owner, id);
  const cursor = locate(beforeId);
  const resume = !cursor && locate(resumeId);
  if (cursor) {
    where += ' AND seq < ?';
    args.push(cursor.seq);
  } else if (resume) {
    where += ' AND seq <= ?';
    args.push(resume.seq);
  } else if (Number.isFinite(before)) {
    // 旧客户端或两个定位点均被删除时重读同毫秒边界，客户端按 ID 去重。
    where += ' AND timestamp <= ?';
    args.push(before);
  }
  const rows = sql.all(`SELECT * FROM messages WHERE ${where} ORDER BY seq DESC LIMIT ?`, ...args, limit + 1);
  const hasMore = rows.length > limit;
  const nextId = hasMore ? rows.pop().id : null;
  return { ...stats, messages: rows.reverse().map(messageFromRow), hasMore, nextId, total };
}

function favorites(sql, owner, options) {
  const { where, args } = filters(sql, owner, options);
  const rows = sql.all(`SELECT * FROM messages WHERE ${where} AND favorite = 1 ORDER BY seq`, ...args);
  const { counts, totalFavorites } = summary(sql, owner, options.groupId);
  return { messages: rows.map(messageFromRow), counts, totalFavorites };
}

function message(sql, owner, id) {
  return messageFromRow(sql.get('SELECT * FROM messages WHERE user_id = ? AND id = ?', owner, id));
}

function touch(sql, owner, time = Date.now()) {
  sql.run('UPDATE user_state SET last_activity = ? WHERE user_id = ?', time, owner);
}

function insert(sql, owner, item) {
  requireGroup(sql, owner, item.groupId);
  insertMessage(sql, owner, item);
  touch(sql, owner, item.timestamp);
}

function update(sql, owner, id, field, value) {
  if (field === 'groupId') requireGroup(sql, owner, value);
  const column = { groupId: 'group_id', favorite: 'favorite', remark: 'remark' }[field];
  const row = sql.get(`UPDATE messages SET ${column} = ? WHERE user_id = ? AND id = ? RETURNING *`,
    field === 'favorite' ? Number(value) : value, owner, id);
  if (row && field === 'remark') touch(sql, owner);
  return messageFromRow(row);
}

function batch(sql, owner, action, ids, groupId) {
  if (action === 'move' && groupId !== null && (typeof groupId !== 'string' ||
      !sql.get('SELECT 1 FROM groups WHERE user_id = ? AND id = ?', owner, groupId))) {
    return { status: 400, error: '请选择有效分组或未分组' };
  }
  const selected = JSON.stringify(ids);
  const scope = 'user_id = ? AND id IN (SELECT value FROM json_each(?))';
  const { total } = sql.get(`SELECT count(*) AS total FROM messages WHERE ${scope}`, owner, selected);
  if (total !== ids.length) return { status: 409, error: '所选消息已变化，请刷新后重试' };
  if (action === 'delete') {
    const removed = removeWhere(sql, scope, owner, selected);
    touch(sql, owner);
    return { ids, removed };
  }
  const column = action === 'move' ? 'group_id' : 'favorite';
  const value = action === 'move' ? groupId : Number(action === 'favorite');
  const rows = sql.all(`UPDATE messages SET ${column} = ? WHERE ${scope}
    AND ${column} IS NOT ? RETURNING *`, value, owner, selected, value);
  return { messages: rows.map(messageFromRow) };
}

// 删除只带回附件元数据，清空大量文本时无需将正文发给主线程。
function removeWhere(sql, where, ...args) {
  return sql.all(`DELETE FROM messages WHERE ${where}
    RETURNING id, user_id, type, CASE WHEN type != 'text' THEN content END AS attachment`, ...args)
    .map((row) => ({ id: row.id, userId: externalId(row.user_id), type: row.type,
      content: row.attachment && JSON.parse(row.attachment) }));
}

function remove(sql, owner, id) {
  const [removed] = removeWhere(sql, 'user_id = ? AND id = ?', owner, id);
  if (removed) touch(sql, owner);
  return removed;
}

function clear(sql, owner, groupId) {
  const { where, args } = filters(sql, owner, { groupId });
  const { favoriteCount } = sql.get(`SELECT count(*) AS favoriteCount FROM messages
    WHERE ${where} AND favorite = 1`, ...args);
  const removed = removeWhere(sql, where + ' AND favorite = 0', ...args);
  touch(sql, owner);
  return { favoriteCount, removed };
}

function expire(sql, cutoff) {
  return removeWhere(sql, `seq IN (
    SELECT m.seq FROM messages m LEFT JOIN groups g ON g.user_id = m.user_id AND g.id = m.group_id
    WHERE m.favorite = 0 AND m.timestamp < ? AND coalesce(g.never_expire, 0) = 0
    AND CASE WHEN m.user_id = '@single' THEN NOT EXISTS (SELECT 1 FROM users)
      ELSE EXISTS (SELECT 1 FROM users WHERE id = m.user_id) END
    ORDER BY m.timestamp LIMIT 500)`, cutoff);
}

function references(sql, owner) {
  const refs = new Set();
  for (const row of sql.iterate("SELECT type, content FROM messages WHERE user_id = ? AND type != 'text'", owner)) {
    const item = { type: row.type, content: JSON.parse(row.content) };
    for (const ref of getMessageFileRefs(item)) refs.add(ref);
  }
  return refs;
}

function groupSummary(sql, owner) {
  const items = groups(sql, owner);
  return { groups: items, counts: counts(sql, owner, items) };
}

function updateGroups(sql, owner, items, removedId) {
  if (removedId) {
    sql.run('UPDATE messages SET group_id = NULL WHERE user_id = ? AND group_id = ?', owner, removedId);
    closeActive(sql, 'group', owner, removedId);
    sql.run('DELETE FROM groups WHERE user_id = ? AND id = ?', owner, removedId);
  }
  writeGroups(sql, owner, items);
  return counts(sql, owner, items);
}

module.exports = {
  registerFilters, groups, groupSummary, updateGroups, page, favorites, message,
  insert, update, batch, clear, remove, expire, references
};
