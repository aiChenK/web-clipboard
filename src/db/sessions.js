const { externalId } = require('./records');

function loadSessions(sql) {
  cleanupSessions(sql);
  return sql.all(`SELECT id_hash AS id, user_id AS userId, token, expires_at AS expiresAt, rolling
    FROM web_sessions`);
}

function createSession(sql, owner, { id, token, expiresAt, rolling }, previousId) {
  if (previousId) deleteSession(sql, previousId);
  sql.run(`INSERT INTO web_sessions(id_hash, user_id, token, expires_at, rolling)
    VALUES (?, ?, ?, ?, ?)`, id, externalId(owner), token, expiresAt, Number(rolling));
}

function renewSession(sql, id, expiresAt) {
  return sql.run(`UPDATE web_sessions SET expires_at = ?
    WHERE id_hash = ? AND expires_at > ?`, expiresAt, id, Date.now()).changes;
}

function deleteSession(sql, id) {
  sql.run('DELETE FROM web_sessions WHERE id_hash = ?', id);
}

function cleanupSessions(sql) {
  sql.run('DELETE FROM web_sessions WHERE expires_at <= ?', Date.now());
}

module.exports = { loadSessions, createSession, renewSession, deleteSession, cleanupSessions };
