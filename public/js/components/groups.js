import { state } from '../state.js';
import { fetchGroups, saveGroup, deleteGroup, moveMessageToGroup } from '../api.js';

const EXPIRED_MESSAGES_HINT = '已超过保留期的未收藏消息会在下一轮自动清理时删除。';

export class GroupControls {
  constructor({ onChange, onMessageMoved, onToast, onConfirm }) {
    this.onChange = onChange;
    this.onMessageMoved = onMessageMoved;
    this.onToast = onToast;
    this.onConfirm = onConfirm;
    this.tabs = document.getElementById('group-tabs');
    this.modal = document.getElementById('group-modal');
    this.form = document.getElementById('group-form');
    this.name = document.getElementById('group-name');
    this.neverExpire = document.getElementById('group-never-expire');
    this.error = document.getElementById('group-error');
    this.save = document.getElementById('group-save');
    this.menu = document.getElementById('message-group-menu');
    this.menuButton = null;
    this.menuCloseTimer = null;

    this.tabs.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-group-id]');
      if (!tab) return;
      state.currentTab = 'messages';
      state.currentGroup = tab.dataset.groupId;
      this.onChange();
    });
    document.getElementById('group-add').addEventListener('click', () => this.open());
    const settingsButton = document.getElementById('group-settings') || document.getElementById('group-rename');
    settingsButton.addEventListener('click', () => {
      this.open(state.groups.find((group) => group.id === state.currentGroup));
    });
    document.getElementById('group-delete').addEventListener('click', () => this.remove());
    document.getElementById('group-cancel').addEventListener('click', () => this.close());
    this.modal.addEventListener('click', (event) => {
      if (event.target === this.modal) this.close();
    });
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.submit();
    });
    this.menu.addEventListener('pointerenter', () => clearTimeout(this.menuCloseTimer));
    this.menu.addEventListener('pointerleave', (event) => {
      if (event.pointerType === 'mouse') this.scheduleMenuClose();
    });
    this.menu.addEventListener('keydown', (event) => {
      const options = [...this.menu.querySelectorAll('button')];
      const index = options.indexOf(document.activeElement);
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        options[(index + (event.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length].focus();
      } else if (event.key === 'Escape') {
        event.stopPropagation();
        const button = this.menuButton;
        this.closeMoveMenu();
        button.focus();
      } else if (event.key === 'Tab') {
        this.closeMoveMenu();
      }
    });
    document.addEventListener('pointerout', (event) => {
      if (event.pointerType === 'mouse' && this.menuButton && event.target.closest('.message-group-action') === this.menuButton && !this.menu.contains(event.relatedTarget)) {
        this.scheduleMenuClose();
      }
    });
    document.addEventListener('pointerdown', (event) => {
      if (!this.menu.contains(event.target) && event.target !== this.menuButton) this.closeMoveMenu();
    });
    document.addEventListener('focusin', (event) => {
      if (event.target !== this.menuButton && !this.menu.contains(event.target)) this.closeMoveMenu();
    });
    document.addEventListener('scroll', (event) => {
      if (event.target !== this.menu) this.closeMoveMenu();
    }, true);
    window.addEventListener('resize', () => this.closeMoveMenu());
  }

  async load() {
    try {
      const data = await fetchGroups();
      if (state.isAuthenticated) {
        state.maxGroups = data.maxGroups;
        this.apply(data.groups, data.counts);
      }
    } catch (error) {
      this.onToast(error.message);
    }
  }

  apply(groups, counts) {
    this.closeMoveMenu();
    state.groups = groups;
    state.counts = counts;
    if (state.currentGroup !== 'all' && !groups.some((group) => group.id === state.currentGroup)) {
      state.currentGroup = 'all';
    }
    this.render();
  }

  render() {
    const fragment = document.createDocumentFragment();
    for (const group of state.groups) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'tab group-tab';
      tab.dataset.groupId = group.id;
      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = group.name === '全部消息' ? `分组：${group.name}` : group.name;
      const count = document.createElement('span');
      count.className = 'tab-count';
      tab.append(label, count);
      tab.title = group.name;
      tab.classList.toggle('active', state.currentGroup === group.id);
      fragment.appendChild(tab);
    }
    this.tabs.replaceChildren(fragment);
    document.querySelectorAll('.tab[data-tab]').forEach((tab) => {
      tab.classList.toggle('active', state.currentGroup === 'all' && tab.dataset.tab === state.currentTab);
    });
    const group = state.groups.find((item) => item.id === state.currentGroup);
    const addButton = document.getElementById('group-add');
    addButton.disabled = state.groups.length >= state.maxGroups;
    addButton.title = addButton.disabled ? `最多创建 ${state.maxGroups} 个分组` : '新建分组';
    document.getElementById('group-actions').classList.toggle('hidden', !group);
    document.getElementById('send-group-hint').textContent = group ? `发送到：${group.name} · ` : '';
    const retentionHint = document.getElementById('group-retention-hint');
    if (retentionHint) retentionHint.hidden = !group?.neverExpire;
    this.renderExpiry();
    const clearButton = document.getElementById('clear-all');
    clearButton.textContent = state.currentGroup === 'all' ? '清空未收藏' : '清空本组未收藏';
    this.updateCounts();
  }

  renderExpiry(expireHours = this.expireHours) {
    this.expireHours = expireHours;
    const group = state.groups.find((item) => item.id === state.currentGroup);
    const expireInfo = document.getElementById('expire-info');
    if (group?.neverExpire) {
      expireInfo.textContent = '此分组消息不自动过期';
    } else if (expireHours) {
      const duration = expireHours % 24 === 0 ? `${expireHours / 24} 天` : `${expireHours} 小时`;
      expireInfo.textContent = group
        ? `未收藏消息保留 ${duration}`
        : `未收藏且未受分组保护的消息保留 ${duration}`;
    } else {
      expireInfo.textContent = '';
    }
  }

  updateCounts() {
    document.getElementById('tab-count-messages').textContent = formatTabCount(state.counts.messages);
    document.getElementById('tab-count-favorites').textContent = formatTabCount(state.counts.favorites);
    for (const tab of this.tabs.querySelectorAll('[data-group-id]')) {
      tab.querySelector('.tab-count').textContent = formatTabCount(state.counts.groups[tab.dataset.groupId] || 0);
    }
  }

  open(group = null) {
    this.closeMoveMenu();
    this.editId = group?.id ?? null;
    document.getElementById('group-modal-title').textContent = group ? '分组设置' : '新建分组';
    this.name.value = group?.name ?? '';
    if (this.neverExpire) {
      this.neverExpire.defaultChecked = group?.neverExpire ?? false;
      this.neverExpire.checked = this.neverExpire.defaultChecked;
    }
    this.error.classList.add('hidden');
    this.modal.classList.remove('hidden');
    this.name.focus();
  }

  close() {
    this.modal.classList.add('hidden');
    this.closeMoveMenu();
  }

  async submit() {
    let neverExpire;
    if (this.neverExpire && (!this.editId || this.neverExpire.checked !== this.neverExpire.defaultChecked)) {
      neverExpire = this.neverExpire.checked;
    }
    const group = state.groups.find((item) => item.id === this.editId);
    if (group?.neverExpire && neverExpire === false && !window.confirm(
      `关闭此分组的「不自动过期」？\n${EXPIRED_MESSAGES_HINT}`
    )) return;

    this.save.disabled = true;
    try {
      const data = await saveGroup(this.editId, this.name.value, neverExpire);
      state.currentTab = 'messages';
      state.currentGroup = data.group.id;
      this.apply(data.groups, data.counts);
      if (neverExpire !== undefined && Boolean(data.group.neverExpire) !== neverExpire) {
        this.editId = data.group.id;
        throw new Error('分组保护设置未生效，请刷新页面后重试');
      }
      this.onToast(this.editId ? '已保存分组设置' : '已新建分组');
      this.close();
      await this.onChange();
    } catch (error) {
      this.error.textContent = error.message;
      this.error.classList.remove('hidden');
    } finally {
      this.save.disabled = false;
    }
  }

  openMoveMenu(message, button, focus = false) {
    clearTimeout(this.menuCloseTimer);
    if (this.menuButton !== button) {
      this.closeMoveMenu();
      this.menuButton = button;
      this.menu.replaceChildren();
      this.menu.removeAttribute('aria-describedby');
      if (!message.favorite && state.groups.some((group) => group.id === message.groupId && group.neverExpire)) {
        const hint = document.createElement('p');
        hint.id = 'message-group-move-hint';
        hint.className = 'message-group-menu-hint';
        hint.textContent = '移入普通分组或设为未分组后，将恢复自动过期。';
        this.menu.appendChild(hint);
        this.menu.setAttribute('aria-describedby', hint.id);
      }
      for (const group of [{ id: null, name: '未分组' }, ...state.groups]) {
        const option = document.createElement('button');
        option.type = 'button';
        option.setAttribute('role', 'menuitemradio');
        option.setAttribute('aria-checked', String((message.groupId || null) === group.id));
        option.textContent = group.name;
        option.addEventListener('click', () => this.move(message.id, group.id));
        this.menu.appendChild(option);
      }
      const rect = button.getBoundingClientRect();
      this.menu.style.bottom = `${window.innerHeight - rect.top + 6}px`;
      this.menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 216))}px`;
      this.menu.style.maxHeight = `${rect.top - 14}px`;
      this.menu.showPopover();
      button.setAttribute('aria-expanded', 'true');
    }
    if (focus) this.menu.querySelector('[aria-checked="true"]').focus();
  }

  scheduleMenuClose() {
    clearTimeout(this.menuCloseTimer);
    this.menuCloseTimer = setTimeout(() => this.closeMoveMenu(), 140);
  }

  closeMoveMenu() {
    clearTimeout(this.menuCloseTimer);
    this.menu.hidePopover();
    if (this.menuButton) this.menuButton.setAttribute('aria-expanded', 'false');
    this.menuButton = null;
  }

  async move(id, groupId) {
    const userId = state.userId;
    const options = this.menu.querySelectorAll('button');
    options.forEach((option) => { option.disabled = true; });
    try {
      const { message } = await moveMessageToGroup(id, groupId);
      if (!state.isAuthenticated || state.userId !== userId) return;
      this.closeMoveMenu();
      this.onMessageMoved(message);
      this.onToast('已设置分组');
    } catch (error) {
      options.forEach((option) => { option.disabled = false; });
      this.onToast(error.message);
    }
  }

  remove() {
    const group = state.groups.find((item) => item.id === state.currentGroup);
    const hint = `组内消息将移至未分组。${group.neverExpire ? EXPIRED_MESSAGES_HINT : ''}`;
    this.onConfirm(`删除分组「${group.name}」？`, async () => {
      try {
        const data = await deleteGroup(group.id);
        this.apply(data.groups, data.counts);
        await this.onChange();
        this.onToast('已删除分组，消息已移至未分组');
      } catch (error) {
        this.onToast(error.message);
      }
    }, { hint });
  }
}

function formatTabCount(value) {
  return value > 999 ? '999+' : String(value);
}
