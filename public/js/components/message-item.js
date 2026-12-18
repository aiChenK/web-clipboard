/**
 * 消息卡片 DOM 渲染组件 (文本、图片懒加载、音视频/文件)
 */

import { state } from '../state.js';
import { authFetch } from '../api.js';
import { copyTextToClipboard, copyImageToClipboard, copyOriginalImageWithFallback } from '../media/clipboard.js';

export function createMessageElement(msg, {
  isFavoritesView = false,
  searchKeyword = '',
  onOpenTextViewer,
  onOpenImageViewer,
  onOpenRemark,
  onOpenShare,
  onToggleFavorite,
  onMoveGroup,
  onDelete,
  messageActions = [],
  onToggleSelection,
  onToast,
  imageObserver
} = {}) {
  const utils = window.ClipboardUtils;
  const messageEl = document.createElement('div');
  messageEl.className = 'message';
  if (msg.favorite) {
    messageEl.classList.add('favorited');
  }
  messageEl.dataset.id = msg.id;

  const headerEl = document.createElement('div');
  headerEl.className = 'message-header';

  const timeEl = document.createElement('span');
  timeEl.className = 'message-time';
  timeEl.textContent = utils ? utils.formatTime(msg.timestamp) : new Date(msg.timestamp).toLocaleString();
  headerEl.appendChild(timeEl);

  const choice = document.createElement('label');
  choice.className = 'message-choice';
  choice.innerHTML = '<input type="checkbox"><span></span>';
  const checkbox = choice.querySelector('input');
  checkbox.setAttribute('aria-label', `选择 ${timeEl.textContent} 的消息`);
  checkbox.addEventListener('change', () => onToggleSelection(msg.id));
  headerEl.appendChild(choice);

  const tools = document.createElement('div');
  tools.className = 'message-tools';
  tools.innerHTML = `
    <button type="button" class="icon-button message-delete-action" aria-label="删除消息" title="删除消息">
      <svg class="icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M5 6l1 13a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7"/></svg>
    </button>
    <button type="button" class="icon-button message-favorite-action">
      <svg class="icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2.6 3.03 6.16 6.81.97-4.93 4.8 1.17 6.78L12 18.1l-6.08 3.21 1.17-6.78-4.93-4.8 6.81-.97Z"/></svg>
    </button>
    <button type="button" class="icon-button message-share-btn" aria-label="分享" title="分享">
      <svg class="icon" width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="2.8"/><circle cx="6" cy="12" r="2.8"/><circle cx="18" cy="19" r="2.8"/><path d="M8.5 10.6 15.5 6.5M8.5 13.4l7 4.1"/></svg>
    </button>
    <button type="button" class="icon-button message-remark-action">
      <svg class="icon" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M17.5 3.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4Z"/></svg>
    </button>
  `;
  tools.querySelector('.message-delete-action').addEventListener('click', () => onDelete?.(msg.id));
  const favoriteBtn = tools.querySelector('.message-favorite-action');
  updateFavoriteButton(favoriteBtn, msg.favorite);
  favoriteBtn.addEventListener('click', () => onToggleFavorite?.(msg.id));
  tools.querySelector('.message-share-btn').addEventListener('click', () => onOpenShare?.(msg));

  const remarkBtn = tools.querySelector('.message-remark-action');
  updateRemarkButton(remarkBtn, msg.remark);
  remarkBtn.addEventListener('click', () => onOpenRemark?.(msg));

  const body = document.createElement('div');
  body.className = 'message-body';
  const actionsEl = document.createElement('div');
  actionsEl.className = 'message-actions';
  const primaryActionClass = 'btn btn-secondary message-primary-action';
  const copyIcon = '<svg class="icon" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="12.5" height="12.5" rx="2.5"/><path d="M15.5 5V4.9A1.9 1.9 0 0 0 13.6 3H5.4A2.4 2.4 0 0 0 3 5.4v8.2a1.9 1.9 0 0 0 1.9 1.9H5"/></svg>';

  // 根据类型渲染内容主体
  if (msg.type === 'text') {
    const contentEl = document.createElement('div');
    contentEl.className = 'message-content text';
    if (utils) {
      contentEl.innerHTML = utils.renderSmartText(msg.content, searchKeyword);
    } else {
      // utils.js 加载失败时的安全回退：纯文本渲染，绝不直接 innerHTML 消息内容
      contentEl.textContent = msg.content;
    }

    const lines = (msg.content || '').split('\n').length;
    const isLongByContent = lines > 6 || (msg.content && msg.content.length > 220);

    if (isLongByContent) {
      contentEl.classList.add('is-collapsed');
      contentEl.title = '点击查看完整内容';
      contentEl.addEventListener('click', (e) => {
        if (e.target.tagName.toLowerCase() === 'a') return;
        if (onOpenTextViewer) onOpenTextViewer(msg);
      });
    }

    body.appendChild(contentEl);

    requestAnimationFrame(() => {
      if (contentEl.scrollHeight > 185 && !contentEl.classList.contains('is-collapsed')) {
        contentEl.classList.add('is-collapsed');
        contentEl.title = '点击查看完整内容';
        contentEl.addEventListener('click', (e) => {
          if (e.target.tagName.toLowerCase() === 'a') return;
          if (onOpenTextViewer) onOpenTextViewer(msg);
        });
        if (!actionsEl.querySelector('.message-view-action')) {
          const dynamicViewBtn = document.createElement('button');
          dynamicViewBtn.className = 'btn btn-secondary message-view-action';
          dynamicViewBtn.textContent = '查看';
          dynamicViewBtn.title = '查看完整内容';
          dynamicViewBtn.addEventListener('click', () => onOpenTextViewer && onOpenTextViewer(msg));
          actionsEl.insertBefore(dynamicViewBtn, actionsEl.firstChild);
        }
      }
    });

    if (isLongByContent) {
      const viewBtn = document.createElement('button');
      viewBtn.className = 'btn btn-secondary message-view-action';
      viewBtn.textContent = '查看';
      viewBtn.title = '查看完整内容';
      viewBtn.addEventListener('click', () => onOpenTextViewer && onOpenTextViewer(msg));
      actionsEl.appendChild(viewBtn);
    }

    const copyBtn = document.createElement('button');
    copyBtn.className = primaryActionClass;
    const onlyLink = contentEl.childNodes.length === 1 && contentEl.firstElementChild?.matches('.message-link');
    if (onlyLink) contentEl.classList.add('link-only');
    copyBtn.innerHTML = copyIcon + (onlyLink ? '复制链接' : '复制');
    copyBtn.addEventListener('click', () => copyTextToClipboard(msg.content, onToast));
    actionsEl.appendChild(copyBtn);

  } else if (msg.type === 'image') {
    const imageData = utils ? utils.getImageContent(msg.content) : msg.content;
    const wrapper = document.createElement('div');
    wrapper.className = 'message-content image';

    const placeholder = document.createElement('div');
    placeholder.className = 'image-placeholder';
    placeholder.textContent = '图片加载中...';

    const img = document.createElement('img');
    img.alt = 'image';
    img.className = 'message-image loading';
    img.dataset.src = imageData.thumbnail;
    img.dataset.messageId = msg.id;
    img.dataset.favorite = msg.favorite ? '1' : '0';
    img.loading = 'lazy';
    img.decoding = 'async';

    img.addEventListener('load', () => {
      img.classList.remove('loading');
      placeholder.classList.add('hidden');
      if (state.shouldStickToBottom) {
        const list = document.getElementById('messages-list');
        if (list) list.scrollTop = list.scrollHeight;
      }
    });

    img.addEventListener('error', () => {
      placeholder.textContent = '图片加载失败';
      img.classList.add('hidden');
    });

    img.addEventListener('click', () => onOpenImageViewer && onOpenImageViewer(msg));

    wrapper.appendChild(placeholder);
    wrapper.appendChild(img);

    if (imageObserver) {
      imageObserver.observe(img);
    } else {
      img.src = imageData.thumbnail;
    }

    body.appendChild(wrapper);

    if (imageData.hasOriginal) {
      const copyThumbBtn = document.createElement('button');
      copyThumbBtn.className = 'btn btn-secondary';
      copyThumbBtn.textContent = '复制缩略图';
      copyThumbBtn.addEventListener('click', () => {
        copyImageToClipboard(imageData.thumbnail, {
          successToast: '缩略图已复制到剪贴板',
          failureToast: '复制缩略图失败',
          messageId: msg.id
        }, onToast);
      });

      const copyOriginalBtn = document.createElement('button');
      copyOriginalBtn.className = primaryActionClass;
      copyOriginalBtn.innerHTML = copyIcon + '复制原图';
      copyOriginalBtn.addEventListener('click', () => copyOriginalImageWithFallback(msg, onToast));
      actionsEl.append(copyOriginalBtn, copyThumbBtn);
    } else {
      const copyImageBtn = document.createElement('button');
      copyImageBtn.className = primaryActionClass;
      copyImageBtn.innerHTML = copyIcon + '复制图片';
      copyImageBtn.addEventListener('click', () => {
        copyImageToClipboard(imageData.thumbnail, {
          successToast: '图片已复制到剪贴板',
          failureToast: '复制图片失败',
          messageId: msg.id
        }, onToast);
      });
      actionsEl.appendChild(copyImageBtn);
    }

  } else if (msg.type === 'file') {
    const fileData = utils ? utils.getFileContent(msg.content) : msg.content;
    const contentEl = document.createElement('div');
    contentEl.className = 'message-content file';
    const isPdf = fileData.mimeType === 'application/pdf' || /\.pdf$/i.test(fileData.name);
    contentEl.innerHTML = `
      <svg class="file-icon" width="35" height="41" viewBox="0 0 35 41" fill="none" aria-hidden="true">
        <path d="M7 1h13l11 11v24a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3Z"
          fill="currentColor" fill-opacity=".07" stroke="currentColor" stroke-opacity=".6" stroke-width="1.4"/>
        <path d="M20 1v8a3 3 0 0 0 3 3h8" stroke="currentColor" stroke-opacity=".6" stroke-width="1.4"/>
        <rect y="18" width="29" height="15" rx="3" fill="currentColor"/>
        <text x="14.5" y="29" text-anchor="middle"></text>
      </svg>`;
    contentEl.classList.toggle('pdf', isPdf);
    const extension = fileData.name.match(/\.([a-z0-9]{1,4})$/i)?.[1];
    contentEl.querySelector('text').textContent = isPdf ? 'PDF' : extension?.toUpperCase() || 'FILE';
    const nameEl = document.createElement('div');
    nameEl.className = 'file-name';
    if (utils && searchKeyword) {
      nameEl.innerHTML = utils.highlightText(fileData.name, searchKeyword);
    } else {
      nameEl.textContent = fileData.name;
    }

    const metaEl = document.createElement('div');
    metaEl.className = 'file-meta';
    const sizeStr = utils ? utils.formatFileSize(fileData.size) : `${fileData.size} B`;
    const fileType = isPdf ? 'PDF 文档' : fileData.mimeType;
    metaEl.textContent = fileType ? `${sizeStr} · ${fileType}` : sizeStr;
    metaEl.title = fileData.mimeType;

    contentEl.appendChild(nameEl);
    contentEl.appendChild(metaEl);

    // 音视频预览通过 authFetch 携带鉴权头。
    const mediaUrl = `/api/messages/${msg.id}/file-download`;

    async function fetchAuthenticatedBlobUrl(targetUrl) {
      try {
        const response = await authFetch(targetUrl);
        if (!response.ok) throw new Error(`加载失败: ${response.status}`);
        const blob = await response.blob();
        return URL.createObjectURL(blob);
      } catch (err) {
        console.error('媒体资源加载失败:', err);
        return null;
      }
    }

    // 如果是音频文件，内联音频播放器（小体积，渲染时即预取）
    if (fileData.mimeType && fileData.mimeType.startsWith('audio/')) {
      const audioEl = document.createElement('audio');
      audioEl.controls = true;
      audioEl.className = 'message-audio';
      fetchAuthenticatedBlobUrl(mediaUrl).then((blobUrl) => {
        if (blobUrl) {
          audioEl._blobUrl = blobUrl;
          audioEl.src = blobUrl;
        } else {
          audioEl.remove();
        }
      });
      contentEl.appendChild(audioEl);
    }

    // 如果是视频文件，懒加载播放器：避免渲染列表即整段下载大视频
    if (fileData.mimeType && fileData.mimeType.startsWith('video/')) {
      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'btn btn-secondary';
      loadBtn.textContent = '▶ 加载视频';

      const videoEl = document.createElement('video');
      videoEl.controls = true;
      videoEl.preload = 'none';
      videoEl.className = 'message-video hidden';

      loadBtn.addEventListener('click', async () => {
        if (videoEl._blobUrl || loadBtn.disabled) return;
        loadBtn.disabled = true;
        loadBtn.textContent = '视频加载中...';
        const blobUrl = await fetchAuthenticatedBlobUrl(mediaUrl);
        if (blobUrl) {
          videoEl._blobUrl = blobUrl;
          videoEl.src = blobUrl;
          loadBtn.classList.add('hidden');
          videoEl.classList.remove('hidden');
          videoEl.play().catch(() => {});
        } else {
          loadBtn.disabled = false;
          loadBtn.textContent = '▶ 重新加载视频';
        }
      });

      contentEl.appendChild(loadBtn);
      contentEl.appendChild(videoEl);
    }

    body.appendChild(contentEl);
  }

  if (msg.collectionSource) {
    const source = document.createElement('div');
    source.className = 'message-source';
    const { name, uploaderName } = msg.collectionSource;
    source.textContent = ['来自上传', name, uploaderName].filter(Boolean).join(' · ');
    body.prepend(source);
  }

  if (msg.type === 'file' || (msg.type === 'image' && msg.collectionSource)) {
    const downloadLabel = msg.type === 'image' ? '下载原图' : '下载文件';
    const downloadBtn = document.createElement('button');
    downloadBtn.className = msg.type === 'file' ? primaryActionClass : 'btn btn-secondary';
    downloadBtn.innerHTML = '<svg class="icon" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4"/></svg><span></span>';
    const label = downloadBtn.querySelector('span');
    label.textContent = downloadLabel;
    downloadBtn.addEventListener('click', async () => {
      downloadBtn.disabled = true;
      label.textContent = '准备下载…';
      try {
        const downloadUrl = `/api/messages/${msg.id}/file-download/browser`;
        const response = await authFetch(downloadUrl, { method: 'POST' });
        if (!response.ok) throw new Error(`下载失败: ${response.status}`);

        const link = document.createElement('a');
        link.href = downloadUrl;
        link.download = '';
        document.body.appendChild(link);
        link.click();
        link.remove();
      } catch (err) {
        console.error('文件下载失败:', err);
        if (onToast) onToast('下载失败，请稍后重试');
      } finally {
        downloadBtn.disabled = false;
        label.textContent = downloadLabel;
      }
    });
    actionsEl.appendChild(downloadBtn);
  }

  const groupBtn = document.createElement('button');
  groupBtn.className = 'message-group-action';
  groupBtn.innerHTML = '<svg class="icon" width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18.5v-13A1.5 1.5 0 0 1 4.5 4H9l2.5 3h8A1.5 1.5 0 0 1 21 8.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5Z"/></svg><span></span>';
  updateMessageGroupLabel(groupBtn, msg.groupId);
  groupBtn.setAttribute('aria-haspopup', 'menu');
  groupBtn.setAttribute('aria-controls', 'message-group-menu');
  groupBtn.setAttribute('aria-expanded', 'false');
  groupBtn.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'mouse' && !document.querySelector('.action-menu:popover-open')) {
      onMoveGroup?.(msg, groupBtn);
    }
  });
  // 键盘触发的点击没有鼠标连击次数，打开后将焦点移入菜单。
  groupBtn.addEventListener('click', (event) => onMoveGroup?.(msg, groupBtn, event.detail === 0));
  groupBtn.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      if (onMoveGroup) onMoveGroup(msg, groupBtn, true);
    }
  });
  actionsEl.append(...messageActions);

  const remarkBoxEl = document.createElement('div');
  remarkBoxEl.className = 'message-remark-box' + (msg.remark ? '' : ' hidden');
  remarkBoxEl.title = '点击修改备注';
  remarkBoxEl.innerHTML = `
    <span class="message-remark-label">📝 备注：</span><span class="message-remark-text"></span>
  `;
  const remarkTextEl = remarkBoxEl.querySelector('.message-remark-text');
  if (utils && searchKeyword) {
    remarkTextEl.innerHTML = utils.highlightText(msg.remark || '', searchKeyword);
  } else {
    remarkTextEl.textContent = msg.remark || '';
  }
  remarkBoxEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (onOpenRemark) onOpenRemark(msg);
  });

  body.appendChild(remarkBoxEl);
  messageEl.append(headerEl, groupBtn, tools, body, actionsEl);

  return messageEl;
}

export function updateMessageSelection(row, position) {
  const choice = row.querySelector('.message-choice');
  row.classList.toggle('selected', Boolean(position));
  choice.querySelector('input').checked = Boolean(position);
  choice.querySelector('span').textContent = position || '';
}

export function updateFavoriteButton(button, favorite) {
  button.classList.toggle('active', favorite);
  button.title = favorite ? '取消收藏' : '收藏';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(Boolean(favorite)));
}

export function updateRemarkButton(button, remark) {
  button.title = remark ? '修改备注' : '添加备注';
  button.setAttribute('aria-label', button.title);
}

export function updateMessageGroupLabel(button, groupId) {
  const group = state.groups.find((item) => item.id === groupId);
  button.hidden = state.groups.length === 0;
  button.querySelector('span').textContent = group?.name || '分组';
  const isProtected = Boolean(group?.neverExpire);
  button.classList.toggle('is-protected', isProtected);
  button.title = group ? `移动分组「${group.name}」` : '移动分组';
  if (isProtected) button.title += '（不自动过期）';
  button.setAttribute('aria-label', button.title);
}
