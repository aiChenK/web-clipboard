import { state } from './state.js';

export class BatchActions {
  constructor(onSubmit) {
    this.container = document.getElementById('batch-actions');
    this.more = document.getElementById('batch-more');
    this.menu = document.getElementById('batch-menu');
    this.dialog = document.getElementById('batch-dialog');
    this.group = document.getElementById('batch-group');
    this.confirm = document.getElementById('batch-confirm');

    this.more.addEventListener('click', () => {
      this.more.setAttribute('aria-expanded', String(this.more.getAttribute('aria-expanded') !== 'true'));
    });
    const closeOutside = (event) => {
      if (this.more.getAttribute('aria-expanded') === 'true' && !this.container.contains(event.target)) this.closeMenu();
    };
    document.addEventListener('click', closeOutside);
    document.addEventListener('focusin', closeOutside);
    this.group.addEventListener('change', () => this.updateDialog());
    this.menu.addEventListener('click', (event) => {
      const action = event.target.dataset.action;
      if (!action) return;
      this.closeMenu();
      if (action === 'move' || action === 'delete') {
        this.open(action);
      } else {
        onSubmit(action);
      }
    });
    document.getElementById('batch-cancel').addEventListener('click', () => this.dialog.close());
    document.getElementById('batch-form').addEventListener('submit', (event) => {
      event.preventDefault();
      const action = this.confirm.dataset.action;
      this.dialog.close();
      onSubmit(action, action === 'move' ? this.group.value || null : undefined);
    });
  }

  render(messages) {
    this.messages = messages;
    this.container.classList.toggle('hidden', !messages.length);
    if (!messages.length) {
      this.close();
      return;
    }
    this.favoriteCount = messages.filter((message) => message.favorite).length;
    this.menu.querySelector('[data-action="favorite"]').classList.toggle('hidden', this.favoriteCount === messages.length);
    this.menu.querySelector('[data-action="unfavorite"]').classList.toggle('hidden', !this.favoriteCount);
    if (this.dialog.open) this.updateDialog();
  }

  open(action) {
    this.confirm.dataset.action = action;
    const moving = action === 'move';
    this.group.hidden = !moving;
    this.confirm.className = moving ? 'btn btn-primary' : 'btn btn-danger';
    this.confirm.textContent = moving ? '移动' : '确认删除';
    if (moving) this.renderGroupOptions(false);
    this.updateDialog();
    this.dialog.showModal();
    if (moving) this.group.focus();
  }

  renderGroupOptions(preserveSelection) {
    const hadSelection = preserveSelection && this.group.selectedIndex > 0;
    const selectedValue = hadSelection ? this.group.value : null;
    const placeholder = new Option('请选择目标分组', '', true, true);
    placeholder.disabled = true;
    this.group.replaceChildren(placeholder, new Option('未分组', ''));
    for (const group of state.groups) {
      const label = group.neverExpire ? `${group.name}（不自动过期）` : group.name;
      this.group.add(new Option(label, group.id));
    }
    if (!hadSelection) return;
    if (selectedValue === '') {
      this.group.selectedIndex = 1;
    } else if (state.groups.some((group) => group.id === selectedValue)) {
      this.group.value = selectedValue;
    }
  }

  syncGroups() {
    if (!this.dialog.open || this.confirm.dataset.action !== 'move') return;
    this.renderGroupOptions(true);
    this.updateDialog();
  }

  updateDialog() {
    const title = document.getElementById('batch-title');
    const hint = document.getElementById('batch-hint');
    const count = this.messages.length;
    if (this.confirm.dataset.action === 'delete') {
      title.textContent = `确定删除选中的 ${count} 条消息？`;
      hint.textContent = `其中有 ${this.favoriteCount} 条已收藏。附件将一并删除，关联分享链接将失效。此操作不可撤销。`;
      this.confirm.disabled = false;
      hint.hidden = false;
      return;
    }

    title.textContent = `移动 ${count} 条消息到分组`;
    const target = this.group.value || null;
    this.confirm.disabled = this.group.selectedIndex <= 0 ||
      this.messages.every((message) => message.groupId === target);
    const protectedIds = new Set(state.groups.filter((group) => group.neverExpire).map((group) => group.id));
    hint.hidden = protectedIds.has(target) ||
      !this.messages.some((message) => !message.favorite && protectedIds.has(message.groupId));
    hint.textContent = '移出受保护分组后，未收藏的消息将恢复自动过期。';
  }

  closeMenu() {
    this.more.setAttribute('aria-expanded', 'false');
  }

  close() {
    this.closeMenu();
    this.dialog.close();
  }
}
