const path = require('node:path');
const { UPLOAD_ROOT, USERS_DATA_ROOT, USER_ID_PATTERN } = require('./config');
const { clampPageSize } = require('./utils');
const { request, queueWrite } = require('./database');

function getUserDataDir(userId) {
  if (typeof userId !== 'string' || !USER_ID_PATTERN.test(userId)) throw new Error('无效的用户目录');
  return path.join(USERS_DATA_ROOT, userId);
}

function getUserUploadRoot(userId) {
  return path.join(getUserDataDir(userId), 'uploads');
}

function getUploadRoot(userId) {
  return userId === null ? UPLOAD_ROOT : getUserUploadRoot(userId);
}

function getUserStorage(userId) {
  return {
    groups: () => request('groups', userId),
    groupSummary: () => request('groupSummary', userId),
    updateGroups: (groups, removedId) => request('updateGroups', userId, groups, removedId),
    page: (options = {}) => request('page', userId, {
      ...options, limit: Math.trunc(clampPageSize(options.limit))
    }),
    favorites: (filters) => request('favorites', userId, filters),
    message: (id) => request('message', userId, id),
    insert: (message) => request('insert', userId, message),
    update: (id, field, value) => request('update', userId, id, field, value),
    batch: (action, ids, groupId) => request('batch', userId, action, [...new Set(ids)], groupId),
    clear: (groupId) => request('clear', userId, groupId),
    remove: (id) => request('remove', userId, id),
    shares: () => request('shares', userId),
    collections: () => request('collections', userId),
    createCollection: (record) => request('createCollection', userId, record),
    closeCollection: (id) => request('closeCollection', userId, id),
    deleteHistory: (id) => request('deleteHistory', userId, id)
  };
}

async function migrateLegacyData(target) {
  const result = await request('transfer', target);
  if (result.conflict) console.warn('转交目标已存在数据或附件，保留单用户数据');
  return result.migrated;
}

module.exports = {
  getUserDataDir, getUserUploadRoot, getUploadRoot, getUserStorage, queueWrite, migrateLegacyData
};
