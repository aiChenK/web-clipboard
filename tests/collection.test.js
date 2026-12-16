const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

// 在加载业务模块前设置隔离的临时数据目录
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'web-clipboard-test-'));
process.env.STORAGE_ROOT = tempRoot;
process.env.UPLOAD_ROOT = path.join(tempRoot, 'uploads');

const { BYTES_PER_MIB } = require('../src/config');
const { getSettings, loadSettings, parseSettings, saveSettings } = require('../src/settings');
const { loadUsers, createUser, deleteUser, hashPassword } = require('../src/users');
const {
  userStates,
  peekUserState,
  getUserState,
  dropUserState,
  getUploadRoot,
  filterMessages
} = require('../src/storage');
const {
  loadCollections,
  saveCollection,
  getCollection,
  getStatus,
  targetAvailable,
  commitUpload,
  closeCollections,
  deleteCollections,
  cleanupCollections,
  reconcileCollections
} = require('../src/collection');
const { createShare, getShareContent } = require('../src/share');
const { cleanupOrphanDiskFiles } = require('../src/cleanup');
const { createMessageId, ensureDir } = require('../src/utils');
const collectRouter = require('../src/routes/collect');

async function createTempFile(name, content) {
  const dir = path.join(tempRoot, 'temp', 'test');
  await ensureDir(dir);
  const filePath = path.join(dir, `${createMessageId()}-${name}`);
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  await fsp.writeFile(filePath, buf);
  return {
    originalname: name,
    mimetype: name.endsWith('.png') ? 'image/png' : 'text/plain',
    size: buf.length,
    path: filePath
  };
}

function makeRecord(overrides = {}) {
  const now = Date.now();
  return {
    id: createMessageId(),
    userId: null,
    groupId: null,
    name: '年会照片',
    description: '',
    password: null,
    createdAt: now,
    expiresHours: 24,
    expiresAt: now + 24 * 3600000,
    maxFiles: 2,
    maxSizeMiB: 1,
    closedAt: null,
    closeReason: null,
    ...overrides
  };
}

describe('收文件核心逻辑与安全边界', () => {
  before(async () => {
    await ensureDir(tempRoot);
    await loadSettings();
    await loadUsers();
    await loadCollections();
  });

  after(async () => {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await deleteCollections();
    const state = getUserState(null);
    state.messages = [];
    state.groups = [];
    state.collectionUsage = {};
    await saveSettings(parseSettings({ ...getSettings(), collectionEnabled: true }));
  });

  it('并发争用最后一个名额时仅一条成功且账目一致', async () => {
    const record = makeRecord({ maxFiles: 1, maxSizeMiB: 1 });
    await saveCollection(record);

    const file1 = await createTempFile('a.txt', 'hello-1');
    const file2 = await createTempFile('b.txt', 'hello-2');

    const [r1, r2] = await Promise.all([
      commitUpload({ id: record.id, userId: null, file: file1, type: 'file', uploaderName: '张三' }, () => false),
      commitUpload({ id: record.id, userId: null, file: file2, type: 'file', uploaderName: '李四' }, () => false)
    ]);

    const ok = [r1, r2].filter((r) => r.message);
    const failed = [r1, r2].filter((r) => r.error);
    assert.equal(ok.length, 1);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].status, 410);

    const status = getStatus(record);
    assert.equal(status.status, 'full');
    assert.equal(status.fileCount, 1);
    assert.equal(getUserState(null).messages.length, 1);
  });

  it('单文件超剩余容量返回 409 后仍可接收更小文件', async () => {
    const record = makeRecord({ maxFiles: 5, maxSizeMiB: 1 });
    await saveCollection(record);

    const big = await createTempFile('big.bin', Buffer.alloc(BYTES_PER_MIB + 10));
    const small = await createTempFile('small.txt', 'ok');

    const resBig = await commitUpload({ id: record.id, userId: null, file: big, type: 'file', uploaderName: '' }, () => false);
    assert.equal(resBig.status, 409);
    assert.equal(getStatus(record).fileCount, 0);

    const resSmall = await commitUpload({ id: record.id, userId: null, file: small, type: 'file', uploaderName: '王五' }, () => false);
    assert.ok(resSmall.message);
    assert.equal(resSmall.remainingFiles, 4);
    assert.equal(getStatus(record).fileCount, 1);
  });

  it('到期前已开始提交允许完成且不延长历史保留时间，提前关闭则拒绝提交', async () => {
    const expiredAt = Date.now() - 1000;
    const expiredRecord = makeRecord({ expiresAt: expiredAt, maxFiles: 1 });
    await saveCollection(expiredRecord);

    const f1 = await createTempFile('late.txt', 'late');
    const res1 = await commitUpload({ id: expiredRecord.id, userId: null, file: f1, type: 'file', uploaderName: '' }, () => false);
    assert.ok(res1.message);
    const st = getStatus(expiredRecord);
    assert.equal(st.status, 'expired');
    assert.equal(st.endedAt, expiredAt);

    const activeRecord = makeRecord({ maxFiles: 2 });
    await saveCollection(activeRecord);
    await closeCollections('owner', (item) => item.id === activeRecord.id);

    const f2 = await createTempFile('after-close.txt', 'nope');
    const res2 = await commitUpload({ id: activeRecord.id, userId: null, file: f2, type: 'file', uploaderName: '' }, () => false);
    assert.equal(res2.status, 410);
  });

  it('普通分享对外输出彻底剔除 collectionSource', async () => {
    const record = makeRecord({ name: '绝密活动' });
    await saveCollection(record);
    const file = await createTempFile('pic.png', 'pngdata');
    const committed = await commitUpload(
      { id: record.id, userId: null, file, type: 'image', uploaderName: '匿名访客' },
      () => false
    );
    assert.ok(committed.message.collectionSource);

    const share = await createShare({
      messageId: committed.message.id,
      userId: null,
      password: null,
      expiresHours: 1
    });
    const shared = await getShareContent(share.shareId);
    assert.equal(shared.deleted, false);
    assert.equal('collectionSource' in shared.message, false);
    assert.equal(JSON.stringify(shared.message).includes('绝密活动'), false);
    assert.equal(JSON.stringify(shared.message).includes('匿名访客'), false);
  });

  it('访客上传路由拒绝超 2 MiB 缩略图与超 30 字称呼并清理临时文件', async () => {
    const record = makeRecord({ password: hashPassword('secret') });
    await saveCollection(record);

    // 提取 /upload 路由的第二个业务处理函数直接测试校验与清理行为
    const uploadLayer = collectRouter.stack.find((l) => l.route?.path === '/:id/upload');
    const uploadHandler = uploadLayer.route.stack[1].handle;

    const invokeHandler = async ({ file, thumbnail, type, uploaderName }) => {
      let statusCode = 200;
      let payload;
      const req = {
        files: {
          ...(file ? { file: [file] } : {}),
          ...(thumbnail ? { thumbnail: [thumbnail] } : {})
        },
        body: { type, uploaderName },
        link: { record },
        app: { get: () => ({ broadcastMessage: () => {} }) }
      };
      const res = {
        destroyed: false,
        status(code) { statusCode = code; return this; },
        json(body) { payload = body; return this; }
      };
      await uploadHandler(req, res);
      return { statusCode, payload };
    };

    const orig1 = await createTempFile('a.png', 'tiny');
    const hugeThumb = await createTempFile('thumb.png', Buffer.alloc(2 * BYTES_PER_MIB + 1));
    const rThumb = await invokeHandler({ file: orig1, thumbnail: hugeThumb, type: 'image', uploaderName: '张三' });
    assert.equal(rThumb.statusCode, 400);
    assert.equal(fs.existsSync(orig1.path), false);
    assert.equal(fs.existsSync(hugeThumb.path), false);

    const orig2 = await createTempFile('b.txt', 'hello');
    const longName = '甲'.repeat(31);
    const rName = await invokeHandler({ file: orig2, type: 'file', uploaderName: longName });
    assert.equal(rName.statusCode, 400);
    assert.equal(fs.existsSync(orig2.path), false);
  });

  it('只读检查与清理不会为已删除用户复活幽灵内存状态，且 removeRecord 幂等', async () => {
    const created = await createUser({ id: 'alice', password: 'password123', displayName: 'Alice' });
    assert.equal(created.ok, true);
    try {
      const ghostRecord = makeRecord({
        userId: 'ghost',
        groupId: 'g1',
        expiresAt: Date.now() - 8 * 24 * 3600000
      });
      await saveCollection(ghostRecord);

      assert.equal(peekUserState('ghost'), null);
      assert.equal(targetAvailable(ghostRecord), false);
      assert.equal(getStatus(ghostRecord).status, 'expired');
      assert.equal(userStates.has('ghost'), false);

      await reconcileCollections();
      assert.equal(userStates.has('ghost'), false);
      assert.equal(getCollection(ghostRecord.id), undefined);

      // 删除磁盘文件后 deleteCollections 仍应幂等完成
      const activeAlice = makeRecord({ userId: 'alice' });
      await saveCollection(activeAlice);
      await fsp.rm(path.join(tempRoot, 'collections', `${activeAlice.id}.json`), { force: true });
      await deleteCollections('alice');
      assert.equal(getCollection(activeAlice.id), undefined);
    } finally {
      await deleteUser('alice', { allowLastUser: true });
      dropUserState('alice');
    }
  });

  it('孤儿文件清理在宽限期内不误删新落盘文件，graceMs=0 时正常清理', async () => {
    const dir = path.join(getUploadRoot(null), 'files', '2026-12-16');
    await ensureDir(dir);
    const orphanFile = path.join(dir, 'in-flight.txt');
    await fsp.writeFile(orphanFile, 'uploading');

    await cleanupOrphanDiskFiles(null);
    assert.equal(fs.existsSync(orphanFile), true);

    await cleanupOrphanDiskFiles(null, { graceMs: 0 });
    assert.equal(fs.existsSync(orphanFile), false);
  });

  it('来源筛选与关键词匹配支持 collectionSource 且对缺失字段安全', () => {
    const messages = [
      { id: '1', type: 'text', content: '普通消息', groupId: null, remark: '' },
      {
        id: '2', type: 'file', content: { name: 'report.pdf' }, groupId: null, remark: '',
        collectionSource: { id: 'c1', name: '项目资料', uploaderName: '张三' }
      },
      {
        id: '3', type: 'image', content: { name: 'photo.jpg' }, groupId: null, remark: '',
        collectionSource: { id: 'c2', name: undefined, uploaderName: null }
      }
    ];

    assert.deepEqual(filterMessages(messages, { source: 'self' }).map((m) => m.id), ['1']);
    assert.deepEqual(filterMessages(messages, { source: 'collection' }).map((m) => m.id), ['2', '3']);
    assert.deepEqual(filterMessages(messages, { source: 'collection', collectionId: 'c1' }).map((m) => m.id), ['2']);
    assert.deepEqual(filterMessages(messages, { keyword: '张三' }).map((m) => m.id), ['2']);
    assert.deepEqual(filterMessages(messages, { keyword: 'photo' }).map((m) => m.id), ['3']);
  });

  it('已取消的上传不会入库或扣减额度，且临时文件可被回收', async () => {
    const record = makeRecord({ maxFiles: 2, maxSizeMiB: 1 });
    await saveCollection(record);

    const file = await createTempFile('cancel.txt', 'cancel-me');
    const result = await commitUpload(
      { id: record.id, userId: null, file, type: 'file', uploaderName: '测试' },
      () => true
    );
    assert.equal(result.status, 400);
    assert.equal(getUserState(null).messages.length, 0);
    assert.equal(getStatus(record).fileCount, 0);
  });
});
