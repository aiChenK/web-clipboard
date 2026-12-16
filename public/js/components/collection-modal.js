import { collectionRequest } from '../api.js';
import { state } from '../state.js';
import { copyTextToClipboard } from '../media/clipboard.js';

const byId = (id) => document.getElementById(id);
const reasons = {
  owner: '已提前关闭', site: '站点已关闭收文件', group: '接收分组已删除', account: '账号已禁用',
  full: '额度已满', expired: '已过期'
};

export class CollectionModal {
  constructor({ onToast, onView, onCloseList }) {
    this.onCloseList = onCloseList;
    this.onToast = onToast;
    this.onView = onView;
    this.modal = byId('collection-modal');
    this.form = byId('collection-form');
    this.fields = this.form.elements;
    this.result = byId('collection-result');
    this.error = byId('collection-error');
    this.list = byId('collection-list');
    this.trigger = byId('collection-open');
    this.submit = this.form.querySelector('[type="submit"]');
    this.trigger.addEventListener('click', () => this.open());
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.create();
    });
    this.modal.addEventListener('click', (event) => {
      if (event.target === this.modal || event.target.closest('.collection-dismiss')) this.close();
    });
    byId('collection-copy').addEventListener('click', () => copyTextToClipboard(byId('collection-url').value, onToast));
  }

  async open(previous) {
    try {
      const config = await collectionRequest('/config');
      if (!config.enabled) return this.onToast('管理员已关闭收文件');
      this.form.reset();
      this.error.textContent = '';
      this.fields.name.value = previous?.name ?? '';
      this.fields.description.value = previous?.description ?? '';
      const notices = [];
      const maxFiles = previous ? Math.min(previous.maxFiles, config.maxFiles) : config.maxFiles;
      const maxSizeMiB = previous ? Math.min(previous.maxSizeMiB, config.maxSizeMiB) : config.maxSizeMiB;
      if (previous && (previous.maxFiles > config.maxFiles || previous.maxSizeMiB > config.maxSizeMiB)) {
        notices.push('原数量或容量上限超出当前设置，已调整为当前上限。');
      }
      this.fields.maxFiles.value = maxFiles;
      this.fields.maxSizeMiB.value = maxSizeMiB;
      const currentGroup = state.currentGroup === 'all' ? null : state.currentGroup;
      const groupNotice = this.setGroups(previous ? previous.groupId : currentGroup);
      if (groupNotice) notices.push(groupNotice);
      const expireNotice = this.applyConfig(config, previous?.expiresHours ?? config.defaultExpiresHours);
      if (expireNotice) notices.push(expireNotice);
      this.error.textContent = notices.join(' ');
      byId('collection-warning').classList.toggle('hidden', state.currentMode !== 'single' || state.requirePassword);
      byId('collection-title').textContent = previous ? '重新创建收文件链接' : '创建收文件链接';
      this.result.classList.add('hidden');
      this.form.classList.remove('hidden');
      this.modal.classList.remove('hidden');
      this.fields.name.focus();
    } catch (error) {
      this.onToast(error.message);
    }
  }

  setGroups(groupId) {
    const select = this.fields.groupId;
    select.replaceChildren(new Option('未分组', 'ungrouped'));
    for (const group of state.groups) select.add(new Option(group.name, group.id));
    select.value = groupId ?? 'ungrouped';
    if (!select.value) {
      select.add(new Option('请重新选择', ''));
      select.value = '';
      const notice = '原分组已删除，请选择其他分组或未分组。';
      this.error.textContent = notice;
      return notice;
    }
    return '';
  }

  applyConfig(config, hours = Number(this.fields.expiresHours.value) || config.defaultExpiresHours) {
    this.config = config;
    this.trigger.disabled = !config.enabled;
    this.trigger.title = config.enabled ? '创建收文件链接' : '管理员已关闭收文件';
    this.submit.disabled = !config.enabled;
    const { maxFiles, maxSizeMiB, passwordRequired, maxExpiresHours, uploadMaxFileSizeMiB, maxActive } = config;
    const select = this.fields.expiresHours;
    const choices = new Set([1, 6, 24, 72, 168, maxExpiresHours, hours]);
    select.replaceChildren();
    for (const value of [...choices].sort((a, b) => a - b)) {
      if (value <= maxExpiresHours) select.add(new Option(`${value} 小时`, value));
    }
    select.value = Math.min(hours, maxExpiresHours);
    this.fields.maxFiles.max = maxFiles;
    this.fields.maxSizeMiB.max = maxSizeMiB;
    this.fields.password.required = passwordRequired;
    byId('collection-password-label').textContent = passwordRequired ? '访问密码（必填）' : '访问密码（选填）';
    byId('collection-limits').textContent = config.enabled
      ? `每条文字、每张图片或每个文件计为一项。单个文件上限 ${uploadMaxFileSizeMiB} MiB，每个链接最多收取 ${maxFiles} 项、共 ${maxSizeMiB} MiB。同时最多使用 ${maxActive} 个链接。`
      : '管理员已关闭收文件。';
    if (hours > maxExpiresHours) {
      const notice = '原有效期超出当前上限，已调整为最长可选时长。';
      this.error.textContent = notice;
      return notice;
    }
    return '';
  }

  close() {
    this.modal.classList.add('hidden');
    this.fields.password.value = '';
  }

  async create() {
    const { name, description, password, groupId, expiresHours, maxFiles, maxSizeMiB } = this.fields;
    this.submit.disabled = true;
    this.error.textContent = '';
    try {
      const record = await collectionRequest('', 'POST', {
        name: name.value, description: description.value, password: password.value,
        groupId: groupId.value === 'ungrouped' ? null : groupId.value,
        expiresHours: Number(expiresHours.value), maxFiles: maxFiles.valueAsNumber, maxSizeMiB: maxSizeMiB.valueAsNumber
      });
      this.form.classList.add('hidden');
      password.value = '';
      byId('collection-title').textContent = '收文件链接已创建';
      byId('collection-url').value = location.origin + record.url;
      byId('collection-expiry').textContent = `${new Date(record.expiresAt).toLocaleString('zh-CN')} 到期。${record.hasPassword ? '请另行告知上传者访问密码。' : ''}`;
      this.result.classList.remove('hidden');
      byId('collection-copy').focus();
    } catch (error) {
      this.error.textContent = error.message;
    } finally {
      this.submit.disabled = !this.config.enabled;
    }
  }

  async loadList() {
    try {
      const { collections } = await collectionRequest();
      this.list.replaceChildren();
      for (const active of [true, false]) {
        const items = collections.filter((record) => (record.status === 'active') === active);
        const title = document.createElement('h4');
        title.textContent = active ? `进行中 · ${items.length}` : `已结束 · ${items.length}（保留 7 天）`;
        this.list.append(title);
        for (const record of items) this.list.append(this.row(record));
      }
      if (!collections.length) this.list.append('暂无记录，可从主页「收文件」创建链接。');
    } catch (error) {
      this.list.textContent = error.message;
    }
  }

  row(record) {
    const active = record.status === 'active';
    const row = document.createElement('div');
    row.className = 'share-list-item collection-item';
    const title = document.createElement('strong');
    title.textContent = `${record.name || '未命名'} · ${record.id.slice(0, 8)}${record.hasPassword ? ' 🔒' : ''}`;
    const meta = document.createElement('div');
    meta.className = 'share-list-item-meta';
    const time = new Date(record.endedAt || record.expiresAt).toLocaleString('zh-CN');
    const status = active ? '到期' : reasons[record.closeReason || record.status];
    const size = window.ClipboardUtils.formatBytes(record.totalBytes);
    meta.textContent = `${time} ${status} · 已收 ${record.fileCount}/${record.maxFiles} 项 · ${size} / ${record.maxSizeMiB} MiB`;
    const actions = document.createElement('div');
    actions.className = 'share-list-item-actions';
    row.append(title, meta, actions);

    const button = (label, handler, danger = false) => {
      const btn = document.createElement('button');
      btn.className = `btn btn-small ${danger ? 'btn-danger' : 'btn-secondary'}`;
      btn.textContent = label;
      btn.addEventListener('click', handler);
      actions.append(btn);
    };
    button('查看内容', () => {
      this.onCloseList();
      this.onView(record);
    });
    if (active) button('复制链接', () => copyTextToClipboard(location.origin + record.url, this.onToast));
    if (this.config?.enabled !== false) button('重新创建', () => {
      this.onCloseList();
      this.open(record);
    });
    button(active ? '提前关闭' : '删除记录', async () => {
      if (!window.confirm(active ? '确定提前关闭链接？关闭后将无法继续上传。' : '确定删除记录和累计用量？已收到的消息将保留。')) return;
      try {
        await collectionRequest(`/${record.id}${active ? '/close' : ''}`, active ? 'POST' : 'DELETE');
      } catch (error) {
        this.onToast(error.message);
      }
      this.loadList();
    }, true);
    return row;
  }
}
