const { ACCESS_PASSWORDS } = require('../config');
const { normalizeUserId, isValidUserId, hashPassword } = require('../users');
const { addUser, readUsers, readSettings, writeSettings } = require('./records');
const { syncMode } = require('../mode');
const { closeActive } = require('./links');
const { parseSettings } = require('../settings');
const { checkSchema } = require('./sql');

function seedUsers(now) {
  if (!ACCESS_PASSWORDS) return [];
  const ids = new Set();
  const entries = ACCESS_PASSWORDS.split(',').map((entry) => entry.trim()).filter(Boolean);
  return entries.map((entry, index) => {
    const separator = entry.indexOf(':');
    const id = normalizeUserId(entry.slice(0, separator));
    const password = entry.slice(separator + 1).trim();
    if (separator < 1 || !isValidUserId(id) || !password || ids.has(id)) {
      throw new Error(`ACCESS_PASSWORDS 第 ${index + 1} 项格式错误、口令为空或用户名重复`);
    }
    ids.add(id);
    return { id, displayName: '', enabled: true, createdAt: now, updatedAt: now, ...hashPassword(password) };
  });
}

function initialize(sql) {
  const { users_initialized: initialized } = checkSchema(sql);
  const settings = readSettings(sql);
  parseSettings(settings);
  const seeds = initialized ? [] : seedUsers(Date.now());
  sql.transaction(() => {
    for (const user of seeds) addUser(sql, user);
    if (seeds.length) sql.run('UPDATE metadata SET users_initialized = 1 WHERE id = 1');
    syncMode(sql);
  });
  return { users: readUsers(sql), settings };
}

function createUser(sql, user) {
  addUser(sql, user);
  sql.run('UPDATE metadata SET users_initialized = 1 WHERE id = 1');
  syncMode(sql);
}

function updateUser(sql, user) {
  sql.run('UPDATE users SET display_name=?, salt=?, hash=?, enabled=?, updated_at=? WHERE id=?',
    user.displayName, user.salt, user.hash, Number(user.enabled), user.updatedAt, user.id);
  if (!user.enabled) closeActive(sql, 'account', user.id);
}

function deleteUser(sql, id, purge) {
  const { changes } = sql.run('DELETE FROM shares WHERE user_id = ?', id);
  sql.run('DELETE FROM collections WHERE user_id = ?', id);
  sql.run('DELETE FROM users WHERE id = ?', id);
  if (purge) {
    sql.run('DELETE FROM messages WHERE user_id = ?', id);
    sql.run('DELETE FROM groups WHERE user_id = ?', id);
    sql.run('DELETE FROM user_state WHERE user_id = ?', id);
  }
  syncMode(sql);
  return changes;
}

function saveSettings(sql, overrides) {
  writeSettings(sql, overrides);
  if (overrides.collectionEnabled === false) closeActive(sql, 'site');
}

function stats(sql, owner) {
  return sql.get(`SELECT last_activity AS lastActivity,
    (SELECT count(*) FROM messages WHERE user_id = s.user_id) AS messageCount,
    (SELECT count(*) FROM messages WHERE user_id = s.user_id AND favorite = 1) AS favoriteCount
    FROM user_state s WHERE user_id = ?`, owner);
}

module.exports = { seedUsers, initialize, createUser, updateUser, deleteUser, saveSettings, stats };
