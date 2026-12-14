import { fetchOriginalImageBlob } from './api.js';
import { ORIGINAL_FETCH_TIMEOUT } from './config.js';
import { writePngToClipboard } from './media/clipboard.js';
import imageStitch from './plugins/image-stitch/index.js';

const PLUGINS = [imageStitch];
const BY_TRIGGER = {
  message: PLUGINS.filter((plugin) => plugin.triggers.includes('message')),
  selection: PLUGINS.filter((plugin) => plugin.triggers.includes('selection'))
};

export class PluginManager {
  constructor({ getSelection, getMessage, getViewKey, onSelectionDone, onToast }) {
    this.getMessage = getMessage;
    this.getViewKey = getViewKey;
    this.getSelection = getSelection;
    this.onSelectionDone = onSelectionDone;
    this.onToast = onToast;
    this.actions = document.getElementById('selection-actions');
    this.dialog = document.getElementById('plugin-dialog');
    this.panel = document.getElementById('plugin-panel');
    this.notice = document.getElementById('plugin-notice');
    this.copy = document.getElementById('plugin-copy');
    this.download = document.getElementById('plugin-download');
    this.canCopy = Boolean(window.ClipboardItem && navigator.clipboard?.write);

    document.getElementById('plugin-back').addEventListener('click', () => this.close());
    this.dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      this.close();
    });
    this.copy.addEventListener('click', () => this.copyResult());
    this.download.addEventListener('click', () => this.downloadResult());
  }

  get isOpen() {
    return this.dialog.open;
  }

  createMessageActions({ id, type }) {
    return this.createButtons('message', [{ id, type }]);
  }

  renderSelectionActions(messages) {
    this.actions.replaceChildren();
    if (!messages.length) {
      this.actions.textContent = '请选择消息';
      return;
    }

    this.actions.append(...this.createButtons('selection', messages));
  }

  createButtons(trigger, messages) {
    const messageId = trigger === 'message' ? messages[0].id : null;
    const buttons = [];
    for (const plugin of BY_TRIGGER[trigger]) {
      if (!plugin.match({ trigger, messages })) continue;
      const button = document.createElement('button');
      button.className = trigger === 'message' ? 'btn btn-secondary' : 'btn btn-primary btn-small';
      button.dataset.pluginId = plugin.id;
      button.textContent = plugin.name;
      button.addEventListener('click', () => this.open(plugin, trigger, button, messageId));
      buttons.push(button);
    }
    return buttons;
  }

  open(plugin, trigger, button, messageId) {
    let messages;
    if (trigger === 'message') {
      const message = this.getMessage(messageId);
      if (!message) {
        this.onToast('消息已变化，请重新确认');
        return;
      }
      messages = [{ id: messageId, type: message.type }];
    } else {
      messages = this.getSelection();
    }
    if (!messages?.length || !plugin.match({ trigger, messages })) return;

    this.current = { trigger, button, messageId, viewKey: this.getViewKey() };
    this.controller = new AbortController();
    const { signal } = this.controller;
    document.getElementById('plugin-title').textContent = plugin.name;
    this.setResult(null);
    this.dialog.showModal();
    try {
      plugin.run({
        trigger,
        messages,
        panel: this.panel,
        signal,
        readOriginal: (id) => {
          if (!messages.some((item) => item.id === id && item.type === 'image')) {
            throw new Error('只能读取本次选中的图片');
          }
          return readOriginal(id, signal);
        },
        setResult: (result) => {
          if (!signal.aborted) this.setResult(result);
        }
      });
    } catch (error) {
      this.close();
      this.onToast(`${plugin.name}启动失败：${error.message}`);
    }
  }

  setResult(result) {
    this.result = result;
    this.download.disabled = !result;
    this.copy.disabled = !result || !this.canCopy;
    this.notice.textContent = result && !this.canCopy ? '当前浏览器不支持复制图片，请下载 PNG' : '';
  }

  async copyResult() {
    const { signal } = this.controller;
    document.getElementById('plugin-back').focus();
    this.copy.disabled = true;
    this.download.disabled = true;
    this.panel.inert = true;
    try {
      await writePngToClipboard(this.result.blob);
    } catch (error) {
      if (!signal.aborted) {
        this.setResult(this.result);
        this.panel.inert = false;
        this.copy.focus();
        this.notice.textContent = '复制失败，请允许写入剪贴板后重试，或下载 PNG';
        console.error('复制图片失败', error);
      }
      return;
    }
    if (signal.aborted) return;
    this.finish(this.result.copyNotice || '图片已复制');
  }

  downloadResult() {
    const link = document.createElement('a');
    const url = URL.createObjectURL(this.result.blob);
    link.href = url;
    link.download = this.result.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    this.finish('已发起下载');
  }

  finish(notice) {
    const { trigger } = this.current;
    this.close();
    if (trigger === 'selection') this.onSelectionDone();
    this.onToast(notice);
  }

  close() {
    if (!this.isOpen) return;
    this.controller.abort();
    this.dialog.close();
    this.panel.inert = false;
    this.panel.replaceChildren();
    this.setResult(null);
    this.current.button.focus();
    this.current = null;
    this.controller = null;
  }
}

async function readOriginal(id, signal) {
  signal.throwIfAborted();
  const request = new AbortController();
  const abort = () => request.abort();
  signal.addEventListener('abort', abort);
  const timer = setTimeout(abort, ORIGINAL_FETCH_TIMEOUT);
  try {
    return await fetchOriginalImageBlob(id, request.signal);
  } catch (error) {
    if (request.signal.aborted && !signal.aborted) throw new Error('读取原图超时');
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
