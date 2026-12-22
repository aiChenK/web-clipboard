const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { getCollectionConfig } = require('../settings');
const { hashPasswordAsync } = require('../users');
const { createMessageId } = require('../utils');
const { getUserStorage, queueWrite } = require('../storage');
const { ownerAvailable } = require('../collection');

const router = express.Router();
router.use(requireAuth);

router.get('/config', (req, res) => res.json(getCollectionConfig()));

router.get('/', async (req, res) => res.json({ collections: await getUserStorage(req.userId).collections() }));

router.post('/', (req, res) => queueWrite(async () => {
  const { userId } = req;
  const storage = getUserStorage(userId);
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
  if (groupId !== null && !(await storage.groups()).some((item) => item.id === groupId)) {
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
  if ((await storage.collections()).filter((item) => item.status === 'active').length >= config.maxActive) {
    return res.status(409).json({ error: `最多同时使用 ${config.maxActive} 个收文件链接` });
  }

  const createdAt = Date.now();
  const record = {
    id: createMessageId(), userId, groupId, name: name.trim(), description: description.trim(),
    password: password.trim() ? await hashPasswordAsync(password) : null,
    createdAt, expiresHours, expiresAt: createdAt + expiresHours * 3600000,
    maxFiles, maxSizeMiB, closedAt: null, closeReason: null
  };
  res.status(201).json(await storage.createCollection(record));
}));

router.post('/:id/close', (req, res) => queueWrite(async () => {
  const result = await getUserStorage(req.userId).closeCollection(req.params.id);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result);
}));

router.delete('/:id', (req, res) => queueWrite(async () => {
  const result = await getUserStorage(req.userId).deleteHistory(req.params.id);
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.json(result);
}));

module.exports = router;
