const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { STORAGE_ROOT, USERS_FILE, USERS_DATA_ROOT, UPLOAD_ROOT, DATABASE_FILE } = require('../config');
const { isValidUserId } = require('../users');
const { importSharePassword } = require('../share');
const { parseSettings } = require('../settings');
const { checkLinkOwners } = require('../mode');
const { seedUsers } = require('../db/accounts');
const { connect, checkSchema, checkIntegrity } = require('../db/sql');
const {
  ownerId, addUser, readUsers, writeSettings, readSettings, writeGroups,
  insertMessage, insertShare, insertCollection, shareFromRow, collectionFromRow, readState
} = require('../db/records');
const legacy = require('./legacy');

const BACKUPS = path.join(STORAGE_ROOT, 'backups', 'json-v1');
const MARKER = path.join(STORAGE_ROOT, '.storage-format');
const TEMP = DATABASE_FILE + '.migrating';
const PENDING = TEMP + '.json';

function exists(file) {
  return Boolean(fs.statSync(file, { throwIfNoEntry: false }));
}

function entries(dir) {
  if (!exists(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
}

function directories() {
  const names = new Map();
  for (const entry of entries(USERS_DATA_ROOT)) {
    if (!entry.isDirectory()) {
      if (entry.isSymbolicLink()) throw new Error(`请先核对用户目录符号链接 ${entry.name}`);
      continue;
    }
    const id = entry.name.toLowerCase();
    legacy.check(isValidUserId(id), path.join(USERS_DATA_ROOT, entry.name));
    if (names.has(id)) throw new Error(`用户目录冲突 ${names.get(id)} / ${entry.name}`);
    names.set(id, entry.name);
  }
  return names;
}

function digest(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function scan() {
  const inputs = [];
  function add(kind, file, backup, extra = {}) {
    const source = path.resolve(file);
    const info = fs.statSync(source, { throwIfNoEntry: false });
    if (!info && fs.lstatSync(source, { throwIfNoEntry: false })) throw new Error(`无法读取 ${source}`);
    inputs.push({ kind, source, backup, ...extra,
      size: info?.size ?? null, sha256: info ? digest(source) : null });
  }
  add('users', USERS_FILE, 'accounts/users.json');
  add('settings', path.join(STORAGE_ROOT, 'settings.json'), 'settings.json');
  add('mode', path.join(STORAGE_ROOT, '.mode'), '.mode');
  add('state', path.join(STORAGE_ROOT, 'messages.json'), 'messages.json',
    { owner: null, uploadRoot: path.resolve(UPLOAD_ROOT) });
  for (const [owner, name] of directories()) {
    const dir = path.join(USERS_DATA_ROOT, name);
    add('state', path.join(dir, 'messages.json'), `users/${name}/messages.json`,
      { owner, uploadRoot: path.resolve(dir, 'uploads') });
  }
  for (const kind of ['shares', 'collections']) {
    const dir = path.join(STORAGE_ROOT, kind);
    for (const entry of entries(dir)) {
      if (entry.name.endsWith('.json')) add(kind, path.join(dir, entry.name), `${kind}/${entry.name}`);
    }
  }
  return inputs;
}

function writeJson(file, value) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600, flush: true });
  fs.renameSync(file + '.tmp', file);
}

function json(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    // JSON.parse 可能在错误消息中附带凭据片段。
    throw new Error(`JSON 格式无效，请核对 ${file}`);
  }
}

function backup(inputs) {
  const pending = exists(PENDING) ? json(PENDING) : null;
  if (pending) legacy.check(typeof pending.batch === 'string' && /^[a-f0-9-]{36}$/.test(pending.batch), PENDING);
  if (pending && !isDeepStrictEqual(pending.inputs, inputs)) {
    throw new Error(`中断后原始输入已变化，请核对 ${PENDING} 和备份后恢复原始输入`);
  }
  const batch = pending?.batch ?? randomUUID();
  const dir = path.join(BACKUPS, batch);
  const files = inputs.filter((file) => file.size !== null);
  const missing = files.filter((file) => {
    const target = path.join(dir, file.backup);
    if (!exists(target)) return true;
    legacy.check(digest(target) === file.sha256, file.source);
    return false;
  });
  // 输入与已有备份核对通过后，临时库会从头构建，先释放其占用。
  if (pending) {
    fs.rmSync(TEMP + '-journal', { force: true });
    fs.rmSync(TEMP, { force: true });
    for (const file of missing) fs.rmSync(path.join(dir, file.backup + '.tmp'), { force: true });
  }
  const bytes = (items) => items.reduce((sum, file) => sum + file.size, 0);
  const { bavail, bsize } = fs.statfsSync(STORAGE_ROOT);
  if (bavail * bsize < bytes(files) + bytes(missing) + 65536) throw new Error('备份和迁移可用空间不足');
  if (!pending) writeJson(PENDING, { batch, inputs });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const entry of missing) {
    const target = path.join(dir, entry.backup);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target + '.tmp', fs.readFileSync(entry.source), { mode: 0o600, flush: true });
    fs.renameSync(target + '.tmp', target);
    legacy.check(digest(target) === entry.sha256, entry.source);
  }
  writeJson(path.join(dir, 'manifest.json'), { inputs, verified: false });
  return dir;
}

function importData(sql, dir, inputs) {
  const now = Date.now();
  const files = inputs.filter((entry) => entry.size !== null);
  const read = (entry) => json(path.join(dir, entry.backup));
  const usersFile = files.find((entry) => entry.kind === 'users');
  const config = files.find((entry) => entry.kind === 'settings');
  const modeFile = files.find((entry) => entry.kind === 'mode');
  const mode = modeFile && fs.readFileSync(path.join(dir, '.mode'), 'utf8').trim() || null;
  legacy.check([null, 'single', 'multi'].includes(mode), '.mode');
  // 1.8 之前的多用户卷没有账号表，必须由部署者与挂载缺失的情况显式区分。
  const legacyMulti = mode === 'multi' && !usersFile;
  if (legacyMulti && process.env.IMPORT_PRE_1_8_USERS !== '1') {
    throw new Error('缺少多用户账号表，请核对 USERS_FILE 挂载和备份。仅从 1.8 之前升级时可设置 IMPORT_PRE_1_8_USERS=1');
  }
  const users = usersFile ? legacy.accounts(read(usersFile), now, usersFile.source) : seedUsers(now);
  if (legacyMulti && !users.length) throw new Error('导入旧版多用户账号需要原 ACCESS_PASSWORDS');
  const initialized = Number(Boolean(usersFile || users.length));
  const settings = config ? legacy.settings(read(config), config.source) : {};
  if (usersFile) usersFile.counts = { users: users.length };
  if (config) config.counts = { settings: Object.keys(settings).length };
  sql.transaction(() => {
    sql.run('INSERT INTO metadata VALUES (1, ?, ?)', initialized, mode);
    for (const entry of inputs.filter((file) => file.kind === 'state')) {
      sql.run('INSERT INTO user_state(user_id) VALUES (?)', ownerId(entry.owner));
    }
    for (const user of users) addUser(sql, user);
    writeSettings(sql, settings);
  });
  legacy.check(isDeepStrictEqual(users, readUsers(sql)), USERS_FILE);
  const saved = readSettings(sql);
  legacy.check(isDeepStrictEqual(saved, settings) && isDeepStrictEqual(parseSettings(settings), parseSettings(saved)), 'settings.json');
  const meta = sql.get('SELECT * FROM metadata');
  legacy.check(meta.users_initialized === initialized && meta.saved_mode === mode, 'metadata');

  // 先导入收件记录，随后每次只解码一个用户的消息及用量。
  importBatches(sql, files.filter((file) => file.kind === 'collections'), (entry) => {
    const record = legacy.link(read(entry), entry);
    legacy.check(sql.get('SELECT 1 FROM user_state WHERE user_id = ?', ownerId(record.userId)), entry.source);
    insertCollection(sql, record);
    legacy.check(isDeepStrictEqual(record, collectionFromRow(sql.get('SELECT * FROM collections WHERE id=?', record.id))), entry.source);
    entry.counts = { collections: 1 };
  });
  for (const entry of files.filter((file) => file.kind === 'state')) {
    const state = legacy.state(read(entry), entry, now);
    const owner = ownerId(entry.owner);
    sql.transaction(() => {
      sql.run('UPDATE user_state SET last_activity = ? WHERE user_id = ?', state.lastActivity, owner);
      writeGroups(sql, owner, state.groups);
      for (const [id, usage] of Object.entries(state.collectionUsage)) {
        legacy.check(sql.get('SELECT 1 FROM collections WHERE user_id = ? AND id = ?', owner, id),
          `${entry.source} collectionUsage[${id}]`);
        sql.run('INSERT INTO collection_usage VALUES (?, ?, ?, ?, ?)', owner, id,
          usage.fileCount, usage.totalBytes, usage.lastUploadAt);
      }
    });
    importBatches(sql, state.messages, (item) => insertMessage(sql, owner, item));
    legacy.check(isDeepStrictEqual(readState(sql, owner), state), entry.source);
    if (entry.ungrouped || entry.missingFiles.length) {
      console.warn(`${entry.source} 转未分组 ${entry.ungrouped} 条，缺失附件 ${entry.missingFiles.length} 个，详见迁移清单`);
    }
  }
  importBatches(sql, files.filter((file) => file.kind === 'shares'), (entry) => {
    const record = legacy.link(read(entry), entry);
    record.password = importSharePassword(record.password);
    legacy.check(sql.get('SELECT 1 FROM messages WHERE user_id=? AND id=?', ownerId(record.userId), record.messageId), entry.source);
    insertShare(sql, record);
    legacy.check(isDeepStrictEqual(record, shareFromRow(sql.get('SELECT * FROM shares WHERE id=?', record.shareId))), entry.source);
    entry.counts = { shares: 1 };
  });
  const current = users.length ? 'multi' : 'single';
  if (!mode || mode === current) checkLinkOwners(sql, current);
}

function importBatches(sql, entries, insert) {
  const batchSize = 1000;
  for (let offset = 0; offset < entries.length; offset += batchSize) {
    sql.transaction(() => {
      for (const entry of entries.slice(offset, offset + batchSize)) insert(entry);
    });
  }
}

function totals(sql) {
  return { ...sql.get(`SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM messages) AS messages,
    (SELECT count(*) FROM groups) AS groups, (SELECT count(*) FROM collections) AS collections,
    (SELECT count(*) FROM shares) AS shares, (SELECT count(*) FROM collection_usage) AS usage`) };
}

function migrate() {
  if (exists(MARKER) || exists(DATABASE_FILE + '-wal') || exists(DATABASE_FILE + '-shm') ||
      (!exists(PENDING) && (exists(TEMP) || entries(BACKUPS).length))) {
    throw new Error('正式库丢失或迁移状态不明，请从一致备份恢复 clipboard.db、.storage-format 及附件');
  }
  const inputs = scan();
  const dir = backup(inputs);
  fs.writeFileSync(TEMP, '', { flag: 'wx', mode: 0o600 });
  const sql = connect(TEMP);
  try {
    sql.db.exec('PRAGMA journal_mode=DELETE; PRAGMA auto_vacuum=NONE; PRAGMA foreign_keys=ON;');
    const schema = fs.readFileSync(path.join(__dirname, '001-initial.sql'), 'utf8');
    const indexes = schema.indexOf('CREATE INDEX');
    sql.db.exec(schema.slice(0, indexes));
    importData(sql, dir, inputs);
    sql.db.exec(schema.slice(indexes));
    checkIntegrity(sql);
    sql.db.exec('PRAGMA user_version=1');
    const counts = totals(sql);
    writeJson(path.join(dir, 'manifest.json'), { inputs, counts, verified: true });
    console.log('导入核对完成', counts);
  } catch (error) {
    writeJson(path.join(dir, 'failure.json'), { error: error.message });
    throw error;
  } finally {
    sql.db.close();
  }
  if (exists(DATABASE_FILE)) throw new Error('正式库已存在，禁止覆盖');
  fs.renameSync(TEMP, DATABASE_FILE);
}

function openStorage() {
  fs.mkdirSync(STORAGE_ROOT, { recursive: true, mode: 0o700 });
  if (!exists(DATABASE_FILE)) migrate();
  const sql = connect(DATABASE_FILE);
  checkSchema(sql);
  if (!exists(MARKER)) {
    if (!exists(PENDING)) throw new Error('缺少 .storage-format 和迁移清单，请恢复配套标记');
    const { batch } = json(PENDING);
    const manifest = json(path.join(BACKUPS, batch, 'manifest.json'));
    legacy.check(manifest.verified && isDeepStrictEqual(manifest.counts, totals(sql)), 'manifest.json');
    checkIntegrity(sql);
    writeJson(MARKER, { format: 'sqlite', version: 1 });
    fs.unlinkSync(PENDING);
  }
  fs.chmodSync(DATABASE_FILE, 0o600);
  sql.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
  if (sql.get('PRAGMA journal_mode').journal_mode !== 'wal' || sql.get('PRAGMA synchronous').synchronous !== 2 ||
      sql.get('PRAGMA foreign_keys').foreign_keys !== 1 || sql.get('PRAGMA busy_timeout').timeout !== 5000) {
    throw new Error('无法启用 SQLite WAL、完整同步、外键或锁等待');
  }
  for (const [id, name] of directories()) {
    if (name !== id) fs.renameSync(path.join(USERS_DATA_ROOT, name), path.join(USERS_DATA_ROOT, id));
  }
  return sql;
}

module.exports = { openStorage, totals };
