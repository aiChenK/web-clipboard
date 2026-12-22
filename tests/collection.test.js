const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { describe, it, afterEach, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

// 在加载业务模块前设置隔离的临时数据目录
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'web-clipboard-test-'));
process.env.STORAGE_ROOT = tempRoot;
process.env.UPLOAD_ROOT = path.join(tempRoot, 'uploads');
process.env.USERS_FILE = path.join(tempRoot, 'users.json');
process.env.ACCESS_PASSWORDS = '';

const { BYTES_PER_MIB } = require('../src/config');
const { loadSettings } = require('../src/settings');
const { loadUsers, createUser, deleteUser, hashPassword } = require('../src/users');
const { openDatabase, closeDatabase, request } = require('../src/database');
const { getUserStorage, getUploadRoot, migrateLegacyData } = require('../src/storage');
const { checkLink, commitUpload, reconcileCollections } = require('../src/collection');
const storage = getUserStorage(null);

async function getStatus(record) {
  const links = await getUserStorage(record.userId).collections();
  return links.find((link) => link.id === record.id);
}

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
  beforeEach(async () => {
    const { users, settings } = await openDatabase();
    loadUsers(users);
    loadSettings(settings);
  });

  afterEach(async () => {
    await closeDatabase();
    await fsp.rm(tempRoot, { recursive: true, force: true });
  });

  it('并发争用最后一个名额时仅一条成功且账目一致', async () => {
    const record = makeRecord({ maxFiles: 1, maxSizeMiB: 1 });
    await storage.createCollection(record);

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

    const status = await getStatus(record);
    assert.equal(status.status, 'full');
    assert.equal(status.fileCount, 1);
    assert.equal((await storage.page()).total, 1);
  });

  it('单文件超剩余容量返回 409 后仍可接收更小文件', async () => {
    const record = makeRecord({ maxFiles: 5, maxSizeMiB: 1 });
    await storage.createCollection(record);

    const big = await createTempFile('big.bin', Buffer.alloc(BYTES_PER_MIB + 10));
    const small = await createTempFile('small.txt', 'ok');

    const resBig = await commitUpload({ id: record.id, userId: null, file: big, type: 'file', uploaderName: '' }, () => false);
    assert.equal(resBig.status, 409);
    assert.equal((await getStatus(record)).fileCount, 0);

    const resSmall = await commitUpload({ id: record.id, userId: null, file: small, type: 'file', uploaderName: '王五' }, () => false);
    assert.ok(resSmall.message);
    assert.equal(resSmall.remainingFiles, 4);
    assert.equal((await getStatus(record)).fileCount, 1);
  });

  it('到期前已开始提交允许完成且不延长历史保留时间，提前关闭则拒绝提交', async () => {
    const expiredAt = Date.now() - 1000;
    const expiredRecord = makeRecord({ expiresAt: expiredAt, maxFiles: 1 });
    await storage.createCollection(expiredRecord);

    const f1 = await createTempFile('late.txt', 'late');
    const res1 = await commitUpload({ id: expiredRecord.id, userId: null, file: f1, type: 'file', uploaderName: '' }, () => false);
    assert.ok(res1.message);
    const st = await getStatus(expiredRecord);
    assert.equal(st.status, 'expired');
    assert.equal(st.endedAt, expiredAt);

    const activeRecord = makeRecord({ maxFiles: 2 });
    await storage.createCollection(activeRecord);
    await storage.closeCollection(activeRecord.id);

    const f2 = await createTempFile('after-close.txt', 'nope');
    const res2 = await commitUpload({ id: activeRecord.id, userId: null, file: f2, type: 'file', uploaderName: '' }, () => false);
    assert.equal(res2.status, 410);
  });

  it('普通分享对外输出彻底剔除 collectionSource', async () => {
    const record = makeRecord({ name: '绝密活动' });
    await storage.createCollection(record);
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
    assert.equal(shared.share.viewCount, 1);
    assert.equal((await request('sharedMessage', share.shareId)).share.viewCount, 1);
    assert.equal('collectionSource' in shared.message, false);
    assert.equal(JSON.stringify(shared.message).includes('绝密活动'), false);
    assert.equal(JSON.stringify(shared.message).includes('匿名访客'), false);
  });

  it('访客上传路由拒绝超 2 MiB 缩略图与超 30 字称呼并清理临时文件', async () => {
    const record = makeRecord({ password: hashPassword('secret') });
    await storage.createCollection(record);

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

  it('已删除用户的链接与历史清理后不可访问，重复清理不会重建账号或消息状态', async () => {
    await createUser({ id: 'alice', password: 'password123' });
    await createUser({ id: 'ghost', password: 'password123' });
    const record = makeRecord({ userId: 'ghost' });
    await getUserStorage('ghost').createCollection(record);
    await deleteUser('ghost', { purge: true });
    assert.equal((await checkLink(record.id)).status, 404);
    await assert.rejects(getUserStorage('ghost').page(), { code: 'ACCOUNT_UNAVAILABLE' });
    await reconcileCollections();
    await reconcileCollections();
    assert.equal(await request('stats', 'ghost'), undefined);

    const alice = getUserStorage('alice');
    const ended = makeRecord({ userId: 'alice', expiresAt: Date.now() - 8 * 24 * 3600000 });
    await alice.createCollection(ended);
    await reconcileCollections();
    assert.equal((await checkLink(ended.id)).status, 404);
    assert.equal((await alice.deleteHistory(ended.id)).status, 404);
  });

  it('单用户转交保留缺失附件的消息，复制其余附件并清除旧链接', async () => {
    const link = makeRecord();
    await storage.createCollection(link);
    const file = await createTempFile('photo.png', 'original');
    const thumbnail = await createTempFile('thumb.png', 'preview');
    const { message } = await commitUpload({
      id: link.id, userId: null, file, thumbnail, type: 'image', uploaderName: ''
    }, () => false);
    await fsp.unlink(thumbnail.path);
    await createUser({ id: 'alice', password: 'password123' });
    assert.equal(await migrateLegacyData('alice'), true);
    assert.equal((await checkLink(link.id)).status, 404);
    const item = await getUserStorage('alice').message(message.id);
    assert.deepEqual(item.content, message.content);
    assert.equal(await fsp.readFile(path.join(getUploadRoot('alice'), item.content.originalPath), 'utf8'), 'original');
    assert.equal(fs.existsSync(file.path), false);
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

  it('来源筛选与关键词匹配支持 collectionSource 且对缺失字段安全', async () => {
    const messages = [
      { id: '1', type: 'text', content: '普通消息' },
      { id: '2', type: 'file', content: { name: 'report.pdf' },
        collectionSource: { id: 'c1', name: '项目资料', uploaderName: '张三' } },
      { id: '3', type: 'image', content: { name: 'photo.jpg' },
        collectionSource: { id: 'c2', name: undefined, uploaderName: null } }
    ];
    for (const item of messages) await storage.insert({ ...item, timestamp: 1, groupId: null });
    const ids = async (filters) => (await storage.page(filters)).messages.map((item) => item.id);
    assert.deepEqual(await ids({ source: 'self' }), ['1']);
    assert.deepEqual(await ids({ source: 'collection' }), ['2', '3']);
    assert.deepEqual(await ids({ source: 'collection', collectionId: 'c1' }), ['2']);
    assert.deepEqual(await ids({ keyword: '张三' }), ['2']);
    assert.deepEqual(await ids({ keyword: 'photo' }), ['3']);
  });

  it('已取消的上传不会入库或扣减额度，且临时文件可被回收', async () => {
    const record = makeRecord({ maxFiles: 2, maxSizeMiB: 1 });
    await storage.createCollection(record);

    const file = await createTempFile('cancel.txt', 'cancel-me');
    const result = await commitUpload(
      { id: record.id, userId: null, file, type: 'file', uploaderName: '测试' },
      () => true
    );
    assert.equal(result.status, 400);
    assert.equal((await storage.page()).total, 0);
    assert.equal((await getStatus(record)).fileCount, 0);
  });
});
