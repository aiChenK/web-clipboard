/**
 * Web Clipboard 前端主入口模块 (ES Module 架构胶水层)
 */

import {
  TOP_LOAD_THRESHOLD,
  LARGE_IMAGE_THRESHOLD_BYTES,
  HD_COMPRESS_MAX_EDGE,
  STORAGE_KEYS
} from './js/config.js';

import { CollectionModal } from './js/components/collection-modal.js';
import { BatchActions } from './js/batch-actions.js';
import { MessageSelection } from './js/selection.js';
import { PluginManager } from './js/plugin-manager.js';
import { state } from './js/state.js';
import { getClientId } from './js/client.js';

import {
  authFetch,
  fetchAuthStatus,
  login as apiLogin,
  fetchMessages,
  fetchFavorites,
  sendTextMessage,
  uploadMediaWithProgress,
  toggleFavorite as apiToggleFavorite,
  deleteMessage as apiDeleteMessage,
  batchMessages,
  clearAllMessages as apiClearAll
} from './js/api.js';

import {
  initSocketConnection,
  connectSocket,
  disconnectSocket
} from './js/socket.js';

import {
  compressImageToBlob,
  createThumbnailBlob,
  prepareMediaForUpload
} from './js/media/image-process.js';

import {
  ImageViewerModal,
  TextViewerModal,
  RemarkModal,
  ImageChoiceModal
} from './js/components/modals.js';

import {
  ShareModal,
  ShareListModal
} from './js/components/share-modal.js';

import {
  createMessageElement,
  updateFavoriteButton,
  updateRemarkButton,
  updateMessageSelection,
  updateMessageGroupLabel
} from './js/components/message-item.js';

import { bindActionMenu } from './js/components/action-menu.js';
import { GroupControls } from './js/components/groups.js';

// ========== DOM 元素引用 ==========
const authSection = document.getElementById('auth-section');
const chatSection = document.getElementById('chat-section');
const authTitle = document.getElementById('auth-title');
const usernameInput = document.getElementById('username-input');
const passwordInput = document.getElementById('password-input');
const authBtn = document.getElementById('auth-btn');
const authError = document.getElementById('auth-error');
const messagesList = document.getElementById('messages-list');
const olderMessagesControl = document.getElementById('older-messages-control');
const loadOlderMessagesBtn = document.getElementById('load-older-messages');
const favoritesList = document.getElementById('favorites-list');
const textInput = document.getElementById('text-input');
const sendTextBtn = document.getElementById('send-text');
const pasteTextBtn = document.getElementById('paste-text');
const imageInput = document.getElementById('image-input');
const fileInput = document.getElementById('file-input');
const clearAllBtn = document.getElementById('clear-all');
const logoutBtn = document.getElementById('logout-btn');
const clearCacheBtn = document.getElementById('clear-cache-btn');
const currentUserEl = document.getElementById('current-user');
const settingsMenu = document.getElementById('settings-menu');
const confirmModal = document.getElementById('confirm-modal');
const connectionStatus = document.getElementById('connection-status');
const messageCount = document.getElementById('message-count');
const uploadLimitInfo = document.getElementById('upload-limit-info');
const toastEl = document.getElementById('toast');
const imageProcessingState = document.getElementById('image-processing-state');
const tabs = document.querySelectorAll('.tab[data-tab]');
const dropZone = document.getElementById('drop-zone');
const dropOverlay = document.getElementById('drop-overlay');

// 搜索与分类 DOM
const searchBarPanel = document.getElementById('search-bar-panel');
const searchInput = document.getElementById('search-input');
const searchClearBtn = document.getElementById('search-clear-btn');
const searchPillsRow = document.getElementById('search-pills-row');
const searchPills = searchPillsRow.querySelectorAll('.search-pill');
const searchResultCount = document.getElementById('search-result-count');
const messageFilters = document.getElementById('message-filters');
const messageSource = messageFilters.querySelector('form').elements.source;
const sourceTag = document.getElementById('source-tag');
const collectionTag = document.getElementById('collection-tag');
let selectedCollection = null;
const filterCount = document.getElementById('filter-count');
const hideFavorites = document.getElementById('hide-favorites');
const hideGrouped = document.getElementById('hide-grouped');

const uploadProgressContainer = document.getElementById('upload-progress-container');
const uploadProgressFill = document.getElementById('upload-progress-fill');
const uploadProgressText = document.getElementById('upload-progress-text');
const uploadProgressPercent = document.getElementById('upload-progress-percent');
const uploadProgressCancel = document.getElementById('upload-progress-cancel');
const limitDurationChk = document.getElementById('limit-duration-chk');
const loginDurationSelect = document.getElementById('login-duration-select');

let expireCheckInterval = null;
let toastTimeout = null;
let uploadNotice = null;
let uploadRefreshTimer;

bindActionMenu(document.getElementById('settings-toggle'), settingsMenu);
const narrowScreen = window.matchMedia('(max-width: 600px)');
const searchPlaceholder = searchInput.placeholder;
function updateSearchPlaceholder() {
  searchInput.placeholder = narrowScreen.matches ? '搜索消息…' : searchPlaceholder;
}
updateSearchPlaceholder();
narrowScreen.addEventListener('change', updateSearchPlaceholder);

function closeActionMenu() {
  document.querySelector('.action-menu:popover-open')?.hidePopover();
}
window.addEventListener('resize', closeActionMenu);
messagesList.addEventListener('scroll', closeActionMenu);
favoritesList.addEventListener('scroll', closeActionMenu);

// ========== 提示与通知 ==========
export function showToast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.remove('hidden');
  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toastEl.classList.add('hidden');
  }, 3000);
}

// ========== 实例化弹窗组件 ==========
const imageViewerModal = new ImageViewerModal({
  modalEl: document.getElementById('image-viewer'),
  onToast: showToast
});

const textViewerModal = new TextViewerModal({
  modalEl: document.getElementById('text-viewer'),
  onToast: showToast
});

const remarkModal = new RemarkModal({
  modalEl: document.getElementById('remark-modal'),
  onRemarkSaved: (id, remark) => updateSingleMessageRemark(id, remark),
  onToast: showToast
});

const imageChoiceModal = new ImageChoiceModal();

const shareModal = new ShareModal({
  onToast: showToast,
  onCreationDisabledChange: (disabled) => chatSection.classList.toggle('share-creation-disabled', disabled)
});

const collectionModal = new CollectionModal({
  onToast: showToast,
  onCloseList: () => shareListModal.close(),
  onView: (record) => {
    clearSearch(false);
    selectedCollection = record;
    messageSource.value = 'collection';
    state.isSearchActive = true;
    searchClearBtn?.classList.remove('hidden');
    updateSearchPanelExpansion();
    switchTab('messages');
  }
});

const shareListModal = new ShareListModal({
  collection: collectionModal,
  onToast: showToast
});

// ========== 图片 IntersectionObserver 懒加载与本地缓存 ==========
export const imageObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const img = entry.target;
        if (!img.src) {
          loadImageWithCache(img);
        }
        imageObserver.unobserve(img);
      });
    }, { rootMargin: '200px' })
  : null;

async function loadImageWithCache(img) {
  const url = img.dataset.src;
  if (!url) return;
  if (url.startsWith('data:')) {
    img.src = url;
    return;
  }

  const messageId = img.dataset.messageId;
  const isFavorite = img.dataset.favorite === '1';

  // 1. 优先从本地 IndexedDB 加载
  if (window.ImageCache && messageId) {
    try {
      const cached = await window.ImageCache.getThumbnail(state.userId, messageId);
      if (cached && cached.blob) {
        const objectUrl = URL.createObjectURL(cached.blob);
        img._blobUrl = objectUrl;
        img.src = objectUrl;
        return;
      }
    } catch (e) {
      console.warn('读取本地图片缓存失败:', e);
    }
  }

  // 2. 本地无缓存，通过带鉴权凭据的 authFetch 获取并写入缓存
  try {
    const response = await authFetch(url);
    if (!response.ok) {
      throw new Error(`fetch image failed: ${response.status}`);
    }
    const blob = await response.blob();
    if (window.ImageCache && messageId) {
      await window.ImageCache.setThumbnail(state.userId, messageId, url, blob, blob.type || 'image/webp', isFavorite);
      updateCacheButtonDisplay();
    }
    const objectUrl = URL.createObjectURL(blob);
    img._blobUrl = objectUrl;
    img.src = objectUrl;
  } catch (error) {
    // 降级为无凭证 URL：仅免密模式可命中；带密码模式下原生 img 无法携带鉴权头，
    // 凭证不再进入 URL（避免泄漏到浏览器历史与访问日志），交由 error 事件提示
    img.src = url;
  }
}

// 释放容器中未被销毁的 ObjectURL 避免内存泄露（覆盖 img / audio / video 的懒加载 blob）
function revokeBlobUrls(container) {
  if (!container) return;
  const media = container.querySelectorAll('img, audio, video');
  media.forEach((el) => {
    if (el._blobUrl) {
      URL.revokeObjectURL(el._blobUrl);
      el._blobUrl = null;
    }
  });
}

// ========== 消息列表渲染与 DOM 更新 ==========
function updateTabCounts() {
  groupControls.updateCounts();
}

function updateMessageCount() {
  if (messageCount) {
    if (state.isSearchActive || isFilteringAllMessages()) {
      const list = state.currentTab === 'favorites' ? state.favorites : state.messages;
      messageCount.textContent = `筛选结果: ${list.length}/${state.searchTotal} 条`;
    } else {
      // 分页只加载了最近一页，状态栏与标签页计数都用服务端总数，避免显示「已加载条数」
      messageCount.textContent = state.currentTab === 'favorites' ? `${state.counts.favorites} 条收藏` : `${state.totalMessages} 条消息`;
    }
  }
  if (clearAllBtn) {
    const { clearableCount, scope } = getClearScope();
    clearAllBtn.disabled = state.isInitialLoading || !clearableCount;
    clearAllBtn.title = clearableCount === null
      ? '当前范围的消息数量尚未加载'
      : clearableCount > 0
        ? `将删除「${scope}」中的 ${clearableCount} 条未收藏消息`
        : '没有可清空的未收藏消息';
  }
  updateTabCounts();
}

function renderLoadingState() {
  revokeBlobUrls(messagesList);
  messagesList.innerHTML = '<div class="messages-loading">正在加载消息...</div>';
  updateMessageCount();
}

function renderEmptyState() {
  revokeBlobUrls(messagesList);
  let title = '暂无消息';
  let hint = '发送文字、图片或文件开始使用';
  if (isFilteringAllMessages()) {
    title = '当前筛选条件下暂无消息';
    hint = '试试调整搜索框右侧的筛选选项';
  } else if (state.isSearchActive) {
    title = '未找到匹配的消息';
    hint = '请尝试更换关键词或分类选项';
  }
  messagesList.innerHTML = `
    <div class="empty-state">
      <p>${title}</p>
      <p style="font-size: 0.8rem; margin-top: 8px;">${hint}</p>
    </div>
  `;
  updateMessageCount();
}

function renderMessages({ scrollBottom = false } = {}) {
  renderOlderMessagesControl();
  groupControls.closeMoveMenu();
  if (state.isInitialLoading && state.messages.length === 0) {
    renderLoadingState();
    return;
  }

  if (state.messages.length === 0) {
    renderEmptyState();
    return;
  }

  const fragment = document.createDocumentFragment();
  state.messages.forEach((msg) => {
    fragment.appendChild(createMessageRow(msg));
  });

  revokeBlobUrls(messagesList);
  messagesList.innerHTML = '';
  messagesList.appendChild(fragment);
  if (selection && state.currentTab === 'messages') markSelectedRows();
  updateMessageCount();

  if (scrollBottom) {
    messagesList.scrollTop = messagesList.scrollHeight;
  }
}

function appendSingleMessage(msg, { isLocal = false } = {}) {
  const isNearBottom = messagesList.scrollHeight - messagesList.scrollTop - messagesList.clientHeight < 150;
  const emptyEl = messagesList.querySelector('.empty-state, .messages-loading');
  if (emptyEl) {
    revokeBlobUrls(messagesList);
    messagesList.innerHTML = '';
  }

  const el = createMessageRow(msg);
  el.classList.toggle('just-sent', isLocal);
  messagesList.appendChild(el);
  updateMessageCount();

  if (isNearBottom || state.shouldStickToBottom) {
    messagesList.scrollTop = messagesList.scrollHeight;
  }
}

// ========== 当前视图的有序多选 ==========
let selection = null;
const selectionToggle = document.getElementById('selection-toggle');
const cancelSelection = document.getElementById('selection-cancel');
const batchActions = new BatchActions(submitBatch);
const pluginManager = new PluginManager({
  getSelection: () => syncMessageActions(),
  getMessage: findActiveMessage,
  getViewKey,
  onSelectionDone: () => exitSelection(),
  onToast: showToast
});

selectionToggle.addEventListener('click', () => {
  if (selection) return exitSelection();
  groupControls.closeMoveMenu();
  selection = new MessageSelection(getViewKey());
  chatSection.classList.add('selecting');
  selectionToggle.setAttribute('aria-pressed', 'true');
  syncMessageActions(true);
});

cancelSelection.addEventListener('click', () => exitSelection());

function toggleSelection(id) {
  selection.toggle(id);
  syncMessageActions(true);
}

function activeMessages() {
  return state.currentTab === 'favorites' ? state.favorites : state.messages;
}

function findActiveMessage(id) {
  return activeMessages().find((message) => message.id === id);
}

function activeList() {
  return state.currentTab === 'favorites' ? favoritesList : messagesList;
}

function markSelectedRows() {
  const positions = new Map([...selection.ids].map((id, i) => [id, i + 1]));
  for (const row of activeList().querySelectorAll('.message')) {
    const position = positions.get(row.dataset.id);
    if (position || row.classList.contains('selected')) updateMessageSelection(row, position);
  }
}

function checkActionView() {
  if (selection && selection.viewKey !== getViewKey()) exitSelection(false);
  if (pluginManager.isOpen && pluginManager.current.viewKey !== getViewKey()) pluginManager.close();
}

// 刷新成功或明确收到移除事件后再求交集。执行入口也用这次快照复核。
function syncMessageActions(changed = false) {
  checkActionView();
  if (!selection) {
    const id = pluginManager.current?.messageId;
    if (id && !findActiveMessage(id)) {
      pluginManager.close();
      selectionToggle.focus();
      showToast('消息已变化，请重新确认');
    }
    return;
  }
  const { messages, missing } = selection.reconcile(activeMessages());
  if (missing) {
    pluginManager.close();
    batchActions.close();
    showToast('所选消息已变化，请重新确认');
  }
  batchActions.render(messages);
  const input = messages.map(({ id, type }) => ({ id, type }));
  if (changed || missing) {
    markSelectedRows();
    document.getElementById('selection-count').textContent = `已选 ${messages.length} 条`;
    pluginManager.renderSelectionActions(input);
    if (missing && document.activeElement === document.body) cancelSelection.focus();
  }
  if (!missing) return input;
}

function exitSelection(restoreFocus = true) {
  if (!selection) return;
  selection = null;
  batchActions.render([]);
  pluginManager.close();
  chatSection.classList.remove('selecting');
  selectionToggle.setAttribute('aria-pressed', 'false');
  for (const row of chatSection.querySelectorAll('.message.selected')) updateMessageSelection(row);
  if (restoreFocus) selectionToggle.focus();
}

async function submitBatch(action, groupId) {
  const input = syncMessageActions();
  if (!input?.length) return;
  const current = selection;
  const userId = state.userId;
  const countEl = document.getElementById('selection-count');
  countEl.textContent = '正在处理…';
  chatSection.inert = true;
  let result;
  try {
    result = await batchMessages(action, input.map(({ id }) => id), groupId);
  } catch (error) {
    if (selection === current) {
      countEl.textContent = `已选 ${selection.ids.size} 条`;
      showToast(error.message);
    }
    return;
  } finally {
    chatSection.inert = false;
  }
  if (!state.isAuthenticated || userId !== state.userId) return;
  if (selection === current) exitSelection();
  applyBatch(result);
  const count = action === 'delete' ? result.ids.length : result.messages.length;
  const labels = { move: '已移动', favorite: '已收藏', unfavorite: '已取消收藏', delete: '已删除' };
  showToast(count ? `${labels[action]} ${count} 条消息` : '消息状态无需更改');
}

function applyBatch(result) {
  if (result.action === 'delete') {
    applyClearedMessages(result);
    return refreshGroupView({ scrollBottom: false, preserveHistory: true });
  }
  if (result.action !== 'move') {
    for (const message of result.messages) {
      window.ImageCache?.updateFavoriteStatus(state.userId, message.id, message.favorite);
    }
  }
  return applyMessageChanges(result.messages);
}

function createMessageRow(msg, isFavoritesView = false) {
  return createMessageElement(msg, {
    isFavoritesView,
    searchKeyword: state.searchKeyword,
    onOpenTextViewer: (m) => textViewerModal.open(m),
    messageActions: pluginManager.createMessageActions(msg),
    onToggleSelection: toggleSelection,
    onOpenImageViewer: (m) => selection ? toggleSelection(m.id) : imageViewerModal.open(m),
    onOpenRemark: (m) => {
      if (!selection) remarkModal.open(m);
    },
    onOpenShare: (m) => shareModal.open(m),
    onMoveGroup: (m, button, focus) => groupControls.openMoveMenu(m, button, focus),
    onToggleFavorite: (id) => handleToggleFavorite(id),
    onDelete: (id) => {
      if (window.matchMedia('(max-width: 720px), (any-pointer: coarse), (hover: none)').matches) {
        showConfirmModal('确定删除这条消息吗？', () => handleDeleteMessage(id), {
          hint: '附件和分享将一并删除，无法撤销。'
        });
        return;
      }
      handleDeleteMessage(id);
    },
    onToast: showToast,
    imageObserver
  });
}

function applyMessageChange(message) {
  return applyMessageChanges([message]);
}

function applyMessageChanges(messages) {
  const cursor = state.messagePageCursor;
  const hadMessages = state.messages.length > 0;
  const hadFavorites = state.favorites.length > 0;
  const isFavoritesView = state.currentTab === 'favorites';

  for (const message of messages) {
    const inLoadedRange = !state.hasMoreMessages || !cursor || message.timestamp >= cursor.timestamp;
    updateMessageInList(state.messages, messagesList, message, inLoadedRange && matchesMessageList(message));
    updateMessageInList(state.favorites, isFavoritesView ? favoritesList : null, message, message.favorite && matchesCurrentSearch(message));
  }
  state.messagePageCursor = state.messages[0] || null;
  if (selection || pluginManager.isOpen) syncMessageActions();
  if (isFavoritesView) {
    state.searchTotal = state.favorites.length;
    if (hadFavorites && !state.favorites.length) renderFavorites();
  }
  if (hadMessages && !state.messages.length && !state.isInitialLoading) {
    if (state.hasMoreMessages) return loadInitialMessages({ scrollBottom: false });
    renderEmptyState();
  }
  renderOlderMessagesControl();
  return refreshMessageCounts({ updatePagination: true });
}

function updateMessageInList(messages, container, message, include) {
  const index = messages.findIndex((item) => item.id === message.id);
  if (index === -1 && !include) return;
  const row = container?.querySelector(`.message[data-id="${CSS.escape(message.id)}"]`);

  if (index !== -1 && include) {
    // 事件处理器持有原消息对象，原位更新以保留菜单状态和媒体播放位置。
    messages[index].groupId = message.groupId;
    messages[index].favorite = message.favorite;
    if (row) {
      updateMessageGroupLabel(row.querySelector('.message-group-action'), message.groupId);
      row.classList.toggle('favorited', message.favorite);
      updateFavoriteButton(row.querySelector('.message-favorite-action'), message.favorite);
      const image = row.querySelector('img.message-image');
      if (image) image.dataset.favorite = message.favorite ? '1' : '0';
    }
    return;
  }

  let anchor;
  if (include) {
    const nextIndex = messages.findIndex((item) => item.timestamp > message.timestamp);
    const nextMessage = messages[nextIndex];
    messages.splice(nextIndex === -1 ? messages.length : nextIndex, 0, message);
    if (!container) return;
    anchor = nextMessage && container.querySelector(`.message[data-id="${CSS.escape(nextMessage.id)}"]`);
  } else {
    messages.splice(index, 1);
    if (!row) return;
    anchor = row.nextElementSibling;
  }

  const anchorTop = anchor?.getBoundingClientRect().top;
  const changeTop = include ? anchorTop : row.getBoundingClientRect().bottom;
  const keepAnchor = anchorTop !== undefined && changeTop <= container.getBoundingClientRect().top;
  if (include) {
    container.querySelector('.empty-state, .messages-loading')?.remove();
    container.insertBefore(createMessageRow(message, container === favoritesList), anchor || null);
  } else {
    revokeBlobUrls(row);
    row.remove();
  }
  if (keepAnchor) container.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
}

function removeSingleMessage(id) {
  // 删除会同时经本端调用与 socket 广播到达，第二次已无此消息，据此保证计数只减一次
  const removedMessage = state.messages.find((message) => message.id === id);
  const removedFavorite = state.favorites.find((message) => message.id === id);

  state.messages = state.messages.filter((m) => m.id !== id);
  state.favorites = state.favorites.filter((m) => m.id !== id);

  if (selection || pluginManager.isOpen) syncMessageActions();
  const removed = removedMessage || removedFavorite;
  if (removed && !(getMessageFilters().groupId === 'ungrouped' && removed.groupId)) {
    state.totalMessages = Math.max(state.totalMessages - 1, 0);
    if (removed.favorite) {
      state.totalFavorites = Math.max(state.totalFavorites - 1, 0);
    }
  }

  if (state.currentTab === 'favorites') {
    state.searchTotal = state.favorites.length;
  } else if (removedMessage) {
    state.searchTotal = Math.max(state.searchTotal - 1, 0);
  }
  updateMessageCount();
  updateSearchResultCount();
  groupControls.closeMoveMenu();

  removeMessageRow(messagesList, id, () => {
    if (state.messages.length || state.isInitialLoading) return;
    if (state.hasMoreMessages) {
      loadInitialMessages({ scrollBottom: false });
      return;
    }
    renderOlderMessagesControl();
    renderEmptyState();
  });
  removeMessageRow(favoritesList, id, () => {
    if (!state.favorites.length) renderFavorites();
  });

  if (window.ImageCache) {
    window.ImageCache.deleteThumbnail(state.userId, id);
    updateCacheButtonDisplay();
  }
  refreshMessageCounts();
}

function removeMessageRow(container, id, onEmpty) {
  const row = container?.querySelector(`.message[data-id="${CSS.escape(id)}"]:not(.deleting)`);
  if (!row) return;

  const finish = () => {
    revokeBlobUrls(row);
    if (row.parentElement !== container) return;
    row.remove();
    if (!container.querySelector('.message')) onEmpty();
  };

  if (!row.offsetHeight || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    finish();
    return;
  }

  const { height, paddingTop, paddingBottom, borderBottomWidth, opacity, transform } = getComputedStyle(row);
  row.inert = true;
  row.classList.add('deleting');
  const animation = row.animate([
    { height, paddingTop, paddingBottom, borderBottomWidth, opacity, transform },
    {
      height: '0px',
      paddingTop: '0px',
      paddingBottom: '0px',
      borderBottomWidth: '0px',
      opacity: 0,
      transform: 'translateX(-8px)'
    }
  ], { duration: 220, easing: 'ease-in-out', fill: 'forwards' });
  animation.finished.then(finish, finish);
}

function applyFavorite({ message }) {
  window.ImageCache?.updateFavoriteStatus(state.userId, message.id, message.favorite);
  return applyMessageChange(message);
}

function updateSingleMessageRemark(id, remark) {
  const updateDom = (container) => {
    if (!container) return;
    const msgEl = container.querySelector(`.message[data-id="${CSS.escape(id)}"]`);
    if (msgEl) {
      const remarkBtn = msgEl.querySelector('.message-remark-action');
      if (remarkBtn) updateRemarkButton(remarkBtn, remark);
      const remarkBox = msgEl.querySelector('.message-remark-box');
      if (remarkBox) {
        remarkBox.classList.toggle('hidden', !remark);
        const textSpan = remarkBox.querySelector('.message-remark-text');
        if (textSpan) textSpan.textContent = remark || '';
      }
    }
  };

  updateDom(messagesList);
  updateDom(favoritesList);

  const m = state.messages.find((item) => item.id === id);
  if (m) m.remark = remark;
  const f = state.favorites.find((item) => item.id === id);
  if (f) f.remark = remark;
}

// ========== 收藏标签页 ==========
function renderFavorites() {
  groupControls.closeMoveMenu();
  if (!favoritesList) return;
  if (state.favorites.length === 0) {
    revokeBlobUrls(favoritesList);
    favoritesList.innerHTML = `
      <div class="empty-state">
        <p>${state.isSearchActive ? '未找到符合条件的收藏消息' : '暂无收藏'}</p>
        <p style="font-size: 0.8rem; margin-top: 8px;">${state.isSearchActive ? '请尝试更换关键词或分类选项' : '点击消息旁的 ☆ 收藏重要内容'}</p>
      </div>
    `;
    return;
  }

  const fragment = document.createDocumentFragment();
  state.favorites.forEach((msg) => {
    fragment.appendChild(createMessageRow(msg, true));
  });

  revokeBlobUrls(favoritesList);
  favoritesList.innerHTML = '';
  favoritesList.appendChild(fragment);
  if (selection && state.currentTab === 'favorites') markSelectedRows();
}

async function loadFavorites() {
  const viewKey = getViewKey();
  try {
    const data = await fetchFavorites({
      keyword: state.searchKeyword,
      category: state.searchCategory,
      source: messageSource.value,
      collectionId: selectedCollection?.id,
      groupId: state.currentGroup
    });
    if (!state.isAuthenticated || viewKey !== getViewKey()) return;
    state.favorites = data.messages || [];
    state.counts = data.counts;
    if (state.currentTab === 'favorites') state.searchTotal = Number.isFinite(data.total) ? data.total : (data.messages ? data.messages.length : 0);
    updateMessageCount();
    updateSearchResultCount();
    if (state.currentTab === 'favorites') {
      syncMessageActions();
      renderFavorites();
    }
  } catch (error) {
    console.error('加载收藏失败:', error);
  }
}

async function handleToggleFavorite(id) {
  const userId = state.userId;
  try {
    const msgInList = state.messages.find((m) => m.id === id);
    const msgInFav = state.favorites.find((f) => f.id === id);
    const isCurrentlyFav = msgInList ? Boolean(msgInList.favorite) : Boolean(msgInFav);
    const newStatus = !isCurrentlyFav;

    const res = await apiToggleFavorite(id, newStatus);
    if (!state.isAuthenticated || state.userId !== userId) return;
    await applyFavorite(res);
    showToast(newStatus ? '已添加收藏' : '已取消收藏');
  } catch (error) {
    showToast('收藏操作失败');
    console.error(error);
  }
}

async function handleDeleteMessage(id) {
  try {
    await apiDeleteMessage(id);
    removeSingleMessage(id);
    showToast('已删除消息');
  } catch (error) {
    showToast(error.message || '删除消息失败');
  }
}

const groupControls = new GroupControls({
  onChange: () => switchTab(state.currentTab, state.currentGroup),
  onMessageMoved: applyMessageChange,
  onToast: showToast,
  onConfirm: showConfirmModal
});

// 主列表和清空共用分组范围，收藏列表仍独立查询全部收藏。
function getMessageFilters() {
  const all = state.currentGroup === 'all' && !selectedCollection;
  return {
    source: messageSource.value,
    collectionId: selectedCollection?.id,
    groupId: all && hideGrouped.checked ? 'ungrouped' : state.currentGroup,
    excludeFavorites: all && hideFavorites.checked,
    keyword: state.searchKeyword,
    category: state.searchCategory
  };
}

function getViewKey() {
  return JSON.stringify([state.userId, state.currentTab, getMessageFilters()]);
}

async function refreshGroupView({ scrollBottom = true, preserveHistory = false } = {}) {
  if (!state.isAuthenticated) return;
  renderMessageFilters();
  await Promise.all([loadInitialMessages({ scrollBottom, preserveHistory }), loadFavorites()]);
}

async function receiveMessage(message, { isLocal = false } = {}) {
  if (!state.messages.some((item) => item.id === message.id) && matchesMessageList(message)) {
    state.messages.push(message);
    if (state.currentTab === 'messages') state.searchTotal += 1;
    appendSingleMessage(message, { isLocal });
    updateSearchResultCount();
  }
  if (!message.collectionSource) return refreshMessageCounts();

  // 批量投递时逐条显示消息，合并连续的计数和管理列表查询。
  clearTimeout(uploadRefreshTimer);
  uploadRefreshTimer = setTimeout(() => {
    if (!state.isAuthenticated) return;
    refreshMessageCounts();
    if (collectionModal.list.offsetHeight) collectionModal.loadList();
  }, 250);
}

async function refreshMessageCounts({ updatePagination = false } = {}) {
  const viewKey = getViewKey();
  try {
    const data = await fetchMessages({ ...getMessageFilters(), limit: 1 });
    if (!state.isAuthenticated || viewKey !== getViewKey()) return;
    applyMessageCounts(data);
    if (state.currentTab === 'messages') {
      state.searchTotal = data.total;
      if (updatePagination) {
        state.hasMoreMessages = state.messagePageCursor !== null && state.messages.length < data.total;
        renderOlderMessagesControl();
      }
    }
    updateMessageCount();
    updateSearchResultCount();
  } catch (error) {
    console.error('刷新消息计数失败:', error);
  }
}

let countedGroupId = null;

function applyMessageCounts(data) {
  countedGroupId = getMessageFilters().groupId;
  state.totalMessages = data.totalMessages;
  state.totalFavorites = data.totalFavorites;
  state.counts = data.counts;
}

function applyClearedMessages(data) {
  const removedIds = new Set(data.ids);
  state.messages = state.messages.filter((message) => !removedIds.has(message.id));
  state.favorites = state.favorites.filter((message) => !removedIds.has(message.id));
  syncMessageActions();
  state.messagePageCursor = state.messages[0] || null;
  if (!state.messages.length) state.hasMoreMessages = false;
  if (window.ImageCache) {
    for (const id of removedIds) window.ImageCache.deleteThumbnail(state.userId, id);
    updateCacheButtonDisplay();
  }
}

// ========== 数据加载与分页 ==========
async function loadInitialMessages({ scrollBottom = true, preserveHistory = false } = {}) {
  const viewKey = getViewKey();
  checkActionView();
  state.isInitialLoading = true;
  renderMessages();

  try {
    const data = await fetchMessages(getMessageFilters());
    if (!state.isAuthenticated || viewKey !== getViewKey()) return;
    const page = data.messages || [];
    if (preserveHistory) {
      const messages = new Map(state.messages.filter(matchesMessageList).map((message) => [message.id, message]));
      for (const message of page) messages.set(message.id, message);
      state.messages = [...messages.values()].sort((a, b) => a.timestamp - b.timestamp);
    } else {
      state.messages = page;
    }
    if (state.currentTab === 'messages') syncMessageActions();
    applyMessageCounts(data);
    // 批量移除后首页可能补入更早的消息，游标以合并后的首条为准。
    state.hasMoreMessages = preserveHistory ? state.messages.length < data.total : Boolean(data.hasMore);
    state.messagePageCursor = state.messages[0] || null;
    if (state.currentTab === 'messages') state.searchTotal = data.total;
    updateSearchResultCount();

    renderUploadLimit(data.uploadMaxFileSizeMiB);
    groupControls.renderExpiry?.(data.expireHours);
  } catch (error) {
    console.error('加载消息失败:', error);
    showToast('加载消息失败');
  } finally {
    if (viewKey === getViewKey()) {
      state.isInitialLoading = false;
      renderMessages({ scrollBottom });
    }
  }
}

function renderOlderMessagesControl() {
  if (!loadOlderMessagesBtn) return;
  olderMessagesControl.classList.toggle('hidden', !state.hasMoreMessages || !state.messagePageCursor || !state.messages.length);
  loadOlderMessagesBtn.disabled = state.isInitialLoading || state.isLoadingOlder;
  loadOlderMessagesBtn.textContent = state.isLoadingOlder ? '正在加载更早消息…' : '加载更早消息';
}

async function loadOlderMessages() {
  const cursor = state.messagePageCursor;
  if (state.isInitialLoading || state.isLoadingOlder || !state.hasMoreMessages || !cursor) return;
  state.isLoadingOlder = true;
  renderOlderMessagesControl();

  const viewKey = getViewKey();
  const prevScrollHeight = messagesList.scrollHeight;
  const prevScrollTop = messagesList.scrollTop;

  try {
    const data = await fetchMessages({
      ...getMessageFilters(),
      before: cursor.timestamp,
      beforeId: cursor.id
    });
    if (!state.isAuthenticated || viewKey !== getViewKey()) return;
    const existingIds = new Set(state.messages.map((message) => message.id));
    const page = data.messages || [];
    const olderMessages = page.filter((message) => !existingIds.has(message.id));
    state.hasMoreMessages = Boolean(data.hasMore);
    state.messagePageCursor = page[0] || null;

    if (olderMessages.length > 0) {
      state.messages = [...olderMessages, ...state.messages];
      const fragment = document.createDocumentFragment();
      olderMessages.forEach((msg) => {
        fragment.appendChild(createMessageRow(msg));
      });
      messagesList.insertBefore(fragment, messagesList.firstChild);
      updateMessageCount();
      // 保持相对视口位置
      messagesList.scrollTop = prevScrollTop + (messagesList.scrollHeight - prevScrollHeight);
    }
  } catch (err) {
    console.error('加载更早消息失败:', err);
    showToast('加载更早消息失败');
  } finally {
    state.isLoadingOlder = false;
    renderOlderMessagesControl();
  }
}

loadOlderMessagesBtn?.addEventListener('click', loadOlderMessages);

if (messagesList) {
  messagesList.addEventListener('scroll', () => {
    if (messagesList.scrollTop <= TOP_LOAD_THRESHOLD && messagesList.scrollHeight > messagesList.clientHeight) {
      loadOlderMessages();
    }
  });
}

// ========== 缓存统计与按钮更新 ==========
async function updateCacheButtonDisplay() {
  if (!clearCacheBtn || !window.ImageCache) return;
  try {
    const stats = await window.ImageCache.getCacheStats(state.userId);
    clearCacheBtn.title = `本地图片缓存: ${stats.count} 张 (${stats.formattedSize})`;
    if (stats.count > 0) {
      clearCacheBtn.textContent = `清理缓存 (${stats.formattedSize})`;
    } else {
      clearCacheBtn.textContent = '清理缓存';
    }
  } catch {
    clearCacheBtn.textContent = '清理缓存';
  }
}

let pendingConfirmation = null;

confirmModal.addEventListener('click', (event) => {
  if (event.target === confirmModal) confirmModal.close();
});

confirmModal.addEventListener('close', () => {
  const onConfirm = pendingConfirmation;
  pendingConfirmation = null;
  if (confirmModal.returnValue === 'confirm') onConfirm();
});

function showConfirmModal(message, onConfirm, { hint = '' } = {}) {
  if (pendingConfirmation) return;
  if (!confirmModal.showModal) {
    if (window.confirm(message)) onConfirm();
    return;
  }

  document.getElementById('modal-message').textContent = message;
  const modalHint = document.getElementById('modal-hint');
  modalHint.textContent = hint;
  modalHint.classList.toggle('hidden', !hint);
  pendingConfirmation = onConfirm;
  confirmModal.returnValue = '';
  confirmModal.showModal();
}

if (clearCacheBtn) {
  clearCacheBtn.addEventListener('click', async () => {
    if (!window.ImageCache) return;
    try {
      const stats = await window.ImageCache.getCacheStats(state.userId);
      if (stats.count === 0) {
        showToast('当前本地无图片缓存');
        return;
      }
      showConfirmModal(
        `确定要清理本地图片缓存吗？\n当前已缓存 ${stats.count} 张图片，共占用 ${stats.formattedSize}。`,
        async () => {
          try {
            await window.ImageCache.clearAllThumbnails();
            revokeBlobUrls(messagesList);
            if (favoritesList) revokeBlobUrls(favoritesList);
            await updateCacheButtonDisplay();
            showToast('本地图片缓存已清理');
          } catch {
            showToast('清理缓存失败');
          }
        },
        {
          hint: '提示：清理后不影响云端消息，但刷新页面或再次查看时将重新从服务端下载。'
        }
      );
    } catch {
      showToast('获取缓存信息失败');
    }
  });
}

// ========== 上传队列与媒体处理 ==========
function renderUploadLimit(maxSizeMiB) {
  if (uploadLimitInfo && maxSizeMiB) {
    uploadLimitInfo.textContent = `单个文件上限 ${maxSizeMiB} MiB`;
  }
}

function updateUploadProgress(percent, filename) {
  if (!uploadProgressContainer) return;
  uploadProgressContainer.classList.remove('hidden');
  if (uploadProgressFill) uploadProgressFill.style.width = `${percent}%`;
  if (uploadProgressPercent) uploadProgressPercent.textContent = `${percent}%`;
  if (uploadProgressText) uploadProgressText.textContent = `正在上传 ${filename}...`;
}

function hideUploadProgress() {
  if (!uploadProgressContainer) return;
  uploadProgressContainer.classList.add('hidden');
  if (uploadProgressFill) uploadProgressFill.style.width = '0%';
  if (uploadProgressPercent) uploadProgressPercent.textContent = '0%';
  state.currentXhr = null;
}

if (uploadProgressCancel) {
  uploadProgressCancel.addEventListener('click', () => {
    if (state.currentXhr) {
      state.currentXhr.abort();
      showToast('已取消上传');
    }
    hideUploadProgress();
  });
}

async function processUploadQueue() {
  if (state.isUploading || state.uploadQueue.length === 0) return;
  state.isUploading = true;

  const item = state.uploadQueue.shift();
  try {
    updateUploadProgress(0, item.filename);

    const formData = new FormData();
    formData.append('type', item.type);
    formData.append('groupId', item.groupId || '');
    formData.append('file', item.file, item.filename);
    if (item.thumbnailBlob) {
      formData.append('thumbnail', item.thumbnailBlob, `thumb-${item.filename}.webp`);
    }
    if (item.remark) {
      formData.append('remark', item.remark);
    }
    if (state.currentMode === 'multi' && state.userId) {
      formData.append('userId', state.userId);
    }

    const res = await uploadMediaWithProgress({
      formData,
      onProgress: (percent) => updateUploadProgress(percent, item.filename),
      onAbortRef: (xhr) => { state.currentXhr = xhr; }
    });

    if (res.message) await receiveMessage(res.message, { isLocal: true });
  } catch (err) {
    if (err.message !== '上传已取消') {
      console.error('文件上传错误:', err);
      showToast(err.message || '上传文件失败');
    }
  } finally {
    hideUploadProgress();
    state.isUploading = false;
    if (state.uploadQueue.length > 0) {
      processUploadQueue();
    }
  }
}

async function enqueueFilesForUpload(fileList) {
  if (!fileList || fileList.length === 0) return;
  const groupId = state.currentGroup === 'all' ? null : state.currentGroup;
  const files = Array.from(fileList);

  // 1. 预处理并区分大图与常规文件
  const largeImages = [];
  const normalFiles = [];
  state.setImageProcessing(true);
  for (const sourceFile of files) {
    const { file, type } = await prepareMediaForUpload(sourceFile, showToast);
    if (type === 'image' && file.size > LARGE_IMAGE_THRESHOLD_BYTES) {
      largeImages.push(file);
    } else {
      normalFiles.push({ file, type });
    }
  }
  state.setImageProcessing(false);

  // 2. 超大图片统一弹窗询问策略
  let choice = 'compress';
  if (largeImages.length > 0) {
    const totalMB = (largeImages.reduce((sum, item) => sum + item.size, 0) / (1024 * 1024)).toFixed(1);
    choice = await imageChoiceModal.confirm(largeImages.length, totalMB);
    if (choice === 'cancel') return;
  }

  // 3. 加入队列
  state.setImageProcessing(true);
  for (const { file, type } of normalFiles) {
    const thumbnailBlob = type === 'image' ? await createThumbnailBlob(file) : null;
    state.uploadQueue.push({
      type,
      file,
      filename: file.name || 'file',
      thumbnailBlob,
      remark: '',
      groupId
    });
  }

  for (const f of largeImages) {
    let uploadFile = f;
    let thumbBlob = null;

    if (choice === 'compress') {
      const compressedBlob = await compressImageToBlob(f, HD_COMPRESS_MAX_EDGE, 0.92);
      uploadFile = new File([compressedBlob], f.name, { type: 'image/webp' });
      thumbBlob = await createThumbnailBlob(compressedBlob);
    } else {
      // 原始无损上传，但生成缩略图供列表秒开
      thumbBlob = await createThumbnailBlob(f);
    }

    state.uploadQueue.push({
      type: 'image',
      file: uploadFile,
      filename: uploadFile.name || 'image',
      thumbnailBlob: thumbBlob,
      remark: '',
      groupId
    });
  }
  state.setImageProcessing(false);

  processUploadQueue();
}

// ========== 文本发送与输入交互 ==========
async function handleSendText() {
  const content = textInput.value.trim();
  if (!content) return;

  sendTextBtn.disabled = true;
  try {
    const res = await sendTextMessage({ content, remark: '', groupId: state.currentGroup === 'all' ? null : state.currentGroup });
    textInput.value = '';
    textInput.style.height = 'auto';

    if (res.message) await receiveMessage(res.message, { isLocal: true });
  } catch (err) {
    showToast(err.message || '发送失败');
  } finally {
    sendTextBtn.disabled = false;
    textInput.focus();
  }
}

if (sendTextBtn) sendTextBtn.addEventListener('click', handleSendText);

function resizeTextInput() {
  textInput.style.height = 'auto';
  textInput.style.height = Math.min(textInput.scrollHeight, 200) + 'px';
}

if (textInput) {
  textInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    // Safari 确认输入法候选词时，isComposing 可能已为 false。
    if (e.isComposing || e.keyCode === 229) return;

    e.preventDefault();
    sendTextBtn.click();
  });

  textInput.addEventListener('input', resizeTextInput);
  document.getElementById('insert-newline')?.addEventListener('click', () => {
    const { selectionStart, selectionEnd, maxLength } = textInput;
    if (textInput.value.length - (selectionEnd - selectionStart) >= maxLength) return;
    textInput.setRangeText('\n', selectionStart, selectionEnd, 'end');
    textInput.focus();
    resizeTextInput();
  });
}

if (pasteTextBtn) {
  pasteTextBtn.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        textInput.value = text;
        textInput.focus();
        resizeTextInput();
      }
    } catch {
      showToast('无法读取剪贴板，请手动粘贴');
    }
  });
}

if (imageInput) {
  imageInput.addEventListener('change', (e) => {
    enqueueFilesForUpload(e.target.files);
    imageInput.value = '';
  });
}

if (fileInput) {
  fileInput.addEventListener('change', (e) => {
    enqueueFilesForUpload(e.target.files);
    fileInput.value = '';
  });
}

// 粘贴文件与图片
document.addEventListener('paste', (e) => {
  if (pluginManager.isOpen || batchActions.dialog.open || confirmModal.open || collectionModal.modal.offsetHeight) return;
  const items = e.clipboardData && e.clipboardData.items;
  if (!items) return;

  const files = [];
  for (let i = 0; i < items.length; i++) {
    if (items[i].kind === 'file') {
      const file = items[i].getAsFile();
      if (file) files.push(file);
    }
  }

  if (files.length > 0) {
    e.preventDefault();
    enqueueFilesForUpload(files);
  }
});

// 拖拽文件上传
let dragCounter = 0;
if (dropZone) {
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (pluginManager.isOpen || batchActions.dialog.open || confirmModal.open || collectionModal.modal.offsetHeight) return;
    dragCounter++;
    if (dropOverlay) dropOverlay.classList.remove('hidden');
  });

  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0 && dropOverlay) {
      dropOverlay.classList.add('hidden');
      dragCounter = 0;
    }
  });

  window.addEventListener('dragover', (e) => e.preventDefault());

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    if (dropOverlay) dropOverlay.classList.add('hidden');

    if (pluginManager.isOpen || batchActions.dialog.open || confirmModal.open || collectionModal.modal.offsetHeight) return;
    const dt = e.dataTransfer;
    if (dt && dt.files && dt.files.length > 0) {
      enqueueFilesForUpload(dt.files);
    }
  });
}

// ========== 搜索与分类浏览控制器 ==========
let searchDebounceTimer = null;

function filterStorageKey(input) {
  return `${STORAGE_KEYS.MESSAGE_FILTERS}:${state.userId || ''}:${input.id}`;
}

function renderMessageFilters() {
  const visible = state.currentTab === 'messages' && state.currentGroup === 'all' && !selectedCollection;
  hideFavorites.parentElement.classList.toggle('hidden', !visible);
  hideGrouped.parentElement.classList.toggle('hidden', !visible);
  const sourceActive = messageSource.value !== 'all';
  const count = Number(sourceActive) + (visible ? Number(hideFavorites.checked) + Number(hideGrouped.checked) : 0);
  messageFilters.classList.toggle('active', count > 0);
  filterCount.classList.toggle('hidden', count === 0);
  filterCount.textContent = count;
  document.getElementById('source-tags').classList.toggle('hidden', !sourceActive);
  const sourceLabel = messageFilters.querySelector('input[name="source"]:checked').labels[0];
  sourceTag.textContent = `${sourceLabel.textContent.trim()} ×`;
  collectionTag.classList.toggle('hidden', !selectedCollection);
  if (selectedCollection) {
    collectionTag.textContent = `${selectedCollection.name || '未命名'} · ${selectedCollection.id.slice(0, 8)} ×`;
  }
  clearAllBtn.classList.toggle('hidden', sourceActive);
}

function isFilteringAllMessages() {
  return state.currentTab === 'messages' && state.currentGroup === 'all' && !selectedCollection &&
    (hideFavorites.checked || hideGrouped.checked);
}

function changeSource(source, keepOpen = false) {
  messageSource.value = source;
  selectedCollection = null;
  if (!keepOpen) messageFilters.open = false;
  renderMessageFilters();
  executeSearch();
}

sourceTag.addEventListener('click', () => changeSource('all'));
collectionTag.addEventListener('click', () => changeSource('collection'));
messageFilters.addEventListener('change', ({ target }) => {
  if (target.name === 'source') return changeSource(target.value, target.matches(':focus-visible'));
  localStorage.setItem(filterStorageKey(target), String(target.checked));
  renderMessageFilters();
  loadInitialMessages();
});

function closeFiltersOutside(event) {
  if (!messageFilters.contains(event.target)) messageFilters.open = false;
}

document.addEventListener('click', closeFiltersOutside);
document.addEventListener('focusin', closeFiltersOutside);
messageFilters.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && messageFilters.open) {
    event.stopPropagation();
    messageFilters.open = false;
    messageFilters.querySelector('summary').focus();
  }
});

function hasActiveFilter() {
  const hasKw = Boolean(state.searchKeyword && state.searchKeyword.trim());
  const hasCat = Boolean(state.searchCategory && state.searchCategory !== 'all');
  return hasKw || hasCat || messageSource.value !== 'all';
}

function updateSearchResultCount() {
  if (!searchResultCount) return;
  if (!hasActiveFilter() && !isFilteringAllMessages()) {
    searchResultCount.classList.add('hidden');
    return;
  }
  const count = state.searchTotal || 0;
  searchResultCount.textContent = `共 ${count} 条`;
  searchResultCount.classList.remove('hidden');
}

function matchesMessageList(msg) {
  const { groupId, excludeFavorites } = getMessageFilters();
  if (excludeFavorites && msg.favorite) return false;
  if (groupId === 'ungrouped' && msg.groupId) return false;
  return matchesCurrentSearch(msg);
}

// 注意：本函数与服务端 src/storage.js 的 isVideoMessage/matchesKeyword 存在等价实现，修改时需同步
function matchesCurrentSearch(msg) {
  if (state.currentGroup !== 'all' && msg.groupId !== state.currentGroup) return false;
  if (messageSource.value === 'self' && msg.collectionSource) return false;
  if (messageSource.value === 'collection' && !msg.collectionSource) return false;
  if (selectedCollection && msg.collectionSource?.id !== selectedCollection.id) return false;
  if (!hasActiveFilter()) return true;
  const category = state.searchCategory || 'all';
  const keyword = (state.searchKeyword || '').trim().toLowerCase();

  // 1. 分类匹配
  if (category !== 'all') {
    if (category === 'text' && msg.type !== 'text') return false;
    if (category === 'image' && msg.type !== 'image') return false;
    const isVideo = msg.type === 'file' && msg.content && (
      (typeof msg.content.mimeType === 'string' && msg.content.mimeType.toLowerCase().startsWith('video/')) ||
      /\.(mp4|mov|webm|mkv|avi|m4v|flv|wmv)$/i.test(msg.content.name || '')
    );
    if (category === 'video' && !isVideo) return false;
    if (category === 'file' && (msg.type !== 'file' || isVideo)) return false;
  }

  // 2. 关键词匹配
  if (keyword) {
    if (msg.remark && typeof msg.remark === 'string' && msg.remark.toLowerCase().includes(keyword)) return true;
    if (msg.type === 'text' && typeof msg.content === 'string' && msg.content.toLowerCase().includes(keyword)) return true;
    const source = msg.collectionSource;
    if (source && [source.name, source.uploaderName].some((text) => typeof text === 'string' && text.toLowerCase().includes(keyword))) return true;
    if ((msg.type === 'file' || msg.type === 'image') && msg.content && typeof msg.content.name === 'string' && msg.content.name.toLowerCase().includes(keyword)) return true;
    return false;
  }

  return true;
}

function updateSearchPanelExpansion() {
  if (!searchBarPanel) return;
  if (hasActiveFilter() || (searchInput && document.activeElement === searchInput)) {
    searchBarPanel.classList.add('is-expanded');
  } else {
    searchBarPanel.classList.remove('is-expanded');
  }
}

function clearSearch(reload = true) {
  clearTimeout(searchDebounceTimer);
  selectedCollection = null;
  messageSource.value = 'all';
  renderMessageFilters();
  if (searchInput) {
    searchInput.value = '';
    searchInput.blur();
  }
  if (searchClearBtn) {
    searchClearBtn.classList.add('hidden');
  }
  state.searchKeyword = '';
  state.searchCategory = 'all';
  state.isSearchActive = false;
  checkActionView();

  if (searchBarPanel) {
    searchBarPanel.classList.remove('is-expanded');
  }

  if (searchPills) {
    searchPills.forEach((p) => p.classList.toggle('active', p.dataset.category === 'all'));
  }
  if (searchResultCount) {
    searchResultCount.classList.add('hidden');
  }

  if (reload) executeSearch();
}

function executeSearch() {
  const keyword = searchInput ? searchInput.value.trim() : '';
  state.searchKeyword = keyword;
  state.isSearchActive = hasActiveFilter();
  checkActionView();

  if (searchClearBtn) {
    searchClearBtn.classList.toggle('hidden', !state.isSearchActive);
  }
  updateSearchPanelExpansion();

  if (state.currentTab === 'messages') {
    loadInitialMessages();
  } else {
    loadFavorites();
  }
}

function handleSearchInput() {
  const keyword = searchInput ? searchInput.value.trim() : '';
  state.searchKeyword = keyword;
  state.isSearchActive = hasActiveFilter();
  checkActionView();

  if (searchClearBtn) {
    searchClearBtn.classList.toggle('hidden', !state.isSearchActive);
  }
  updateSearchPanelExpansion();

  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    executeSearch();
  }, 300);
}

if (searchInput) {
  searchInput.addEventListener('focus', () => {
    if (searchBarPanel) searchBarPanel.classList.add('is-expanded');
  });

  searchInput.addEventListener('blur', () => {
    setTimeout(() => {
      if (!searchPillsRow.contains(document.activeElement)) updateSearchPanelExpansion();
    }, 200);
  });

  searchInput.addEventListener('input', handleSearchInput);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
      executeSearch();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      clearSearch();
    }
  });
}

if (searchClearBtn) {
  searchClearBtn.addEventListener('click', () => {
    clearSearch();
  });
}

if (searchPills) {
  searchPills.forEach((pill) => {
    pill.addEventListener('click', () => {
      const category = pill.dataset.category || 'all';
      if (state.searchCategory === category) return;
      state.searchCategory = category;
      searchPills.forEach((p) => p.classList.toggle('active', p.dataset.category === category));
      executeSearch();
    });
  });
}

// ========== 标签页切换 ==========
function switchTab(tabName, groupId = 'all') {
  state.currentTab = tabName;
  state.currentGroup = groupId;
  checkActionView();
  groupControls.render();
  document.querySelector('.tabs .tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.dataset.panel === tabName);
  });
  return refreshGroupView({ preserveHistory: Boolean(selection) });
}

tabs.forEach((tab) => {
  tab.addEventListener('click', () => switchTab(tab.dataset.tab));
});

// ========== 清空未收藏消息 ==========
function getClearScope() {
  const { groupId } = getMessageFilters();
  let scope = '所有消息';
  if (groupId === 'ungrouped') scope = '未分组';
  else if (groupId !== 'all') scope = state.groups.find((group) => group.id === groupId).name;
  // 切换范围后加载失败时，旧计数不能用于确认清空。
  const clearableCount = groupId === countedGroupId ? Math.max(0, state.totalMessages - state.totalFavorites) : null;
  return { groupId, scope, clearableCount };
}

if (clearAllBtn) {
  clearAllBtn.addEventListener('click', () => {
    if (messageSource.value !== 'all') return;
    const { groupId, scope, clearableCount } = getClearScope();
    if (!clearableCount) return;
    const groupHint = groupId === 'ungrouped' ? '已分组的消息全部保留。' : '清空范围内受分组保护的未收藏消息也会被删除。';
    showConfirmModal(
      `确定清空「${scope}」的未收藏消息？\n将删除 ${clearableCount} 条消息，保留范围内的 ${state.totalFavorites} 条收藏。搜索和类型筛选不影响清空范围。`,
      async () => {
        try {
          const res = await apiClearAll(groupId);
          applyClearedMessages(res);
          await refreshGroupView();
          showToast(`已清空 ${res.ids.length} 条未收藏消息`);
        } catch (err) {
          showToast(err.message || '清空失败');
        }
      },
      {
        hint: `${groupHint}被删除消息的附件与分享链接会一并删除，此操作不可撤销。`
      }
    );
  });
}

// ========== 退出登录 ==========
function clearStoredCredentials() {
  localStorage.removeItem(STORAGE_KEYS.PASSWORD);
  localStorage.removeItem(STORAGE_KEYS.USER_ID);
  localStorage.removeItem(STORAGE_KEYS.LOGIN_TIMESTAMP);
}

// 结束首屏引导态：认证结果已知，交给登录区或主界面自行渲染
function endBootState() {
  document.documentElement.removeAttribute('data-boot');
}

// 渲染登录表单：多用户模式展示用户名 + 密码，单用户模式仅密码
function showAuthForm() {
  endBootState();
  const isMulti = state.currentMode === 'multi';

  if (authTitle) {
    authTitle.textContent = isMulti ? '请输入用户名与密码' : '请输入访问密码';
  }

  if (usernameInput) {
    usernameInput.classList.toggle('hidden', !isMulti);
    if (isMulti) {
      usernameInput.value = localStorage.getItem(STORAGE_KEYS.USER_ID) || '';
    }
  }

  if (authError) authError.classList.add('hidden');
  if (authSection) authSection.classList.remove('hidden');
  if (chatSection) chatSection.classList.add('hidden');
  if (passwordInput) passwordInput.value = '';

  const focusEl = isMulti ? usernameInput : passwordInput;
  if (focusEl) focusEl.focus();
}

function logout(showMessage = true) {
  if (confirmModal.open) confirmModal.close();
  pluginManager.close();
  exitSelection(false);
  const prevUserId = state.userId;
  revokeBlobUrls(messagesList);
  if (favoritesList) revokeBlobUrls(favoritesList);

  if (window.ImageCache) {
    window.ImageCache.clearUserThumbnails(prevUserId);
    updateCacheButtonDisplay();
  }

  disconnectSocket();
  clearStoredCredentials();

  if (expireCheckInterval) {
    clearInterval(expireCheckInterval);
    expireCheckInterval = null;
  }

  if (state.isSearchActive) {
    clearSearch(false);
  }
  collectionModal.close();
  shareListModal.close();
  uploadNotice = null;
  clearTimeout(uploadRefreshTimer);

  state.isAuthenticated = false;
  state.messages = [];
  state.hasMoreMessages = false;
  state.messagePageCursor = null;
  state.favorites = [];
  state.groups = [];
  state.currentGroup = 'all';
  groupControls.close();
  groupControls.render();
  countedGroupId = null;
  state.totalMessages = 0;
  state.totalFavorites = 0;
  state.counts = { messages: 0, favorites: 0, groups: {} };
  updateTabCounts();
  state.userId = null;
  state.displayName = '';

  closeActionMenu();
  currentUserEl.textContent = '';
  document.getElementById('settings-user').textContent = '';
  showAuthForm();

  if (showMessage) showToast('已退出登录');
}

if (logoutBtn) logoutBtn.addEventListener('click', () => logout(true));

// ========== 会话有效期检测 ==========
function checkLoginExpiration() {
  const isLimited = localStorage.getItem(STORAGE_KEYS.DURATION_LIMIT) === 'true';
  const loginTimestamp = parseInt(localStorage.getItem(STORAGE_KEYS.LOGIN_TIMESTAMP), 10);
  const sessionMinutes = parseInt(localStorage.getItem(STORAGE_KEYS.SESSION_MINUTES) || '60', 10);

  if (isLimited && loginTimestamp && sessionMinutes) {
    const elapsedMinutes = (Date.now() - loginTimestamp) / (60 * 1000);
    if (elapsedMinutes >= sessionMinutes) {
      showToast('登录会话已过期，请重新登录');
      logout(false);
    }
  }
}

// ========== 应用登录与初始化流 ==========
function enterApp() {
  for (const input of [hideFavorites, hideGrouped]) {
    input.checked = localStorage.getItem(filterStorageKey(input)) === 'true';
  }
  renderMessageFilters();
  endBootState();
  if (authSection) authSection.classList.add('hidden');
  if (chatSection) chatSection.classList.remove('hidden');
  state.isAuthenticated = true;

  if (state.currentMode === 'multi' && state.userId) {
    currentUserEl.textContent = state.displayName || state.userId;
    document.getElementById('settings-user').textContent = currentUserEl.textContent;
  }

  connectSocket();
  shareModal.refreshConfig();
  groupControls.load().then(() => refreshGroupView());
  updateCacheButtonDisplay();

  if (expireCheckInterval) clearInterval(expireCheckInterval);
  expireCheckInterval = setInterval(checkLoginExpiration, 30000);
}

async function handleLogin() {
  const password = passwordInput ? passwordInput.value : '';
  const isMulti = state.currentMode === 'multi';
  const username = isMulti && usernameInput ? usernameInput.value.trim().toLowerCase() : '';

  if (authError) authError.classList.add('hidden');

  if (isMulti && !username) {
    if (authError) {
      authError.textContent = '请输入用户名';
      authError.classList.remove('hidden');
    }
    if (usernameInput) usernameInput.focus();
    return;
  }

  try {
    const res = await apiLogin(username, password);
    if (res.success) {
      state.currentMode = res.mode || 'single';
      state.userId = res.userId || null;
      state.displayName = res.displayName || '';

      if (!res.noPassword) {
        localStorage.setItem(STORAGE_KEYS.PASSWORD, password);
        if (res.userId) {
          localStorage.setItem(STORAGE_KEYS.USER_ID, res.userId);
        }
        localStorage.setItem(STORAGE_KEYS.LOGIN_TIMESTAMP, Date.now().toString());
      }
      enterApp();
    }
  } catch (err) {
    if (authError) {
      authError.textContent = err.message || '用户名或密码错误';
      authError.classList.remove('hidden');
    }
  }
}

if (authBtn) authBtn.addEventListener('click', handleLogin);
if (passwordInput) {
  passwordInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleLogin();
  });
}
if (usernameInput) {
  usernameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && passwordInput) passwordInput.focus();
  });
}

// ========== Socket.IO 实时通信组装 ==========
initSocketConnection({
  onStatusChange: (statusCls, text) => {
    if (connectionStatus) {
      connectionStatus.className = `status ${statusCls}`;
      connectionStatus.textContent = text;
    }
  },
  onNewMessage: (msg) => {
    const isLocal = msg.sourceClientId === getClientId();
    if (msg.collectionSource) {
      const { id, name, uploaderName } = msg.collectionSource;
      const now = Date.now();
      const count = uploadNotice?.id === id && now - uploadNotice.time < 3000 ? uploadNotice.count + 1 : 1;
      uploadNotice = { id, count, time: now };
      showToast(count > 1
        ? [name, `收到 ${count} 条新消息`].filter(Boolean).join(' · ')
        : [msg.type === 'text' ? '收到文字' : '收到上传文件', uploaderName, name].filter(Boolean).join(' · '));
    } else if (!isLocal) {
      showToast(matchesMessageList(msg) ? '收到新消息' : '收到新消息（不符合当前筛选条件）');
    }
    receiveMessage(msg, { isLocal });
  },
  onDeleteMessage: removeSingleMessage,
  onBatchMessages: applyBatch,
  onClearMessages: (data) => {
    applyClearedMessages(data);
    refreshGroupView({ scrollBottom: false, preserveHistory: true });
  },
  onFavoriteMessage: applyFavorite,
  onRemarkMessage: (data) => {
    updateSingleMessageRemark(data.id, data.remark);
    if (hasActiveFilter()) refreshGroupView({ scrollBottom: false, preserveHistory: true });
  },
  onGroupsUpdated: (data) => {
    const previousGroup = state.currentGroup;
    const groupIds = new Set(data.groups.map((group) => group.id));
    const groupRemoved = state.groups.some((group) => !groupIds.has(group.id));
    groupControls.apply(data.groups, data.counts);
    for (const message of [...state.messages, ...state.favorites]) {
      if (!groupIds.has(message.groupId)) message.groupId = null;
    }
    batchActions.syncGroups();
    if (collectionModal.form.offsetHeight) collectionModal.setGroups(collectionModal.fields.groupId.value);
    // 当前分组被删除或整组转回未分组时，旧游标会跳过新进入列表的历史消息。
    const resetPage = previousGroup !== state.currentGroup ||
      (groupRemoved && getMessageFilters().groupId === 'ungrouped');
    refreshGroupView({ scrollBottom: false, preserveHistory: !resetPage });
  },
  onMessageGroup: applyMessageChange,
  onUploadLimit: renderUploadLimit,
  onCollectionConfig: (config) => {
    collectionModal.applyConfig(config);
    if (collectionModal.list.offsetHeight) collectionModal.loadList();
  },
  onShareConfig: (config) => shareModal.applyConfig(config),
  onAuthError: () => {
    showToast('身份验证失效，请重新登录');
    logout(false);
  }
});

// 重连时自动刷新
state.on('socket:reconnect', () => {
  if (state.isAuthenticated && !state.isReconnectRefreshing) {
    state.isReconnectRefreshing = true;
    groupControls.load()
      .then(() => refreshGroupView({ scrollBottom: false }))
      .catch((err) => console.error('重连刷新消息失败:', err))
      .finally(() => { state.isReconnectRefreshing = false; });
  }
});

// 处理图片处理状态指示
state.on('imageProcessingChange', (count) => {
  if (!imageProcessingState) return;
  const isProcessing = count > 0;
  imageProcessingState.classList.toggle('hidden', !isProcessing);
  imageProcessingState.textContent = isProcessing
    ? `图片处理中${count > 1 ? ` (${count})` : ''}...`
    : '';
});

// 原生 dialog 自行处理 Escape，页面弹层优先于多选。
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (pluginManager.isOpen || batchActions.dialog.open || confirmModal.open || e.defaultPrevented || e.repeat) return;
    if (document.querySelector('.action-menu:popover-open')) return;
    if (batchActions.more.getAttribute('aria-expanded') === 'true') {
      batchActions.closeMenu();
      batchActions.more.focus();
      return;
    }
    if (chatSection.inert) return;
    if (selection && !document.querySelector('.modal:not(.hidden), .image-viewer:not(.hidden)')) {
      exitSelection();
      return;
    }
    imageViewerModal.close();
    textViewerModal.close();
    remarkModal.close();
    shareModal.close();
    collectionModal.close();
    shareListModal.close();
    groupControls.close();
  }
});

// ========== 初始化启动流 ==========
async function initApp() {
  // 版本号与认证状态互不依赖，版本号不阻塞首屏判定（串行只会推后登录页/主界面的展示）
  fetch('/api/version')
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      const versionEl = document.getElementById('version');
      if (data && data.version && versionEl) versionEl.textContent = `v${data.version}`;
    })
    .catch(() => { });

  // 检查认证状态
  try {
    const authStatus = await fetchAuthStatus();
    state.currentMode = authStatus.mode || 'single';
    state.requirePassword = Boolean(authStatus.requirePassword);

    const savedPassword = localStorage.getItem(STORAGE_KEYS.PASSWORD);
    const savedUserId = localStorage.getItem(STORAGE_KEYS.USER_ID);
    const isMulti = state.currentMode === 'multi';
    // 多用户模式必须同时具备用户名与密码，缺一即视为残留凭证
    const hasCompleteCredential = Boolean(savedPassword) && (!isMulti || Boolean(savedUserId));

    if (!state.requirePassword) {
      if (logoutBtn) logoutBtn.classList.add('hidden');
      enterApp();
    } else if (hasCompleteCredential) {
      // 进入前静默校验一次，避免带着失效凭证进主界面后每个请求都 401
      try {
        const verified = await apiLogin(isMulti ? savedUserId : '', savedPassword);
        state.currentMode = verified.mode || state.currentMode;
        state.userId = verified.userId || null;
        state.displayName = verified.displayName || '';
        enterApp();
      } catch (verifyError) {
        if (verifyError.status === 429) {
          // 限流只说明请求太频繁，不代表凭证失效，按本地凭证进入即可，
          // 否则用户一分钟内刷新几次就会被踢回登录页并清掉凭证。
          console.warn('静默校验被限流，按本地凭证直接进入');
          state.userId = isMulti ? savedUserId : null;
          enterApp();
        } else {
          console.warn('本地凭证已失效，返回登录页:', verifyError.message);
          clearStoredCredentials();
          showAuthForm();
        }
      }
    } else {
      if (savedPassword || savedUserId) clearStoredCredentials();
      showAuthForm();
    }
  } catch (err) {
    console.error('初始化认证失败，降级显示登录页:', err);
    showAuthForm();
  }
}

// 认证请求可能晚于 load 完成，在启动前就监听，确保新版本能安装预缓存。
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js')
      .then((reg) => reg.update())
      .catch((err) => console.error('ServiceWorker 注册或更新失败:', err));
  });
}

// 启动应用
initApp();
