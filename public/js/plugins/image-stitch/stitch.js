import { loadImageElementFromBlob } from '../../media/image-process.js';

// 开发预算，发布前按一期方案 I6 在目标手机上校准。
const MAX_IMAGES = 12;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 16000000;
const MAX_EDGE = 8192;
const MAX_OUTPUT_PIXELS = 16000000;

export async function readImages(messages, readOriginal, signal, onProgress) {
  if (messages.length > MAX_IMAGES) {
    throw new RangeError(`已选 ${messages.length} 张，最多拼接 ${MAX_IMAGES} 张，请返回减少图片`);
  }
  const images = [];
  let bytes = 0;
  for (const [i, { id }] of messages.entries()) {
    signal.throwIfAborted();
    onProgress(i + 1);
    try {
      const blob = await readOriginal(id);
      signal.throwIfAborted();
      bytes += blob.size;
      if (bytes > MAX_BYTES) {
        throw new RangeError(`原图累计 ${bytes.toLocaleString()} 字节，超过 ${MAX_BYTES / 1024 / 1024} MiB，请返回减少图片`);
      }
      const image = await loadImageElementFromBlob(blob);
      signal.throwIfAborted();
      const { naturalWidth: width, naturalHeight: height } = image;
      if (!width || !height) throw new Error('无法获取原图尺寸');
      if (width * height > MAX_IMAGE_PIXELS) {
        throw new RangeError(`原图 ${width} × ${height} px，超过单张 ${MAX_IMAGE_PIXELS.toLocaleString()} 像素，请返回更换图片`);
      }
      const thumbnail = scaleCanvas(image, width, height, 96);
      images.push({ blob, width, height, thumbnail });
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(`第 ${i + 1} 张：${error.message}`, { cause: error });
    }
  }
  return images;
}

export function getLayout(images, { horizontal, original, gap }) {
  const crossSizes = images.map(({ width, height }) => horizontal ? height : width);
  const cross = original ? Math.max(...crossSizes) : Math.min(...crossSizes);
  const scaled = crossSizes.some((size) => size > cross);
  let offset = 0;
  const rects = images.map(({ width, height }, i) => {
    const scale = original ? 1 : cross / crossSizes[i];
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const x = horizontal ? offset : Math.floor((cross - w) / 2);
    const y = horizontal ? Math.floor((cross - h) / 2) : offset;
    offset += (horizontal ? w : h) + gap;
    return { x, y, width: w, height: h };
  });
  const length = offset - gap;
  const width = horizontal ? length : cross;
  const height = horizontal ? cross : length;
  if (Math.max(width, height) > MAX_EDGE || width * height > MAX_OUTPUT_PIXELS) {
    throw new RangeError(`输出 ${width} × ${height} px 超限（最长边 ${MAX_EDGE} px，总计 ${MAX_OUTPUT_PIXELS.toLocaleString()} 像素），请调整布局或减少图片`);
  }
  return { width, height, rects, scaled };
}

export async function stitch(images, layout, signal) {
  const { width, height, rects } = layout;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = getContext(canvas);
    for (const [i, rect] of rects.entries()) {
      signal.throwIfAborted();
      try {
        const image = await loadImageElementFromBlob(images[i].blob);
        signal.throwIfAborted();
        ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height);
      } catch (error) {
        signal.throwIfAborted();
        throw new Error(`第 ${i + 1} 张绘制失败：${error.message}`);
      }
    }
    const preview = scaleCanvas(canvas, width, height, 1024);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    signal.throwIfAborted();
    if (!blob?.size) throw new Error('PNG 编码失败，请减少图片后重试');
    return { preview, blob };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

function getContext(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建画布，请减少图片后重试');
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

function scaleCanvas(source, width, height, maxEdge) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  getContext(canvas).drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
