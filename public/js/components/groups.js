import { state } from '../state.js';
import { collectionRequest, fetchGroups, saveGroup, deleteGroup, reorderGroups, moveMessageToGroup } from '../api.js';

const EXPIRED_MESSAGES_HINT = '已超过保留期的未收藏消息会在下一轮自动清理时删除。';
const DRAG_THRESHOLD_PX = 5;
const TOUCH_CANCEL_PX = 8;
const TOUCH_HOLD_MS = 220;
const SETTLE_DURATION_MS = 200;

function createProtectedBadge() {
  const badge = document.createElement('span');
  badge.className = 'group-protected-badge';
  badge.setAttribute('aria-hidden', 'true');
  badge.innerHTML = '<svg viewBox="0 0 18 12" width="14" height="10" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M5.2 2.2C3.3 2.2 1.8 3.9 1.8 6C1.8 8.1 3.3 9.8 5.2 9.8C7.1 9.8 8.2 8.1 9 6C9.8 3.9 10.9 2.2 12.8 2.2C14.7 2.2 16.2 3.9 16.2 6C16.2 8.1 14.7 9.8 12.8 9.8C10.9 9.8 9.8 8.1 9 6C8.2 3.9 7.1 2.2 5.2 2.2Z"></path></svg>';
  return badge;
}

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
    this.dragState = null;
    this.suppressNextClick = false;
    this.pendingGroupsUpdate = null;
    this.isSavingOrder = false;
    this.settleTimer = null;
    this.isSettling = false;

    this.tabs.addEventListener('click', (event) => {
      if (this.suppressNextClick) {
        this.suppressNextClick = false;
        event.preventDefault();
        return;
      }
      const tab = event.target.closest('[data-group-id]');
      if (!tab) return;
      state.currentTab = 'messages';
      state.currentGroup = tab.dataset.groupId;
      this.onChange();
    });
    this.tabs.addEventListener('pointerdown', (event) => this.handleTabPointerDown(event));
    this.tabs.addEventListener('pointermove', (event) => this.handleTabPointerMove(event));
    this.tabs.addEventListener('pointerup', (event) => this.handleTabPointerEnd(event, false));
    this.tabs.addEventListener('pointercancel', (event) => this.handleTabPointerEnd(event, true));
    this.tabs.addEventListener('touchmove', (event) => {
      if (this.dragState?.active) event.preventDefault();
    }, { passive: false });
    this.tabs.addEventListener('contextmenu', (event) => {
      if (this.dragState?.active) event.preventDefault();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.dragState?.active) {
        event.preventDefault();
        this.finishDrag(true);
      }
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
    if (this.dragState?.active || this.isSettling) {
      this.pendingGroupsUpdate = { groups, counts };
      return;
    }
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
    const sortable = state.groups.length > 1;
    this.tabs.classList.toggle('is-sortable', sortable);
    for (const group of state.groups) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'tab group-tab';
      tab.dataset.groupId = group.id;
      if (group.neverExpire) {
        tab.classList.add('group-tab-protected');
        tab.appendChild(createProtectedBadge());
      }
      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = group.name === '全部消息' ? `分组：${group.name}` : group.name;
      const count = document.createElement('span');
      count.className = 'tab-count';
      tab.append(label, count);
      const titleParts = [group.name];
      if (group.neverExpire) titleParts.push('不自动过期');
      if (sortable) titleParts.push('拖动可排序');
      tab.title = titleParts.length > 1 ? `${titleParts[0]}（${titleParts.slice(1).join('，')}）` : titleParts[0];
      if (group.neverExpire) {
        tab.setAttribute('aria-label', `${group.name}，不自动过期`);
      }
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

  handleTabPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (this.isSavingOrder || state.groups.length <= 1) return;
    const tab = event.target.closest('.group-tab[data-group-id]');
    if (!tab || !this.tabs.contains(tab)) return;
    if (this.dragState) this.finishDrag(true);
    this.clearSettleState();

    const initialOrder = state.groups.map((group) => group.id);
    this.dragState = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      tab,
      bar: this.tabs.closest('.tabs'),
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      anchorX: event.clientX,
      anchorLayoutLeft: tab.offsetLeft,
      anchorScrollLeft: 0,
      active: false,
      initialOrder,
      holdTimer: null,
      scrollRaf: null
    };

    if (event.pointerType === 'touch') {
      this.dragState.holdTimer = setTimeout(() => {
        if (this.dragState && !this.dragState.active) {
          this.activateDrag(this.dragState.currentX);
        }
      }, TOUCH_HOLD_MS);
    }
  }

  activateDrag(clientX) {
    const drag = this.dragState;
    if (!drag || drag.active) return;
    clearTimeout(drag.holdTimer);
    drag.holdTimer = null;
    drag.active = true;
    drag.currentX = clientX;
    drag.anchorX = clientX;
    drag.anchorLayoutLeft = drag.tab.offsetLeft;
    drag.anchorScrollLeft = drag.bar ? drag.bar.scrollLeft : 0;
    this.closeMoveMenu();
    this.tabs.classList.add('is-reordering');
    drag.tab.classList.add('is-dragging');
    drag.tab.style.transition = 'none';
    this.updateDraggedPosition();
    try {
      this.tabs.setPointerCapture(drag.pointerId);
    } catch { }
    if (drag.pointerType === 'touch' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(15);
    }
    this.startAutoScrollLoop();
  }

  handleTabPointerMove(event) {
    const drag = this.dragState;
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.currentX = event.clientX;

    if (!drag.active) {
      const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
      if (drag.pointerType === 'touch') {
        if (distance >= TOUCH_CANCEL_PX) {
          this.finishDrag(true);
        }
        return;
      }
      if (distance < DRAG_THRESHOLD_PX) return;
      this.activateDrag(event.clientX);
    }

    event.preventDefault();
    this.updateDraggedPosition();
    this.reorderDraggedTab();
  }

  updateDraggedPosition() {
    const drag = this.dragState;
    if (!drag?.active) return;
    const scrollDelta = drag.bar ? (drag.bar.scrollLeft - drag.anchorScrollLeft) : 0;
    const pointerDelta = (drag.currentX - drag.anchorX) + scrollDelta;
    const layoutShift = drag.tab.offsetLeft - drag.anchorLayoutLeft;
    const minX = -drag.tab.offsetLeft;
    const maxX = Math.max(minX, this.tabs.clientWidth - drag.tab.offsetLeft - drag.tab.offsetWidth);
    const translateX = Math.max(minX, Math.min(maxX, pointerDelta - layoutShift));
    drag.tab.style.transform = `translate3d(${translateX}px, -1px, 0)`;
  }

  reorderDraggedTab() {
    const drag = this.dragState;
    if (!drag?.active) return;
    const siblings = [...this.tabs.querySelectorAll('.group-tab[data-group-id]')]
      .filter((el) => el !== drag.tab);
    const tabsRect = this.tabs.getBoundingClientRect();
    const pointerInTabs = drag.currentX - tabsRect.left;

    let insertBefore = null;
    for (const sibling of siblings) {
      const siblingCenter = sibling.offsetLeft + sibling.offsetWidth / 2;
      if (pointerInTabs < siblingCenter) {
        insertBefore = sibling;
        break;
      }
    }

    const willMove = insertBefore
      ? drag.tab.nextElementSibling !== insertBefore
      : this.tabs.lastElementChild !== drag.tab;
    if (!willMove) return;

    // FLIP：记录让位标签移动前的视觉位置
    const beforeLefts = new Map(siblings.map((el) => [el, el.getBoundingClientRect().left]));

    if (insertBefore) {
      this.tabs.insertBefore(drag.tab, insertBefore);
    } else {
      this.tabs.appendChild(drag.tab);
    }

    // DOM 槽位变化后立即重算被拖标签的偏移，保证视觉上贴手不跳动
    this.updateDraggedPosition();

    // FLIP：对实际移位的邻居标签施加平滑补间动画
    const animated = [];
    for (const sibling of siblings) {
      sibling.style.transition = 'none';
      sibling.style.transform = '';
      const afterLeft = sibling.getBoundingClientRect().left;
      const dx = beforeLefts.get(sibling) - afterLeft;
      if (Math.abs(dx) > 0.5) {
        sibling.style.transform = `translate3d(${dx}px, 0, 0)`;
        animated.push(sibling);
      }
    }
    if (animated.length > 0) {
      void this.tabs.offsetWidth;
      for (const sibling of animated) {
        sibling.style.transition = 'transform 220ms var(--ease)';
        sibling.style.transform = '';
      }
    }
  }

  startAutoScrollLoop() {
    const step = () => {
      const drag = this.dragState;
      if (!drag?.active) return;
      const bar = drag.bar;
      if (bar && bar.scrollWidth > bar.clientWidth) {
        const rect = bar.getBoundingClientRect();
        const edge = 44;
        let delta = 0;
        if (drag.currentX < rect.left + edge) {
          delta = -Math.ceil(((rect.left + edge - drag.currentX) / edge) * 10);
        } else if (drag.currentX > rect.right - edge) {
          delta = Math.ceil(((drag.currentX - (rect.right - edge)) / edge) * 10);
        }
        if (delta !== 0) {
          const prev = bar.scrollLeft;
          bar.scrollLeft += delta;
          if (bar.scrollLeft !== prev) {
            this.updateDraggedPosition();
            this.reorderDraggedTab();
          }
        }
      }
      drag.scrollRaf = requestAnimationFrame(step);
    };
    this.dragState.scrollRaf = requestAnimationFrame(step);
  }

  handleTabPointerEnd(event, cancelled) {
    if (!this.dragState || event.pointerId !== this.dragState.pointerId) return;
    this.finishDrag(cancelled);
  }

  clearSettleState() {
    clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.isSettling = false;
    this.tabs.classList.remove('is-reordering');
    for (const el of this.tabs.querySelectorAll('.group-tab')) {
      el.classList.remove('is-dragging', 'is-settling');
      el.style.transition = '';
      el.style.transform = '';
    }
  }

  finishDrag(cancelled) {
    const drag = this.dragState;
    if (!drag) return;
    this.dragState = null;
    clearTimeout(drag.holdTimer);
    if (drag.scrollRaf) cancelAnimationFrame(drag.scrollRaf);
    try {
      if (this.tabs.hasPointerCapture(drag.pointerId)) {
        this.tabs.releasePointerCapture(drag.pointerId);
      }
    } catch { }

    if (!drag.active) {
      this.tabs.classList.remove('is-reordering');
      drag.tab.classList.remove('is-dragging');
      return;
    }

    this.suppressNextClick = true;
    setTimeout(() => { this.suppressNextClick = false; }, 0);

    if (cancelled) {
      this.clearSettleState();
      this.restoreOrder(drag.initialOrder);
      this.flushPendingGroupsUpdate();
      return;
    }

    const newOrder = [...this.tabs.querySelectorAll('.group-tab[data-group-id]')]
      .map((el) => el.dataset.groupId);
    const changed = newOrder.length === drag.initialOrder.length &&
      newOrder.some((id, index) => id !== drag.initialOrder[index]);

    // 松手平滑落位动画
    this.isSettling = true;
    drag.tab.style.transition = '';
    drag.tab.classList.add('is-settling');
    drag.tab.style.transform = 'translate3d(0, 0, 0)';
    this.settleTimer = setTimeout(() => {
      this.clearSettleState();
      this.flushPendingGroupsUpdate();
    }, SETTLE_DURATION_MS);

    if (changed) {
      this.commitOrder(newOrder, drag.initialOrder);
    }
  }

  restoreOrder(order) {
    const byId = new Map(state.groups.map((group) => [group.id, group]));
    const ordered = order.map((id) => byId.get(id)).filter(Boolean);
    if (ordered.length === state.groups.length) {
      state.groups = ordered;
    }
    this.render();
  }

  flushPendingGroupsUpdate() {
    if (!this.pendingGroupsUpdate) return;
    const pending = this.pendingGroupsUpdate;
    this.pendingGroupsUpdate = null;
    this.apply(pending.groups, pending.counts);
  }

  async commitOrder(newOrder, previousOrder) {
    const byId = new Map(state.groups.map((group) => [group.id, group]));
    const optimistic = newOrder.map((id) => byId.get(id)).filter(Boolean);
    if (optimistic.length === state.groups.length) {
      state.groups = optimistic;
    }
    this.pendingGroupsUpdate = null;
    this.isSavingOrder = true;
    try {
      const data = await reorderGroups(newOrder);
      this.apply(data.groups, data.counts);
    } catch (error) {
      this.clearSettleState();
      this.restoreOrder(previousOrder);
      this.onToast(error.message);
    } finally {
      this.isSavingOrder = false;
      this.flushPendingGroupsUpdate();
    }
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
        const nameWrap = document.createElement('span');
        nameWrap.className = 'message-group-option-name';
        if (group.neverExpire) {
          option.classList.add('is-protected');
          option.title = `${group.name}（不自动过期）`;
          nameWrap.appendChild(createProtectedBadge());
        }
        const nameText = document.createElement('span');
        nameText.textContent = group.name;
        nameWrap.appendChild(nameText);
        option.appendChild(nameWrap);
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

  async remove() {
    const group = state.groups.find((item) => item.id === state.currentGroup);
    if (!group) return;
    let count;
    try {
      const { collections } = await collectionRequest();
      count = collections.filter((item) => item.groupId === group.id && item.status === 'active').length;
    } catch (error) {
      this.onToast(error.message);
      return;
    }
    const linkHint = count > 0 ? `将关闭 ${count} 个进行中的收文件链接。` : '';
    const hint = `${linkHint}组内消息将移至未分组。${group.neverExpire ? EXPIRED_MESSAGES_HINT : ''}`;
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
