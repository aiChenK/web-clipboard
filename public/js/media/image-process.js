/**
 * 图像计算与格式转码核心模块 (Canvas 压缩、HEIC 转换)
 */

import { HD_COMPRESS_MAX_EDGE, THUMBNAIL_MAX_EDGE } from '../config.js';

const HEIC_IMAGE_BRANDS = new Set(['heic', 'heix', 'heim', 'heis']);
const HEIC_SEQUENCE_BRANDS = new Set(['hevc', 'hevx', 'hevm', 'hevs']);
let heic2anyLoadingPromise = null;

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('读取 Blob 失败'));
    reader.readAsDataURL(blob);
  });
}

export function loadImageElementFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片加载失败'));
    };
    img.src = url;
  });
}

// 基于 Canvas 将图片按比例缩放并压缩输出 WebP / JPEG
export async function compressImageToBlob(fileOrBlob, maxEdge = HD_COMPRESS_MAX_EDGE, quality = 0.95) {
  try {
    const img = await loadImageElementFromBlob(fileOrBlob);
    const naturalWidth = img.naturalWidth || img.width;
    const naturalHeight = img.naturalHeight || img.height;

    // 若原图尺寸在限制内，保持 100% 原始尺寸不缩放
    const scale = Math.min(1, maxEdge / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);

    return await new Promise((resolve) => {
      // 优先输出高质量 WebP，不支持时降级为 JPEG
      canvas.toBlob((blob) => {
        if (blob) {
          resolve(blob);
        } else {
          canvas.toBlob((fallbackBlob) => {
            resolve(fallbackBlob || fileOrBlob);
          }, 'image/jpeg', quality);
        }
      }, 'image/webp', quality);
    });
  } catch (err) {
    console.error('压缩图片失败，回退使用原始文件:', err);
    return fileOrBlob;
  }
}

// 快速生成轻量缩略图（上限边长取 THUMBNAIL_MAX_EDGE，保持与配置一致）
export async function createThumbnailBlob(fileOrBlob) {
  return compressImageToBlob(fileOrBlob, THUMBNAIL_MAX_EDGE, 0.92);
}

export async function prepareMediaForUpload(file, onNotice) {
  try {
    const kind = await detectHeifKind(file);
    if (!kind) return { file, type: file.type.startsWith('image/') ? 'image' : 'file' };
    if (kind === 'sequence') return { file, type: 'file' };

    onNotice?.('检测到 HEIF 图片，正在尝试转换格式...');
    const heic2any = await ensureHeic2AnyLoaded();
    const images = await heic2any({
      blob: file,
      toType: 'image/jpeg',
      quality: 0.92,
      multiple: true
    });

    if (images.length !== 1) return { file, type: 'file' };

    const originalName = file.name || `image-${Date.now()}.heic`;
    const jpeg = new File(images, `${originalName.replace(/\.[^.]+$/, '')}.jpg`, {
      type: 'image/jpeg',
      lastModified: file.lastModified || Date.now()
    });
    return { file: jpeg, type: 'image' };
  } catch (err) {
    console.error('HEIF 图片处理失败:', err);
    onNotice?.('图片预处理失败，尝试原样上传');
    return { file, type: 'file' };
  }
}

async function detectHeifKind(file) {
  const brands = await readFileBrands(file);
  if (brands.includes('avif') || brands.includes('avis')) return null;

  // 兼容品牌 hevc 也可能出现在单图里，序列以主品牌或专门的序列标识为准。
  if (brands.includes('msf1') || HEIC_SEQUENCE_BRANDS.has(brands[0]) ||
      /^image\/hei[cf]-sequence$/.test(file.type) || /\.hei[cf]s$/i.test(file.name)) {
    return 'sequence';
  }

  if (brands.includes('mif1') || brands.some(brand => HEIC_IMAGE_BRANDS.has(brand)) ||
      /^image\/hei[cf]$/.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
    return 'image';
  }
  return null;
}

async function readFileBrands(file) {
  // shortcut: 只检查文件开头 256 字节，遇到更长的 ftyp 品牌列表时再扩大读取范围。
  const header = await file.slice(0, 256).arrayBuffer();
  if (header.byteLength < 16) return [];

  const bytes = String.fromCharCode(...new Uint8Array(header));
  if (bytes.slice(4, 8) !== 'ftyp') return [];

  const boxSize = new DataView(header).getUint32(0);
  if (boxSize < 16 || boxSize > file.size || boxSize % 4 !== 0) return [];

  const brands = [bytes.slice(8, 12)];
  const end = Math.min(boxSize, header.byteLength);
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    brands.push(bytes.slice(offset, offset + 4));
  }
  return brands;
}

// 动态载入本地 heic2any 库
function ensureHeic2AnyLoaded() {
  if (window.heic2any) return Promise.resolve(window.heic2any);
  if (heic2anyLoadingPromise) return heic2anyLoadingPromise;

  heic2anyLoadingPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/heic2any.min.js';
    script.onload = () => {
      resolve(window.heic2any);
    };
    script.onerror = () => {
      heic2anyLoadingPromise = null;
      reject(new Error('加载 HEIC 转换器失败'));
    };
    document.head.appendChild(script);
  });

  return heic2anyLoadingPromise;
}
