import { createThumbnailBlob } from '/app-shell/2.0.0-r2/js/media/image-process.js';

const byId = (id) => document.getElementById(id);
const endpoint = `/api/collect/${encodeURIComponent(location.pathname.split('/')[2] || '')}`;
const verify = byId('verify');
const upload = byId('upload');
const notice = byId('notice');
const start = byId('start');
const editor = byId('text');
const pasteError = byId('paste-error');
const queue = [];
const MIB = 1024 * 1024;
let draft = null;
let token;
let info;
let ended = false;
let running = false;

const { formatBytes } = window.ClipboardUtils;

async function readJson(response) {
  return response.json().catch(() => ({}));
}

async function refresh(password) {
  byId('refresh').classList.add('hidden');
  try {
    if (password !== undefined) {
      const response = await fetch(`${endpoint}/verify`, {
        method: 'POST', credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });
      const data = await readJson(response);
      if (!response.ok) return handleError(response.status, data.error || '验证失败，请稍后重试');
      token = data.token;
      byId('password').value = '';
    }
    const response = await fetch(endpoint, {
      credentials: 'omit', cache: 'no-store', headers: token ? { 'X-Collection-Token': token } : {}
    });
    const data = await readJson(response);
    if (!response.ok) return handleError(response.status, data.error || '读取链接失败，请稍后重试');
    if (data.requirePassword) return requestPassword();
    info = data;
    notice.textContent = '';
    verify.classList.add('hidden');
    byId('title').textContent = info.name || '发送内容';
    byId('description').textContent = info.description;
    byId('limit').textContent = `${info.uploadMaxFileSizeMiB} MiB`;
    upload.classList.remove('hidden');
    updateLimits();
    renderQueue();
    return true;
  } catch (error) {
    console.error('读取链接失败', error);
    notice.textContent = '读取链接失败，请检查网络后重试。';
    byId('refresh').classList.remove('hidden');
    return false;
  }
}

function handleError(status, reason) {
  if (status === 404 || status === 410) end(reason);
  else {
    notice.textContent = reason;
    if (status !== 401) byId('refresh').classList.remove('hidden');
  }
  return false;
}

function requestPassword(reason = '') {
  token = null;
  info = null;
  notice.textContent = reason;
  byId('title').textContent = '发送内容';
  byId('description').textContent = '';
  upload.classList.add('hidden');
  verify.classList.remove('hidden');
  byId('password').focus();
  return false;
}

function end(reason) {
  ended = true;
  notice.textContent = reason;
  verify.classList.add('hidden');
  byId('picker').classList.add('hidden');
  start.classList.add('hidden');
  for (const item of queue) {
    if (item.state === 'pending') setStatus(item, 'stopped', '已停止，未发送');
  }
  renderQueue();
}

function updateLimits() {
  if (!info || ended) return;
  byId('quota').textContent = `${info.remainingFiles} 项 · ${formatBytes(info.remainingBytes)}`;
  const seconds = Math.max(0, Math.ceil((info.expiresAt - Date.now()) / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  byId('time').textContent = hours ? `${hours} 时 ${minutes} 分` : `${minutes} 分 ${seconds % 60} 秒`;
  if (!seconds) end('链接已过期');
  else if (!info.remainingFiles || !info.remainingBytes) end('收取额度已满');
}

function addFiles(files) {
  if (!info || running || ended) return;
  pasteError.textContent = '';
  for (const file of files) {
    const item = addItem(file);
    item.row.querySelector('strong').textContent = file.name;
    item.row.querySelector('.size').textContent = formatBytes(file.size);
    if (file.type.startsWith('image/')) {
      const preview = new Image();
      preview.alt = '';
      preview.onload = () => URL.revokeObjectURL(preview.src);
      preview.onerror = () => {
        URL.revokeObjectURL(preview.src);
        preview.remove();
      };
      preview.src = URL.createObjectURL(file);
      item.row.prepend(preview);
    }
  }
  renderQueue();
}

function updateText() {
  pasteError.textContent = '';
  const text = editor.value;
  if (!text.trim()) {
    if (draft) removeItem(draft);
    return;
  }
  const wasPending = draft?.state === 'pending';
  if (!draft) draft = addItem();
  draft.text = text;
  draft.size = new Blob([text]).size;
  draft.row.querySelector('strong').textContent = `文字 · ${text.length} 字符`;
  draft.row.querySelector('.size').textContent = formatBytes(draft.size);
  if (wasPending) return renderSummary();
  setStatus(draft, 'pending', '待发送');
  renderQueue();
}

function addItem(file) {
  const row = document.createElement('li');
  row.innerHTML = '<div><strong></strong><small><span class="size"></span> · <span class="status-text"></span></small><progress max="100" hidden></progress></div>';
  const item = { file, size: file?.size, row, status: row.querySelector('.status-text'), progress: row.querySelector('progress') };
  setStatus(item, 'pending', '待发送');
  queue.push(item);
  byId('queue').append(row);
  return item;
}

function removeItem(item) {
  if (item === draft) draft = null;
  queue.splice(queue.indexOf(item), 1);
  item.row.remove();
  renderQueue();
}

function setStatus(item, state, text) {
  item.state = state;
  item.row.className = state;
  item.status.textContent = text;
  item.progress.hidden = state !== 'uploading';
}

function renderSummary() {
  const total = queue.reduce((sum, item) => sum + item.size, 0);
  const success = queue.filter((item) => item.state === 'success').length;
  byId('summary').textContent = queue.length
    ? `共 ${queue.length} 项 · ${formatBytes(total)} · 已发送 ${success} 项` : '尚未添加内容';
  const tooLong = draft?.state === 'pending' && draft.text.length > info?.textMessageMaxLength;
  start.disabled = running || ended || tooLong || !queue.some((item) => item.state === 'pending');
  if (draft?.state === 'pending') {
    draft.status.textContent = tooLong ? `最多 ${info.textMessageMaxLength} 字符` : '待发送';
    draft.row.classList.toggle('failed', tooLong);
  }
}

function renderQueue() {
  renderSummary();
  for (const id of ['choose', 'camera', 'uploader', 'text', 'paste']) byId(id).disabled = running;
  start.textContent = running ? '发送中…' : '开始发送';

  for (const item of queue) {
    item.row.querySelectorAll('button').forEach((button) => button.remove());
    const action = (label, fn) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-small btn-secondary';
      button.textContent = label;
      button.addEventListener('click', fn);
      item.row.append(button);
    };
    if (item.state === 'uploading') {
      action('取消', () => {
        item.cancelled = true;
        item.xhr?.abort();
      });
    } else if (!ended && item.state !== 'success') {
      if (!running && item.state !== 'pending') action('重试', () => sendQueue([item]));
      action('移除', () => {
        if (item === draft) editor.value = '';
        removeItem(item);
      });
    }
  }
}

async function sendQueue(items) {
  running = true;
  renderQueue();
  try {
    if (!await refresh()) return;
    for (const item of items) {
      updateLimits();
      if (ended || !info) break;
      if (!queue.includes(item)) continue;
      if (item.file && item.size > info.uploadMaxFileSizeMiB * MIB) {
        setStatus(item, 'failed', `单个文件不能超过 ${info.uploadMaxFileSizeMiB} MiB`);
        continue;
      }
      if (item.size > info.remainingBytes) {
        setStatus(item, 'failed', '超过剩余容量');
        continue;
      }
      item.cancelled = false;
      item.progress.value = 0;
      setStatus(item, 'uploading', '准备中…');
      renderQueue();
      const uploaderName = byId('uploader').value.trim();
      const body = item.file
        ? await fileForm(item.file, uploaderName)
        : JSON.stringify({ type: 'text', content: item.text, uploaderName });
      if (item.cancelled || ended) {
        setStatus(item, 'stopped', item.cancelled ? '已取消' : '已停止，未发送');
        continue;
      }
      const { status, data } = await sendItem(item, body);
      item.xhr = null;
      if (data?.success) {
        setStatus(item, 'success', '发送成功');
        if (item === draft) {
          editor.value = '';
          draft = null;
        }
        info.remainingFiles = data.remainingFiles;
        info.remainingBytes = data.remainingBytes;
        updateLimits();
      } else if (item.cancelled) {
        setStatus(item, 'stopped', '已取消');
      } else {
        const reason = data?.error || '未收到结果，重试可能重复投递';
        setStatus(item, 'failed', reason);
        if (status === 401) return requestPassword(reason);
        if ([404, 410, 429].includes(status)) return handleError(status, reason);
        if ((status === 409 || status === 413) && !await refresh()) return;
      }
    }
  } finally {
    running = false;
    renderQueue();
  }
}

async function fileForm(file, uploaderName) {
  const thumb = file.type.startsWith('image/') ? await createThumbnailBlob(file) : null;
  const form = new FormData();
  form.append('file', file);
  form.append('uploaderName', uploaderName);
  if (thumb && thumb !== file) {
    form.append('type', 'image');
    form.append('thumbnail', thumb, `preview.${thumb.type.split('/')[1] || 'webp'}`);
  } else {
    form.append('type', 'file');
  }
  return form;
}

function sendItem(item, body) {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    item.xhr = xhr;
    xhr.open('POST', `${endpoint}/upload`);
    xhr.responseType = 'json';
    if (!item.file) xhr.setRequestHeader('Content-Type', 'application/json');
    if (token) xhr.setRequestHeader('X-Collection-Token', token);
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.round(event.loaded * 100 / event.total);
      item.progress.value = percent;
      item.status.textContent = percent === 100 ? '正在保存…' : `发送中 ${percent}%`;
    };
    xhr.onloadend = () => resolve({ status: xhr.status, data: xhr.response });
    xhr.send(body);
  });
}

async function pasteClipboard() {
  if (!navigator.clipboard?.read && !navigator.clipboard?.readText) {
    showPasteHelp('当前浏览器不支持一键粘贴。');
    return;
  }
  const files = [];
  const texts = [];
  try {
    if (navigator.clipboard.read) {
      for (const item of await navigator.clipboard.read()) {
        // 复制网页图片时，同一项可能还包含图片地址，只取一种表示。
        const type = item.types.find((type) => type.startsWith('image/'));
        if (type) {
          const blob = await item.getType(type);
          files.push(new File([blob], `粘贴图片-${files.length + 1}.${type.split('/')[1]}`, { type }));
        } else if (item.types.includes('text/plain')) {
          const blob = await item.getType('text/plain');
          texts.push(await blob.text());
        }
      }
    } else {
      texts.push(await navigator.clipboard.readText());
    }
  } catch (error) {
    if (error.name !== 'NotAllowedError' && error.name !== 'NotFoundError') throw error;
    showPasteHelp('无法读取剪贴板。');
    return;
  }
  if (!info || running || ended) return;
  if (files.length) addFiles(files);
  const text = texts.join('\n');
  if (text) insertText(text);
  if (!files.length && !text) showPasteHelp('剪贴板里没有可用的文字或图片。');
}

function showPasteHelp(reason) {
  pasteError.textContent = reason + '请在输入框中手动粘贴，或点「选择文件」添加图片。';
  editor.focus();
}

function insertText(text) {
  editor.focus();
  editor.setRangeText(text, editor.selectionStart, editor.selectionEnd, 'end');
  updateText();
}

verify.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = verify.querySelector('button');
  button.disabled = true;
  await refresh(byId('password').value);
  button.disabled = false;
});
byId('refresh').onclick = () => refresh();
start.onclick = () => sendQueue(queue.filter((item) => item.state === 'pending'));
editor.addEventListener('input', updateText);
byId('paste').onclick = pasteClipboard;
byId('choose').onclick = () => byId('files').click();
byId('camera').onclick = () => byId('photo').click();
for (const id of ['files', 'photo']) {
  byId(id).onchange = ({ target }) => {
    addFiles(target.files);
    target.value = '';
  };
}
document.addEventListener('dragover', (event) => {
  event.preventDefault();
  byId('drop').classList.add('over');
});
document.addEventListener('dragleave', () => byId('drop').classList.remove('over'));
document.addEventListener('drop', (event) => {
  event.preventDefault();
  byId('drop').classList.remove('over');
  addFiles(event.dataTransfer.files);
});
document.addEventListener('paste', (event) => {
  if (!info || running || ended || !event.clipboardData || event.target instanceof HTMLInputElement) return;
  const { files } = event.clipboardData;
  if (files.length) {
    event.preventDefault();
    addFiles(files);
  } else if (event.target !== editor) {
    const text = event.clipboardData.getData('text/plain');
    if (text) {
      event.preventDefault();
      insertText(text);
    }
  }
});

setInterval(updateLimits, 1000);
setInterval(() => {
  if (info && !running && !ended && !document.hidden) refresh();
}, 30000);
refresh();
