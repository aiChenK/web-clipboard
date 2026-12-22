const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('会话只访问本账号，退出不影响其他会话或持久化的数据', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'web-clipboard-session-'));
  process.env.UPLOAD_ROOT = path.join(root, 'uploads');
  process.env.STORAGE_ROOT = root;
  process.env.USERS_FILE = path.join(root, 'users.json');
  process.env.ACCESS_PASSWORDS = 'alice:alpha, ,bob:bravo,';
  process.env.SHARE_MAX_EXPIRE_HOURS = '48';

  const { loadUsers } = require('../src/users');
  const { getUserStorage } = require('../src/storage');
  const { openDatabase, closeDatabase } = require('../src/database');
  const { parseSettings, saveSettings } = require('../src/settings');
  t.after(async () => {
    await closeDatabase();
    await fs.rm(root, { recursive: true, force: true });
  });
  const { startSession, readSession, revokeSession, revokeSessions } = require('../src/sessions');
  const { requireAuth } = require('../src/middleware/auth');
  const { setupSocket, socketHelper } = require('../src/socket');
  const owner = path.join(root, 'users', 'Alice');
  const now = Date.now();
  const usage = { fileCount: 1, totalBytes: 7, lastUploadAt: now };
  await fs.mkdir(owner, { recursive: true });
  await fs.mkdir(path.join(root, 'collections'));
  await fs.writeFile(path.join(owner, 'messages.json'), JSON.stringify({
    messages: [{ id: 'a', type: 'text', timestamp: now, content: 'private' }],
    collectionUsage: { link: usage }
  }));
  await fs.writeFile(path.join(root, 'collections', 'link.json'), JSON.stringify({
    id: 'link', userId: 'alice', name: 'inbox', createdAt: now, expiresHours: 1,
    expiresAt: now + 3600000, maxFiles: 2, maxSizeMiB: 1
  }));
  // 旧卷只有多用户标记时，先确认不会误把漏挂载的账号表当成空表。
  await fs.writeFile(path.join(root, '.mode'), 'multi');
  delete process.env.IMPORT_PRE_1_8_USERS;
  await assert.rejects(openDatabase(), /缺少多用户账号表/);
  process.env.IMPORT_PRE_1_8_USERS = '1';
  loadUsers((await openDatabase()).users);
  delete process.env.IMPORT_PRE_1_8_USERS;
  t.after(() => revokeSessions());

  function login(userId) {
    const req = { headers: {} };
    startSession(req, {
      cookie(name, value) { req.headers.cookie = `${name}=${value}`; },
      set(name, value) { req.headers[name] = value; }
    }, userId, 43200);
    return req;
  }

  const first = login('alice');
  const second = login('alice');
  const bob = login('bob');
  const session = readSession(first);
  const token = first.headers['X-Web-Session'];
  const web = { cookie: first.headers.cookie, 'x-web-session': token, origin: 'https://clip.test' };
  async function write(headers, body = {}, baseUrl = '/api/messages') {
    const req = {
      method: 'POST', protocol: 'https', ip: '127.0.0.1', baseUrl, body, query: {},
      headers: { host: 'clip.test', ...headers }, get(name) { return this.headers[name]; }
    };
    const res = { status: (code) => ({ json: () => code }) };
    return (await requireAuth(req, res, () => {})) ?? req.userId;
  }
  assert.equal(await write(web, { password: 'guest' }, '/api/share'), 'alice');
  assert.equal(await write(web, { password: 'guest' }, '/api/collections'), 'alice');
  assert.equal(await write({ ...web, origin: 'https://other.test' }), 403);
  assert.equal(await write({ ...web, 'x-web-session': undefined }), 403);
  assert.equal(await write({ 'x-user-id': 'alice' }, { password: 'alpha' }), 401);
  assert.equal(await write({ ...web, 'x-user-id': 'bob', 'x-access-password': 'bravo' }), 403);
  assert.equal(await write({ ...web, cookie: bob.headers.cookie }), 401);

  const io = new EventEmitter();
  io.httpServer = new EventEmitter();
  io.use = (middleware) => { io.handshake = middleware; };
  setupSocket(io);
  const socket = new EventEmitter();
  socket.request = first;
  socket.handshake = { auth: {}, address: '127.0.0.1', headers: first.headers };
  socket.disconnect = t.mock.fn();
  await io.handshake(socket, (error) => assert.match(error.message, /invalid credentials/));
  socket.handshake.auth.webSession = token;
  await io.handshake(socket, assert.ifError);
  assert.equal(socket.userId, 'alice');

  const storage = getUserStorage(session.userId);
  await assert.rejects(storage.update('a', 'groupId', 'deleted'), { code: 'GROUP_NOT_FOUND' });
  await storage.update('a', 'remark', 'saved');
  const patch = { shareMaxExpireHours: 48 };
  await saveSettings(parseSettings(patch), patch);
  revokeSession(session);
  assert.equal(socket.disconnect.mock.callCount(), 1);
  assert.equal(readSession(first), null);
  assert.equal(readSession(second).userId, 'alice');
  io.httpServer.emit('close');
  socketHelper.setIo(null);
  socketHelper.disconnectUser('alice');
  assert.equal(readSession(second), null);
  assert.equal((await getUserStorage(readSession(bob).userId).page()).total, 0);

  await closeDatabase();
  delete process.env.SHARE_MAX_EXPIRE_HOURS;
  const restarted = await openDatabase();
  loadUsers(restarted.users);
  assert.deepEqual(restarted.settings, patch);
  const page = await storage.page();
  assert.equal(page.total, 1);
  assert.equal(page.messages[0].content, 'private');
  assert.equal(page.messages[0].remark, 'saved');
  const [link] = await storage.collections();
  assert.equal(link.fileCount, usage.fileCount);
  assert.equal(link.totalBytes, usage.totalBytes);
});
