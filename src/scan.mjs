// 우리 반 월드컵 — 네 모서리 맞춰 펴기(#28): 휴대폰 스캔 앱처럼
// 사진 속 종이 테두리를 찾아 네 점을 놓고, 비스듬한 종이를 반듯한 직사각형으로 폄(원근 보정)
// 무거운 외부 도구(OpenCV.js, 약 8MB)를 쓰지 않고 직접 계산 → 크롬북에서도 가볍게
// 이 파일은 화면(DOM)을 쓰지 않는 계산만 있어서 node 테스트로 확인함

import { fitSize, MAX_SIDE } from './image.mjs';

/** 종이 찾기는 작은 사진(긴 변 240px)으로 → 빠름 */
export const DETECT_SIDE = 240;
/** 펼 때 쓰는 원본 사진의 긴 변 최대(이보다 크면 줄여서 씀) */
export const WARP_SOURCE_SIDE = 2048;
/** 종이를 못 찾았을 때 점을 놓는 위치: 가장자리에서 4% 안쪽 */
export const EDGE_INSET = 0.04;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** 네 점의 넓이(신발끈 공식, 순서대로 이은 사각형) */
export function quadArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

/**
 * 점 순서 정리 → [왼쪽 위, 오른쪽 위, 오른쪽 아래, 왼쪽 아래]
 * 가운데를 기준으로 각도 순서로 이어서, 점을 아무렇게나 옮겨도 선이 꼬인(X자) 사각형이 되지 않음
 */
export function orderCorners(points) {
  if (!Array.isArray(points) || points.length !== 4) throw new Error('점 네 개가 필요해요.');
  const pts = points.map(p => ({ x: Number(p.x), y: Number(p.y) }));
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4;
  const cy = pts.reduce((s, p) => s + p.y, 0) / 4;
  // 화면 좌표(아래로 갈수록 y가 큼)에서 각도가 커지는 쪽 = 시계 방향
  pts.sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let start = 0;
  for (let i = 1; i < 4; i++) if (pts[i].x + pts[i].y < pts[start].x + pts[start].y) start = i;
  return [0, 1, 2, 3].map(i => pts[(start + i) % 4]);
}

/** 볼록한 사각형인지(한 점이 안쪽으로 들어가 움푹하면 펼 수 없음) */
export function isConvex(corners) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross(corners[i], corners[(i + 1) % 4], corners[(i + 2) % 4]);
    if (Math.abs(c) < 1e-9) return false;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return true;
}

/** 점이 사진 밖으로 나가지 않게 */
export function clampPoint(p, width, height) {
  return { x: Math.min(width, Math.max(0, p.x)), y: Math.min(height, Math.max(0, p.y)) };
}

/** 종이를 못 찾았을 때 놓을 네 점(가장자리 근처) */
export function defaultCorners(width, height, inset = EDGE_INSET) {
  const dx = width * inset, dy = height * inset;
  return [
    { x: dx, y: dy }, { x: width - dx, y: dy },
    { x: width - dx, y: height - dy }, { x: dx, y: height - dy },
  ];
}

/**
 * 원근 보정 계산: from의 네 점을 to의 네 점으로 옮기는 변환(호모그래피) → 숫자 8개
 * x' = (h0·x + h1·y + h2) / (h6·x + h7·y + 1),  y' = (h3·x + h4·y + h5) / (h6·x + h7·y + 1)
 */
export function homography(from, to) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i], { x: u, y: v } = to[i];
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u, u]);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v, v]);
  }
  // 가우스 소거(부분 피벗)
  for (let c = 0; c < 8; c++) {
    let piv = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (Math.abs(A[piv][c]) < 1e-12) throw new Error('네 점으로 사각형을 만들 수 없어요.');
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      if (f === 0) continue;
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((row, i) => row[8] / row[i]);
}

/** 변환 적용 */
export function applyHomography(h, x, y) {
  const w = h[6] * x + h[7] * y + 1;
  return { x: (h[0] * x + h[1] * y + h[2]) / w, y: (h[3] * x + h[4] * y + h[5]) / w };
}

/** 펼친 사진 크기: 마주 보는 두 변 중 긴 쪽, 긴 변은 max 이하(비율 유지) */
export function outputSize(corners, max = MAX_SIDE) {
  const [tl, tr, br, bl] = corners;
  const w = Math.max(dist(tl, tr), dist(bl, br));
  const h = Math.max(dist(tl, bl), dist(tr, br));
  return fitSize(Math.max(1, w), Math.max(1, h), max);
}

/**
 * 펴기: 사진(RGBA) 속 네 점 안쪽을 outW×outH 직사각형으로 → RGBA(Uint8ClampedArray)
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} src
 * @param {Array<{x:number,y:number}>} corners [왼쪽 위, 오른쪽 위, 오른쪽 아래, 왼쪽 아래] (사진 픽셀 좌표)
 */
export function warpQuad(src, corners, outW, outH) {
  const { data, width: sw, height: sh } = src;
  const rect = [{ x: 0, y: 0 }, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH }];
  const h = homography(rect, corners); // 결과 픽셀 → 원본 위치(빈 곳 없이 채우려고 거꾸로 계산)
  const out = new Uint8ClampedArray(outW * outH * 4);
  const maxX = sw - 1, maxY = sh - 1;
  let o = 0;
  for (let v = 0; v < outH; v++) {
    const yy = v + 0.5;
    // 한 줄 안에서는 분자·분모가 u에 대해 일정하게 늘어남 → 더하기만으로 계산
    let nx = h[0] * 0.5 + h[1] * yy + h[2];
    let ny = h[3] * 0.5 + h[4] * yy + h[5];
    let dw = h[6] * 0.5 + h[7] * yy + 1;
    for (let u = 0; u < outW; u++) {
      let x = nx / dw - 0.5, y = ny / dw - 0.5; // 픽셀 가운데 기준
      if (x < 0) x = 0; else if (x > maxX) x = maxX;
      if (y < 0) y = 0; else if (y > maxY) y = maxY;
      const x0 = x | 0, y0 = y | 0;
      const x1 = x0 < maxX ? x0 + 1 : x0, y1 = y0 < maxY ? y0 + 1 : y0;
      const fx = x - x0, fy = y - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
      for (let c = 0; c < 4; c++) {
        const top = data[i00 + c] + (data[i10 + c] - data[i00 + c]) * fx;
        const bot = data[i01 + c] + (data[i11 + c] - data[i01 + c]) * fx;
        out[o++] = top + (bot - top) * fy + 0.5;
      }
      nx += h[0]; ny += h[3]; dw += h[6];
    }
  }
  return out;
}

/** RGBA → 밝기(0~255) */
export function toGray(rgba, width, height) {
  const g = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) {
    g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  }
  return g;
}

/** 밝은 곳/어두운 곳을 나누는 기준값(오츠 방법) */
export function otsuThreshold(gray) {
  const hist = new Array(256).fill(0);
  for (const v of gray) hist[v]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, t = 127;
  for (let i = 0; i < 256; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; t = i; }
  }
  return t;
}

/** 볼록 껍질(모노톤 체인) */
function convexHull(points) {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (pts.length < 3) return pts;
  const lower = [], upper = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** 껍질 위의 점 4개로 가장 넓은 사각형(끝점에서 시작해 한 점씩 바꿔 보며 넓힘) */
function bestQuad(hull) {
  const pick = f => hull.reduce((a, b) => (f(b) > f(a) ? b : a));
  let q = [pick(p => -(p.x + p.y)), pick(p => p.x - p.y), pick(p => p.x + p.y), pick(p => p.y - p.x)];
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    for (let i = 0; i < 4; i++) {
      let bestP = q[i], bestA = quadArea(q);
      for (const p of hull) {
        const t = q.slice();
        t[i] = p;
        const a = quadArea(t);
        if (a > bestA + 1e-9 && isConvex(t)) { bestA = a; bestP = p; }
      }
      if (bestP !== q[i]) { q[i] = bestP; changed = true; }
    }
    if (!changed) break;
  }
  return q;
}

/** mask(1인 칸)에서 가장 큰 덩어리 → { size, edges(테두리 칸들), touches(닿은 사진 변 수) } */
function largestBlob(mask, w, h) {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let best = null, id = 0;
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || label[start]) continue;
    id++;
    let top = 0, size = 0;
    stack[top++] = start;
    label[start] = id;
    while (top) {
      const i = stack[--top];
      size++;
      const x = i % w, y = (i - x) / w;
      if (x > 0 && mask[i - 1] && !label[i - 1]) { label[i - 1] = id; stack[top++] = i - 1; }
      if (x < w - 1 && mask[i + 1] && !label[i + 1]) { label[i + 1] = id; stack[top++] = i + 1; }
      if (y > 0 && mask[i - w] && !label[i - w]) { label[i - w] = id; stack[top++] = i - w; }
      if (y < h - 1 && mask[i + w] && !label[i + w]) { label[i + w] = id; stack[top++] = i + w; }
    }
    if (!best || size > best.size) best = { id, size };
  }
  if (!best) return null;
  // 줄마다 왼쪽·오른쪽 끝, 칸마다 위·아래 끝 → 테두리 점(껍질 계산용)
  const edges = [];
  const touch = { l: false, r: false, t: false, b: false };
  for (let y = 0; y < h; y++) {
    let l = -1, r = -1;
    for (let x = 0; x < w; x++) if (label[y * w + x] === best.id) { if (l < 0) l = x; r = x; }
    if (l >= 0) {
      edges.push({ x: l, y: y + 0.5 }, { x: r + 1, y: y + 0.5 });
      if (l === 0) touch.l = true;
      if (r === w - 1) touch.r = true;
      if (y === 0) touch.t = true;
      if (y === h - 1) touch.b = true;
    }
  }
  for (let x = 0; x < w; x++) {
    let t = -1, b = -1;
    for (let y = 0; y < h; y++) if (label[y * w + x] === best.id) { if (t < 0) t = y; b = y; }
    if (t >= 0) edges.push({ x: x + 0.5, y: t }, { x: x + 0.5, y: b + 1 });
  }
  const touches = Object.values(touch).filter(Boolean).length;
  return { size: best.size, edges, touches };
}

/**
 * 사진 속 종이 찾기(작게 줄인 밝기 사진으로)
 * 종이(밝음)와 책상(어두움)을 나눠 가장 큰 덩어리를 찾고, 그 테두리에 가장 잘 맞는 사각형을 고름.
 * 반대로 어두운 종이·밝은 책상도 시도. 믿을 만하지 않으면 found: false + 가장자리 근처 네 점.
 * @returns {{ found: boolean, corners: Array<{x:number,y:number}> }} 좌표는 받은 사진(w×h) 기준
 */
export function detectPaper(gray, w, h) {
  const total = w * h;
  const fallback = { found: false, corners: defaultCorners(w, h) };
  if (total < 64) return fallback;
  const t = otsuThreshold(gray);
  // 밝은 쪽·어두운 쪽 평균 차이가 작으면(밋밋한 사진) 종이를 나눌 수 없음
  let sumHi = 0, nHi = 0, sumLo = 0;
  for (const v of gray) { if (v > t) { sumHi += v; nHi++; } else sumLo += v; }
  if (!nHi || nHi === total || sumHi / nHi - sumLo / (total - nHi) < 40) return fallback;

  let best = null;
  for (const bright of [true, false]) {
    const mask = new Uint8Array(total);
    for (let i = 0; i < total; i++) mask[i] = bright ? gray[i] > t : gray[i] <= t;
    const blob = largestBlob(mask, w, h);
    if (!blob) continue;
    const share = blob.size / total;
    if (share < 0.1 || share > 0.97) continue;   // 너무 작거나, 사진 전체(이미 꽉 찬 사진)
    if (blob.touches >= 4) continue;             // 네 변에 다 닿으면 종이가 아니라 배경
    const hull = convexHull(blob.edges);
    if (hull.length < 4) continue;
    const quad = orderCorners(bestQuad(hull));
    if (!isConvex(quad)) continue;
    const qa = quadArea(quad), ha = quadArea(hull);
    const fit = Math.min(qa / ha, blob.size / qa); // 사각형에 가까울수록 1
    const minSide = Math.min(...quad.map((p, i) => dist(p, quad[(i + 1) % 4])));
    if (fit < 0.85 || minSide < Math.min(w, h) * 0.15) continue;
    if (!best || fit > best.fit) best = { fit, quad };
  }
  return best ? { found: true, corners: best.quad } : fallback;
}

/** 좌표 배율 바꾸기(작은 사진에서 찾은 점 → 원본 사진 좌표) */
export function scaleCorners(corners, sx, sy = sx) {
  return corners.map(p => ({ x: p.x * sx, y: p.y * sy }));
}
