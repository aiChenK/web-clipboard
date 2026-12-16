const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { getCollectionConfig } = require('../settings');
const { hashPassword } = require('../users');
const { createMessageId } = require('../utils');
const { queuePersist, queueWrite } = require('../storage');
const {
  ownerAvailable, targetAvailable, saveCollection, getCollection, listCollections,
  ownerView, getStatus, closeCollections, deleteHistory
} = require('../collection');

const router = express.Router();
router.use(requireAuth);

router.get('/config', (req, res) => res.json(getCollectionConfig()));

router.get('/', (req, res) => res.json({ collections: listCollections(req.userId) }));

router.post('/', (req, res) => queueWrite(async () => {
  const { userId } = req;
  const config = getCollectionConfig();
  if (!config.enabled) return res.status(403).json({ error: '管理员已关闭收文件' });
  if (!ownerAvailable(userId)) return res.status(403).json({ error: '账号不可用' });

  const {
    name = '', description = '', groupId = null, password = '',
    expiresHours = config.defaultExpiresHours, maxFiles = config.maxFiles, maxSizeMiB = config.maxSizeMiB
  } = req.body ?? {};
  if (typeof name !== 'string' || [...name.trim()].length > 30) {
    return res.status(400).json({ error: '名称最多 30 字' });
  }
  if (typeof description !== 'string' || [...description.trim()].length > 200) {
    return res.status(400).json({ error: '说明最多 200 字' });
  }
  if (typeof password !== 'string' || (config.passwordRequired && !password.trim())) {
    return res.status(400).json({ error: '请设置访问密码' });
  }
  if (groupId !== null && (!groupId || !targetAvailable({ userId, groupId }))) {
    return res.status(400).json({ error: '接收分组不存在，请重新选择' });
  }
  for (const [label, value, limit] of [
    ['有效期（小时）', expiresHours, config.maxExpiresHours],
    ['收取数量', maxFiles, config.maxFiles],
    ['总容量（MiB）', maxSizeMiB, config.maxSizeMiB]
  ]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > limit) {
      return res.status(400).json({ error: `${label}须为 1 至 ${limit} 的整数` });
    }
  }
  if (listCollections(userId).filter((item) => item.status === 'active').length >= config.maxActive) {
    return res.status(409).json({ error: `最多同时使用 ${config.maxActive} 个收文件链接` });
  }

  const createdAt = Date.now();
  const record = {
    id: createMessageId(), userId, groupId, name: name.trim(), description: description.trim(),
    password: password.trim() ? hashPassword(password) : null,
    createdAt, expiresHours, expiresAt: createdAt + expiresHours * 3600000,
    maxFiles, maxSizeMiB, closedAt: null, closeReason: null
  };
  await saveCollection(record);
  res.status(201).json(ownerView(record));
}));

router.post('/:id/close', (req, res) => queueWrite(async () => {
  const record = getCollection(req.params.id);
  if (record?.userId !== req.userId) return res.status(404).json({ error: '链接不存在' });
  if (getStatus(record).status !== 'active') return res.status(409).json({ error: '链接已结束' });
  await closeCollections('owner', (item) => item === record);
  res.json(ownerView(getCollection(record.id)));
}));

router.delete('/:id', (req, res) => queuePersist(req.userId, async (persist, state) => {
  const record = getCollection(req.params.id);
  if (record?.userId !== req.userId) return res.status(404).json({ error: '链接不存在' });
  if (getStatus(record).status === 'active') return res.status(409).json({ error: '请先关闭链接' });
  await deleteHistory(record, persist, state);
  res.json({ success: true });
}));

module.exports = router;
