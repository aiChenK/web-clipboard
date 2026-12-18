// 弹层位于滚动列表之外，按触发按钮两侧的可用高度选择展开方向。
export function positionMenu(menu, button, align = 'right') {
  const rect = button.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom;
  const openAbove = rect.top > below;
  menu.style.top = openAbove ? 'auto' : `${rect.bottom + 6}px`;
  menu.style.bottom = openAbove ? `${window.innerHeight - rect.top + 6}px` : 'auto';
  menu.style.maxHeight = `${Math.max(rect.top, below) - 14}px`;
  const left = align === 'left' ? `${rect.left}px` : `${rect.right}px - var(--menu-width)`;
  menu.style.left = `clamp(8px, ${left}, 100vw - var(--menu-width) - 8px)`;
}

export function bindActionMenu(button, menu) {
  button.popoverTargetElement = menu;
  menu.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') positionMenu(menu, button);
  });
  menu.addEventListener('click', (event) => {
    if (event.target.closest('button')) menu.hidePopover();
  }, true);
}
