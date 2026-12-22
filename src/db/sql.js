const { DatabaseSync } = require('node:sqlite');

function connect(filename) {
  const db = new DatabaseSync(filename);
  const statements = new Map();
  function statement(sql) {
    if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
    return statements.get(sql);
  }
  return {
    db,
    get: (sql, ...args) => statement(sql).get(...args),
    all: (sql, ...args) => statement(sql).all(...args),
    run: (sql, ...args) => statement(sql).run(...args),
    iterate: (sql, ...args) => statement(sql).iterate(...args),
    transaction(run) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = run();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}

function checkSchema(sql) {
  const { user_version: version } = sql.get('PRAGMA user_version');
  if (version !== 1) throw new Error(`不支持的数据库版本 ${version}，请核对程序版本或恢复一致备份`);
  const metadata = sql.get('SELECT users_initialized FROM metadata WHERE id = 1');
  if (!metadata || (!metadata.users_initialized && sql.get('SELECT 1 FROM users LIMIT 1'))) {
    throw new Error('数据库账号初始化状态异常，请从一致备份恢复');
  }
  return metadata;
}

function checkIntegrity(sql) {
  const rows = sql.all('PRAGMA integrity_check');
  if (rows.length !== 1 || rows[0].integrity_check !== 'ok' || sql.get('PRAGMA foreign_key_check')) {
    throw new Error('SQLite 完整性或外键校验失败，请检查备份');
  }
}

module.exports = { connect, checkSchema, checkIntegrity };
