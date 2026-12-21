const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('会话只访问本账号，退出不影响其他会话或持久化的数据', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'web-clipboard-session-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  process.env.STORAGE_ROOT = root;
  process.env.USERS_FILE = path.join(root, 'users.json');
  process.env.ACCESS_PASSWORDS = 'alice:alpha,bob:bravo';

  const { loadUsers } = require('../src/users');
  const { getUserState, queuePersist, dropUserState, loadPersistedState } = require('../src/storage');
  const { startSession, readSession, revokeSession, revokeSessions } = require('../src/sessions');
  const { requireAuth } = require('../src/middleware/auth');
  const { setupSocket, socketHelper } = require('../src/socket');
  await loadUsers();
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
  function write(headers, body = {}, baseUrl = '/api/messages') {
    const req = {
      method: 'POST', protocol: 'https', baseUrl, body, query: {},
      headers: { host: 'clip.test', ...headers }, get(name) { return this.headers[name]; }
    };
    const res = { status: (code) => ({ json: () => code }) };
    return requireAuth(req, res, () => {}) ?? req.userId;
  }
  assert.equal(write(web, { password: 'guest' }, '/api/share'), 'alice');
  assert.equal(write(web, { password: 'guest' }, '/api/collections'), 'alice');
  assert.equal(write({ ...web, origin: 'https://other.test' }), 403);
  assert.equal(write({ ...web, 'x-web-session': undefined }), 403);
  assert.equal(write({ 'x-user-id': 'alice' }, { password: 'alpha' }), 401);
  assert.equal(write({ ...web, 'x-user-id': 'bob', 'x-access-password': 'bravo' }), 403);
  assert.equal(write({ ...web, cookie: bob.headers.cookie }), 401);

  const io = new EventEmitter();
  io.httpServer = new EventEmitter();
  io.use = (middleware) => { io.handshake = middleware; };
  setupSocket(io);
  const socket = new EventEmitter();
  socket.request = first;
  socket.handshake = { auth: {}, address: '127.0.0.1', headers: first.headers };
  socket.disconnect = t.mock.fn();
  io.handshake(socket, (error) => assert.match(error.message, /invalid credentials/));
  socket.handshake.auth.webSession = token;
  io.handshake(socket, assert.ifError);
  assert.equal(socket.userId, 'alice');

  const state = getUserState(session.userId);
  state.messages.push({ id: 'a', type: 'text', timestamp: 1, content: 'private' });
  state.collectionUsage.link = { fileCount: 1, totalBytes: 7, lastUploadAt: 1 };
  await queuePersist(session.userId);
  revokeSession(session);
  assert.equal(socket.disconnect.mock.callCount(), 1);
  assert.equal(readSession(first), null);
  assert.equal(readSession(second).userId, 'alice');
  io.httpServer.emit('close');
  socketHelper.setIo(null);
  socketHelper.disconnectUser('alice');
  assert.equal(readSession(second), null);
  assert.equal(getUserState(readSession(bob).userId).messages.length, 0);

  dropUserState('alice');
  await loadPersistedState('alice');
  assert.equal(getUserState('alice').messages[0].content, 'private');
  assert.deepEqual(getUserState('alice').collectionUsage, state.collectionUsage);
});
