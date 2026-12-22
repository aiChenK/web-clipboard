const { test } = require('node:test');
const assert = require('node:assert/strict');

test('修改显示名保留其他账号的凭据缓存，改密后旧密码失效', async (t) => {
  const scrypt = t.mock.method(require('node:crypto'), 'scrypt');
  t.mock.method(require('../src/database'), 'request', async () => {});
  const { authenticate, hashPassword, loadUsers, updateUser } = require('../src/users');
  loadUsers([
    { id: 'alice', enabled: true, ...hashPassword('alpha') },
    { id: 'bob', enabled: true, ...hashPassword('bravo') }
  ]);

  assert.ok((await authenticate('bob', 'bravo')).ok);
  const name = '😀'.repeat(32);
  const result = await updateUser('alice', { displayName: ` ${name} ` });
  assert.equal(result.user.displayName, name);
  assert.ok((await authenticate('bob', 'bravo')).ok);
  assert.equal(scrypt.mock.callCount(), 1);

  assert.ok((await updateUser('bob', { password: 'changed' })).ok);
  assert.equal((await authenticate('bob', 'bravo')).ok, false);
});
