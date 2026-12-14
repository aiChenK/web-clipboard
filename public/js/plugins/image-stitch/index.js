import { getLayout, readImages, stitch } from './stitch.js';

export default {
  id: 'image-stitch',
  name: '拼接图片',
  triggers: ['selection'],
  match({ messages }) {
    return messages.length >= 2 && messages.every(({ type }) => type === 'image');
  },
  run: openStitchEditor
};

function openStitchEditor({ messages, panel, signal, readOriginal, setResult }) {
  panel.innerHTML = `
    <fieldset class="stitch-controls" disabled>
      <div class="stitch-options">
        <div role="group" aria-label="方向">
          方向
          <label><input type="radio" name="direction" value="vertical" checked>纵向</label>
          <label><input type="radio" name="direction" value="horizontal">横向</label>
        </div>
        <div role="group" aria-label="尺寸">
          尺寸
          <label><input type="radio" name="size" value="fit" checked><span>等宽</span></label>
          <label><input type="radio" name="size" value="original">原始尺寸</label>
        </div>
        <div role="group" aria-label="间距">
          间距
          <label><input type="radio" name="gap" value="0" checked>0 px</label>
          <label><input type="radio" name="gap" value="8">8 px</label>
          <label><input type="radio" name="gap" value="16">16 px</label>
        </div>
      </div>
      <ol class="stitch-order" aria-label="拼接顺序"></ol>
    </fieldset>
    <div class="stitch-preview" role="img" aria-label="拼图预览"></div>
    <div class="stitch-status" role="status" tabindex="-1"></div>
    <button class="btn btn-secondary btn-small hidden">重试</button>
  `;
  const controls = panel.querySelector('fieldset');
  const order = panel.querySelector('ol');
  const preview = panel.querySelector('.stitch-preview');
  const status = panel.querySelector('.stitch-status');
  const retry = panel.querySelector('button');
  const fitLabel = controls.querySelector('span');
  let images;

  controls.addEventListener('change', () => generate());
  retry.addEventListener('click', () => generate());
  generate();

  async function generate() {
    const focused = document.activeElement;
    // 刷新时控件会被禁用或移除，避免键盘焦点落回页面主体。
    if (focused === retry || controls.contains(focused) || focused === document.body) {
      status.focus({ preventScroll: true });
    }
    setResult(null);
    controls.disabled = true;
    retry.classList.add('hidden');
    preview.replaceChildren();
    status.classList.remove('failed');
    const horizontal = controls.querySelector('[name="direction"]:checked').value === 'horizontal';
    const original = controls.querySelector('[name="size"]:checked').value === 'original';
    const gap = Number(controls.querySelector('[name="gap"]:checked').value);
    fitLabel.textContent = horizontal ? '等高' : '等宽';

    try {
      if (!images) {
        images = await readImages(messages, readOriginal, signal, (n) => {
          status.textContent = `正在读取第 ${n}/${messages.length} 张`;
        });
        if (signal.aborted) return;
        renderOrder();
      }
      status.textContent = '正在生成拼图';
      const layout = getLayout(images, { horizontal, original, gap });
      const result = await stitch(images, layout, signal);
      if (signal.aborted) return;
      preview.append(result.preview);
      const scaleHint = horizontal ? '已按最矮图片等高缩小' : '已按最窄图片等宽缩小';
      status.textContent = `输出 ${layout.width} × ${layout.height} px · PNG${layout.scaled ? ' · ' + scaleHint : ''}`;
      setResult({ type: 'image', blob: result.blob, filename: 'stitched.png', copyNotice: '拼图已复制' });
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = error.message;
      status.classList.add('failed');
      if (!(error instanceof RangeError || error.cause instanceof RangeError)) retry.classList.remove('hidden');
    } finally {
      if (!signal.aborted) {
        controls.disabled = !images;
        if (controls.contains(focused) && document.activeElement === status) focused.focus();
      }
    }
  }

  function renderOrder() {
    order.replaceChildren();
    images.forEach(({ thumbnail }, i) => {
      const item = document.createElement('li');
      item.innerHTML = `<span>${i + 1}</span>
        <button class="btn btn-secondary btn-small" aria-label="第 ${i + 1} 张前移">前移</button>
        <button class="btn btn-secondary btn-small" aria-label="第 ${i + 1} 张后移">后移</button>`;
      item.prepend(thumbnail);
      const [before, after] = item.querySelectorAll('button');
      before.disabled = i === 0;
      after.disabled = i === images.length - 1;
      before.addEventListener('click', () => move(i, i - 1));
      after.addEventListener('click', () => move(i, i + 1));
      order.append(item);
    });
  }

  async function move(from, to) {
    [images[from], images[to]] = [images[to], images[from]];
    renderOrder();
    const item = order.children[to];
    item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await generate();
    if (signal.aborted || document.activeElement !== status) return;
    const buttons = item.querySelectorAll('button');
    const next = buttons[to < from ? 0 : 1];
    (next.disabled ? item.querySelector('button:enabled') : next).focus();
  }
}
