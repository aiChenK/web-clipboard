const MAX_GROUPS = 5;

function parseGroupId(value, allowAll = false) {
  if (allowAll && (value === undefined || value === 'all')) return undefined;
  if (value === undefined || value === null || value === '' || (allowAll && value === 'ungrouped')) return null;
  if (typeof value !== 'string') throw new RangeError('分组不存在');
  return value;
}

function validateGroup(source, allowAll = false) {
  return (req, res, next) => {
    try {
      req.groupId = parseGroupId(req[source]?.groupId, allowAll);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    next();
  };
}

function validateGroupName(value, groups, excludeId = null) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 30) {
    return '分组名称须为 1–30 个字符';
  }
  const name = value.trim();
  if (['消息', '收藏', '全部', '全部消息', '未分组'].includes(name) &&
      !groups.some((group) => group.id === excludeId && group.name === name)) {
    return '此名称为系统保留名称';
  }
  if (groups.some((group) => group.id !== excludeId && group.name === name)) {
    return '分组名称已存在';
  }
  return null;
}

module.exports = { MAX_GROUPS, parseGroupId, validateGroup, validateGroupName };
