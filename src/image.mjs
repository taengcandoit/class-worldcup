// 우리 반 월드컵 — 학생 기기에서 사진 줄이기
// 큰 사진(10MB 이상)도 긴 변 1920px, WebP(안 되면 JPEG)로 줄여서 보냄

import { PHOTO_MAX_BYTES } from './protocol.mjs';

export const MAX_SIDE = 1920; // 전에는 1280px(#35)
export const TARGET_BYTES = 900 * 1024; // 이보다 크면 화질을 낮춰 다시 줄임

/** [긴 변, 화질] — 목표 크기보다 크면 다음 단계로 낮춤 */
export const UPLOAD_STEPS = Object.freeze([[MAX_SIDE, 0.82], [MAX_SIDE, 0.7], [1600, 0.7], [1280, 0.68], [800, 0.6]]);

/** 긴 변이 max를 넘지 않게 비율 유지 */
export function fitSize(width, height, max = MAX_SIDE) {
  if (!(width > 0 && height > 0)) throw new Error('사진 크기를 알 수 없어요.');
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 아이폰 HEIC/HEIF 사진(대부분의 크롬에서 열리지 않음) */
export function isHeic(file) {
  const type = String(file?.type ?? '').toLowerCase();
  const name = String(file?.name ?? '').toLowerCase();
  return type === 'image/heic' || type === 'image/heif' || /\.(heic|heif)$/.test(name);
}

/** 이미지 파일인지(형식을 모르면 이름으로 판단) */
export function looksLikeImage(file) {
  const type = String(file?.type ?? '').toLowerCase();
  if (type) return type.startsWith('image/');
  return /\.(jpe?g|png|gif|webp|bmp|heic|heif|avif)$/i.test(String(file?.name ?? ''));
}

export class ImageError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export const IMAGE_MESSAGES = Object.freeze({
  'not-image': '사진(이미지) 파일만 올릴 수 있어요.',
  heic: '아이폰 사진(HEIC)은 이 기기에서 열 수 없어요. 사진을 캡처하거나 JPG로 저장해서 올려 주세요.',
  decode: '사진을 열 수 없어요. 다른 사진을 골라 주세요.',
  'too-big': '사진이 너무 커서 줄이지 못했어요. 다른 사진을 골라 주세요.',
});

async function decode(file) {
  // 휴대폰 사진의 회전 정보(EXIF)를 반영해서 열기
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* 아래 방법으로 */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 사진 파일 열기(회전 정보 반영) → 그릴 수 있는 사진(ImageBitmap 또는 Image)
 * 네 모서리 맞추기(#28)와 사진 줄이기에서 같이 씀
 * @throws {ImageError} code: not-image | heic | decode
 */
export async function openImage(file) {
  if (!looksLikeImage(file)) throw new ImageError('not-image', IMAGE_MESSAGES['not-image']);
  try {
    return await decode(file);
  } catch {
    throw isHeic(file)
      ? new ImageError('heic', IMAGE_MESSAGES.heic)
      : new ImageError('decode', IMAGE_MESSAGES.decode);
  }
}

function toBlob(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality));
}

/**
 * 사진 줄이기 → { blob, mime, width, height, originalSize }
 * @throws {ImageError} code: not-image | heic | decode | too-big
 */
export async function compressImage(file) {
  const source = await openImage(file);

  const srcW = source.width || source.naturalWidth;
  const srcH = source.height || source.naturalHeight;
  let best = null;

  // 화질·크기를 단계적으로 낮춰 목표 크기 안으로
  for (const [maxSide, quality] of UPLOAD_STEPS) {
    const { width, height } = fitSize(srcW, srcH, maxSide);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; // 투명한 그림은 흰 배경으로(검게 보이지 않게)
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high'; // 많이 줄여도 글씨가 거칠어지지 않게(#35)
    ctx.drawImage(source, 0, 0, width, height);

    let blob = await toBlob(canvas, 'image/webp', quality);
    if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/jpeg', quality);
    if (!blob) continue;
    best = { blob, mime: blob.type, width, height };
    if (blob.size <= TARGET_BYTES) break;
  }
  source.close?.();

  if (!best || best.blob.size > PHOTO_MAX_BYTES) throw new ImageError('too-big', IMAGE_MESSAGES['too-big']);
  return { ...best, originalSize: file.size };
}

// ───────────── 학생 화면용 사진(#8, #25, #35) ─────────────
// 교사 컴퓨터에서 만들어 학생마다 작품당 한 번만 보냄 → 와이파이 부담을 줄임
// 학생이 🔍로 크게 볼 때 글씨가 보이도록 긴 변 1080px(#35, 전에는 #25 720px)
export const THUMB_SIDE = 1080;
export const THUMB_TARGET_BYTES = 280 * 1024;
/** [긴 변, 화질] — 목표 크기보다 크면 다음 단계로 낮춤 */
export const THUMB_STEPS = Object.freeze([[THUMB_SIDE, 0.8], [THUMB_SIDE, 0.7], [900, 0.7], [720, 0.66]]);

/**
 * 받은 작품 사진으로 작은 사진 만들기 → { mime, data(ArrayBuffer) } | null
 * 크기가 목표보다 크면 화질·크기를 낮춰 다시 만듦
 */
export async function makeThumbnail(blob) {
  const source = await decode(blob);
  try {
    const srcW = source.width || source.naturalWidth;
    const srcH = source.height || source.naturalHeight;
    let best = null;
    for (const [maxSide, quality] of THUMB_STEPS) {
      const { width, height } = fitSize(srcW, srcH, maxSide);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, width, height);
      let out = await toBlob(canvas, 'image/webp', quality);
      if (!out || out.type !== 'image/webp') out = await toBlob(canvas, 'image/jpeg', quality);
      if (!out) continue;
      if (!best || out.size < best.size) best = out;
      if (out.size <= THUMB_TARGET_BYTES) break;
    }
    return best ? { mime: best.type, data: await best.arrayBuffer() } : null;
  } finally {
    source.close?.();
  }
}
