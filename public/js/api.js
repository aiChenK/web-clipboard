/**
 * API 网络请求模块 (封装鉴权与通信)
 */

import { getClientId } from './client.js';
import { getSocket } from './socket.js';
import { state } from './state.js';

// 统一的带凭证 Fetch 包装器
export async function authFetch(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    mode: 'same-origin',
    headers: { ...options.headers, 'X-Web-Session': state.webSession }
  });
  if (response.status === 401) state.emit('session:invalid');
  return response;
}

export async function updateDisplayName(displayName) {
  const response = await authFetch('/api/auth/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName })
  });
  const data = await response.json().catch((cause) => {
    if (!(cause instanceof SyntaxError)) throw cause;
    throw new Error(`保存显示名失败，服务器响应异常（HTTP ${response.status}）`, { cause });
  });
  if (!response.ok) throw new Error(data?.error || `保存显示名失败（HTTP ${response.status}）`);
  return data;
}

export async function logout(webSession = state.webSession) {
  const response = await fetch('/api/auth/logout', {
    method: 'POST',
    headers: { 'X-Web-Session': webSession }
  });
  if (!response.ok) throw new Error('退出登录失败，请刷新后重试');
}

// 检查服务端认证配置与模式
export async function fetchAuthStatus() {
  const response = await fetch('/api/auth/status');
  if (!response.ok) {
    throw new Error('获取认证状态失败');
  }
  const status = await response.json();
  status.webSession = response.headers.get('X-Web-Session');
  return status;
}

// 登录验证（多用户模式需同时提供用户名）
export async function login(userId, password, duration) {
  const body = { password, duration };
  if (userId) {
    body.userId = userId;
  }

  const response = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Web-Session': 'login' },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || '登录失败');
    if (response.status === 409) error.conflictingSession = response.headers.get('X-Web-Session');
    throw error;
  }
  data.webSession = response.headers.get('X-Web-Session');
  if (!data.noPassword && !data.webSession) throw new Error('服务器未建立会话，请刷新后重试');
  return data;
}

// 分页获取消息列表（支持关键词搜索与分类筛选）
export async function fetchMessages({ before, beforeId, resumeId, limit, keyword, category, source, collectionId, groupId, excludeFavorites, favorites } = {}) {
  const params = new URLSearchParams();
  if (favorites) params.set('paged', 'true');
  if (before != null) params.set('before', before);
  if (beforeId) params.set('beforeId', beforeId);
  if (resumeId) params.set('resumeId', resumeId);
  if (limit) params.set('limit', limit);
  if (groupId && groupId !== 'all') params.set('groupId', groupId);
  if (excludeFavorites) params.set('excludeFavorites', 'true');
  if (keyword) params.set('keyword', keyword);
  if (source && source !== 'all') params.set('source', source);
  if (collectionId) params.set('collectionId', collectionId);
  if (category && category !== 'all') params.set('category', category);

  const response = await authFetch(`/api/${favorites ? 'favorites' : 'messages'}?${params.toString()}`);
  if (!response.ok) {
    throw new Error(`获取消息列表失败: ${response.status}`);
  }
  return response.json();
}

// 发送纯文本消息
export async function sendTextMessage({ content, remark, groupId }) {
  const body = { type: 'text', content, remark, groupId };

  const response = await authFetch('/api/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-client-id': getClientId()
    },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || '发送文本消息失败');
  }
  return data;
}

// 上传媒体/文件 (基于 XHR 支持进度展示与中途取消)
export function uploadMediaWithProgress({ formData, onProgress, onAbortRef }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    if (onAbortRef) onAbortRef(xhr);

    xhr.open('POST', '/api/messages/upload');
    xhr.setRequestHeader('x-client-id', getClientId());

    xhr.setRequestHeader('X-Web-Session', state.webSession);

    if (xhr.upload && onProgress) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          const percent = Math.round((e.loaded / e.total) * 100);
          onProgress(percent, e.loaded, e.total);
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status === 401) state.emit('session:invalid');
      let data;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = { error: '解析响应失败' };
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
      } else {
        reject(new Error(data.error || `上传失败: ${xhr.status}`));
      }
    };

    xhr.onerror = () => reject(new Error('网络错误，上传失败'));
    xhr.onabort = () => reject(new Error('上传已取消'));

    xhr.send(formData);
  });
}

// 获取原图流式二进制 (返回 Blob)
export async function fetchOriginalImageBlob(id, signal) {
  const response = await authFetch(`/api/messages/${id}/image-original`, {
    method: 'GET',
    signal
  });
  if (!response.ok) {
    throw new Error(`获取原图失败: ${response.status}`);
  }
  const blob = await response.blob();
  if (!blob || blob.size === 0) {
    throw new Error('无效的原图数据');
  }
  return blob;
}

// 获取上传资源（缩略图等）流式二进制
export async function fetchUploadBlob(url, signal) {
  const response = await authFetch(url, { method: 'GET', signal });
  if (!response.ok) {
    throw new Error(`获取图片失败: ${response.status}`);
  }
  const blob = await response.blob();
  if (!blob || blob.size === 0) {
    throw new Error('无效的图片数据');
  }
  return blob;
}

// 切换收藏状态
export async function toggleFavorite(id, isFavorite = true) {
  const method = isFavorite ? 'POST' : 'DELETE';
  const response = await authFetch(`/api/messages/${id}/favorite`, {
    method
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || '切换收藏状态失败');
  }
  return data;
}

// 更新消息备注
export async function updateRemark(id, remark) {
  const body = { remark };

  const response = await authFetch(`/api/messages/${id}/remark`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || '更新备注失败');
  }
  return data;
}

// 删除消息
export async function deleteMessage(id) {
  const response = await authFetch(`/api/messages/${id}`, {
    method: 'DELETE'
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || '删除消息失败');
  }
  return data;
}

// 清空未收藏消息
export async function clearAllMessages(groupId) {
  const body = { groupId };

  const response = await authFetch('/api/messages/clear', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || '清空消息失败');
  }
  return data;
}

// 创建分享链接
export async function createShare(params) {
  const response = await authFetch('/api/share', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || '创建分享失败');
  }
  return data;
}

// 获取分享创建配置
export async function fetchShareConfig() {
  const response = await fetch('/api/share/config');
  if (!response.ok) {
    throw new Error('获取分享配置失败');
  }
  return response.json();
}

export async function fetchGroups() {
  const response = await authFetch('/api/groups');
  if (!response.ok) throw new Error('加载分组失败');
  return response.json();
}

export async function saveGroup(id, name, neverExpire) {
  // 缓存中的分组组件可能仍传入完整设置对象。
  const settings = typeof name === 'string' ? { name, neverExpire } : name;
  const response = await authFetch(id ? `/api/groups/${encodeURIComponent(id)}` : '/api/groups', {
    method: id ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '保存分组失败');
  return data;
}

export async function deleteGroup(id) {
  const response = await authFetch(`/api/groups/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '删除分组失败');
  return data;
}

export async function reorderGroups(groupIds) {
  const response = await authFetch('/api/groups/order', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ groupIds })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '保存分组排序失败');
  return data;
}

export async function batchMessages(action, ids, groupId) {
  const response = await authFetch('/api/messages/batch', {
    method: 'POST',
    headers: messageActionHeaders(),
    body: JSON.stringify({ action, ids, groupId })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '批量操作失败');
  return data;
}

export async function moveMessageToGroup(id, groupId) {
  const response = await authFetch(`/api/messages/${encodeURIComponent(id)}/group`, {
    method: 'PATCH',
    headers: messageActionHeaders(),
    body: JSON.stringify({ groupId })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '移动消息失败');
  return data;
}

function messageActionHeaders() {
  const socketId = getSocket()?.id;
  const headers = { 'Content-Type': 'application/json' };
  if (socketId) headers['x-source-socket-id'] = socketId;
  return headers;
}

export async function collectionRequest(path = '', method = 'GET', body) {
  const options = { method };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await authFetch(`/api/collections${path}`, options);
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || '收文件操作失败');
  return result;
}
