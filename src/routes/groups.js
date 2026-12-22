const express = require('express');
const { randomUUID } = require('crypto');
const { requireAuth } = require('../middleware/auth');
const { getUserStorage, queueWrite } = require('../storage');
const { MAX_GROUPS, validateGroupName } = require('../groups');

const router = express.Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  const summary = await getUserStorage(req.userId).groupSummary();
  res.json({ ...summary, maxGroups: MAX_GROUPS });
});

router.post('/', (req, res) => updateGroups(req, res, ({ groups }) => {
  const { name, neverExpire = false } = req.body ?? {};
  const error = validateGroupName(name, groups);
  if (error) return { error };
  if (typeof neverExpire !== 'boolean') return { error: '不自动过期必须为布尔值' };
  if (groups.length >= MAX_GROUPS) return { error: `最多创建 ${MAX_GROUPS} 个分组` };

  const group = { id: randomUUID(), name: name.trim(), neverExpire };
  return { group, groups: [...groups, group] };
}));

router.put('/order', (req, res) => updateGroups(req, res, ({ groups }) => {
  const { groupIds } = req.body ?? {};
  if (!Array.isArray(groupIds) || groupIds.length !== groups.length) {
    return { error: '分组排序参数无效' };
  }
  const byId = new Map(groups.map((group) => [group.id, group]));
  const reordered = [];
  const seen = new Set();
  for (const id of groupIds) {
    if (typeof id !== 'string' || seen.has(id) || !byId.has(id)) {
      return { error: '分组列表已变化，请刷新后重试' };
    }
    seen.add(id);
    reordered.push(byId.get(id));
  }
  return { groups: reordered };
}));

router.patch('/:id', (req, res) => updateGroups(req, res, ({ groups }) => {
  const current = groups.find((group) => group.id === req.params.id);
  if (!current) return { error: '分组不存在', status: 404 };
  const { name, neverExpire = current.neverExpire } = req.body ?? {};
  const error = validateGroupName(name, groups, current.id);
  if (error) return { error };
  if (typeof neverExpire !== 'boolean') return { error: '不自动过期必须为布尔值' };

  const group = { ...current, name: name.trim(), neverExpire };
  return { group, groups: groups.map((item) => item === current ? group : item) };
}));

router.delete('/:id', (req, res) => updateGroups(req, res, ({ groups }) => {
  const removedGroupId = req.params.id;
  const remaining = groups.filter((group) => group.id !== removedGroupId);
  if (remaining.length === groups.length) return { error: '分组不存在', status: 404 };
  return { groups: remaining, removedGroupId };
}));

function updateGroups(req, res, buildUpdate) {
  const { userId } = req;
  const storage = getUserStorage(userId);
  return queueWrite(async () => {
    const { group, groups, removedGroupId, error, status = 400 } = buildUpdate({ groups: await storage.groups() });
    if (error) return res.status(status).json({ error });
    const counts = await storage.updateGroups(groups, removedGroupId);
    req.app.get('io').broadcastGroups(userId, { groups, counts });
    return res.json({ success: true, group, groups, counts });
  });
}

module.exports = router;
