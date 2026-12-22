const path = require('node:path');
const { normalizeUserId, isValidUserId, DISPLAY_NAME_MAX_LENGTH } = require('../users');
const { getMessageFileRefs, storedAttachmentExists } = require('../upload');
const { normalizeImageIncomingContent } = require('../utils');
const { parseSettings } = require('../settings');

function check(condition, location) {
  if (!condition) throw new Error(`旧数据异常，请核对 ${location}`);
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value) {
  return typeof value === 'string' && value.length > 0;
}

function integer(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function credentials(value) {
  return typeof value?.salt === 'string' && /^[a-f0-9]{32}$/i.test(value.salt) &&
    typeof value.hash === 'string' && /^[a-f0-9]{128}$/i.test(value.hash);
}

function accounts(input, now, file) {
  const records = Array.isArray(input) ? input : input?.users;
  check(Array.isArray(records) && (input.version === undefined || input.version === 1), file);
  const seen = new Set();
  return records.map((record, i) => {
    const id = normalizeUserId(record?.id);
    const location = `${file} users[${i}]`;
    check(isValidUserId(id) && !seen.has(id) && credentials(record), location);
    seen.add(id);
    const { displayName = '', enabled = true, createdAt = now, updatedAt = createdAt, salt, hash } = record;
    check(typeof enabled === 'boolean' && typeof displayName === 'string' &&
      integer(createdAt) && integer(updatedAt), location);
    return { id, displayName: displayName.slice(0, DISPLAY_NAME_MAX_LENGTH), enabled, createdAt, updatedAt, salt, hash };
  });
}

function settings(input, file) {
  check(object(input), file);
  const required = ['expireHours', 'shareDefaultExpireHours', 'shareMaxExpireHours', 'textMessageMaxLength'];
  const missing = required.filter((key) => !Object.hasOwn(input, key));
  check(!missing.length, `${file} 缺少必填项 ${missing.join(', ')}`);
  const parsed = parseSettings(input);
  check(Object.keys(input).every((key) => Object.hasOwn(parsed, key)), file);
  return input;
}

function link(input, entry) {
  const { source, kind } = entry;
  check(object(input), source);
  const { createdAt, expiresAt, password = null } = input;
  const userId = input.userId === null ? null : normalizeUserId(input.userId);
  const id = kind === 'shares' ? input.shareId : input.id;
  check((userId === null || isValidUserId(userId)) && identifier(id) && path.basename(source) === `${id}.json` &&
    integer(createdAt), source);
  entry.owner = userId;
  if (kind === 'shares') {
    const { messageId, viewCount = 0, createdBy = userId } = input;
    check(identifier(messageId) && integer(viewCount) && (password === null || typeof password === 'string') &&
      (createdBy === null || typeof createdBy === 'string') &&
      (expiresAt == null || Number.isFinite(expiresAt)), source);
    return { shareId: id, userId, messageId, viewCount, createdBy, createdAt, expiresAt: expiresAt ?? null, password };
  }
  const { groupId = null, name, description = '', expiresHours, maxFiles, maxSizeMiB,
    closedAt = null, closeReason = null } = input;
  check((groupId === null || identifier(groupId)) && typeof name === 'string' && typeof description === 'string' &&
    (password === null || credentials(password)) && integer(expiresAt) &&
    [expiresHours, maxFiles, maxSizeMiB].every((n) => integer(n) && n > 0) &&
    (closedAt === null || integer(closedAt)) && (closeReason === null || typeof closeReason === 'string'), source);
  return { id, userId, groupId, name, description, password, createdAt, expiresAt, expiresHours,
    maxFiles, maxSizeMiB, closedAt, closeReason };
}

function state(input, entry, now) {
  const { source, uploadRoot } = entry;
  check(object(input), source);
  const { groups = [], messages = [], collectionUsage = {}, lastActivity = now } = input;
  check((Object.hasOwn(input, 'messages') || Object.hasOwn(input, 'groups') || Object.hasOwn(input, 'collectionUsage')) &&
    Array.isArray(groups) && Array.isArray(messages) && integer(lastActivity) && object(collectionUsage), source);
  for (const [id, usage] of Object.entries(collectionUsage)) {
    check(identifier(id) && integer(usage?.fileCount) && integer(usage.totalBytes) && integer(usage.lastUploadAt),
      `${source} collectionUsage[${id}]`);
  }
  entry.counts = { groups: groups.length, messages: messages.length, usage: Object.keys(collectionUsage).length };
  entry.ungrouped = 0;
  entry.missingFiles = [];
  const ids = new Set();
  const items = groups.map((group, i) => {
    const { id, name, neverExpire = false } = group ?? {};
    check(identifier(id) && !ids.has(id) && typeof name === 'string' && typeof neverExpire === 'boolean',
      `${source} groups[${i}]`);
    ids.add(id);
    return { id, name, neverExpire };
  });
  const seen = new Set();
  const rows = messages.map((raw, i) => {
    const location = `${source} messages[${i}]`;
    const { id, type, timestamp, content, remark = '', favorite = false, groupId = null, collectionSource } = raw ?? {};
    check(identifier(id) && !seen.has(id) && integer(timestamp) && typeof remark === 'string' &&
      typeof favorite === 'boolean' && (groupId === null || identifier(groupId)), location);
    seen.add(id);
    if (groupId && !ids.has(groupId)) entry.ungrouped++;
    const item = { id, type, timestamp, content, remark, favorite, groupId: ids.has(groupId) ? groupId : null };
    if (collectionSource != null) {
      check(identifier(collectionSource.id) && typeof collectionSource.name === 'string' &&
        typeof collectionSource.uploaderName === 'string', location);
      item.collectionSource = collectionSource;
    }
    if (type === 'text') check(typeof content === 'string', location);
    else if (type === 'image') {
      check(normalizeImageIncomingContent(content) || identifier(content?.thumbnailPath), location);
      if (content?.originalPath !== undefined) check(identifier(content.originalPath), location);
    } else {
      check(type === 'file' && identifier(content?.filePath) &&
        (content.mimeType === undefined || typeof content.mimeType === 'string'), location);
    }
    for (const ref of getMessageFileRefs(item)) {
      if (!storedAttachmentExists(uploadRoot, ref, location)) entry.missingFiles.push({ index: i, path: ref });
    }
    return item;
  });
  return { groups: items, messages: rows, collectionUsage, lastActivity };
}

module.exports = { accounts, settings, link, state, check };
