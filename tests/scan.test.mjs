// 네 모서리 맞춰 펴기(#28) 계산 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  orderCorners, isConvex, clampPoint, defaultCorners, homography, applyHomography,
  outputSize, warpQuad, toGray, otsuThreshold, detectPaper, quadArea, scaleCorners, EDGE_INSET,
} from '../src/scan.mjs';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} ≈ ${b} (±${tol})`);
const nearPt = (p, q, tol, msg) => { near(p.x, q.x, tol, `${msg} x`); near(p.y, q.y, tol, `${msg} y`); };

/** 점이 볼록 사각형 안에 있는지 */
function inside(q, x, y) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4];
    const c = Math.sign((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x));
    if (c === 0) continue;
    if (sign === 0) sign = c; else if (c !== sign) return false;
  }
  return true;
}

/** 책상(어두운 색) 위에 종이(밝은 색, 글씨 줄 몇 개)가 놓인 가짜 사진 → RGBA */
function fakePhoto(w, h, quad, { paper = [240, 238, 230], desk = [70, 60, 50], noise = 12, seed = 7, lines = true } = {}) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 2;
  const data = new Uint8ClampedArray(w * h * 4);
  // 종이 안쪽 좌표(0~1)를 알려고 종이 → 단위 사각형 변환
  const toUnit = homography(quad, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let col = desk;
      if (inside(quad, x + 0.5, y + 0.5)) {
        col = paper;
        const u = applyHomography(toUnit, x + 0.5, y + 0.5);
        // 글씨처럼 짧은 검은 줄(종이 가장자리에는 없음)
        if (lines && u.x > 0.15 && u.x < 0.85 && Math.abs(((u.y * 8) % 1) - 0.5) < 0.06 && u.y > 0.15 && u.y < 0.85) col = [30, 30, 30];
      }
      const n = rnd() * noise;
      data[i] = col[0] + n; data[i + 1] = col[1] + n; data[i + 2] = col[2] + n; data[i + 3] = 255;
    }
  }
  return data;
}

test('점 순서 정리: 아무 순서로 줘도 왼쪽 위부터 시계 방향, 꼬인 사각형이 안 됨', () => {
  const tl = { x: 10, y: 12 }, tr = { x: 200, y: 20 }, br = { x: 190, y: 150 }, bl = { x: 5, y: 140 };
  for (const shuffled of [[br, tl, bl, tr], [tr, bl, tl, br], [bl, br, tr, tl], [tl, tr, br, bl]]) {
    assert.deepEqual(orderCorners(shuffled), [tl, tr, br, bl]);
  }
  // 학생이 점을 엇갈리게 끌어 놓은 경우(왼쪽 위 ↔ 오른쪽 위를 바꿈) → X자가 아닌 사각형으로
  const twisted = [tr, tl, br, bl];
  assert.equal(isConvex(twisted), false, '그대로 이으면 꼬인 사각형');
  assert.equal(isConvex(orderCorners(twisted)), true, '정리하면 볼록 사각형');
  // 비스듬히 45° 돌린 종이(마름모)도
  const diamond = [{ x: 100, y: 0 }, { x: 200, y: 100 }, { x: 100, y: 200 }, { x: 0, y: 100 }];
  assert.equal(isConvex(orderCorners([diamond[2], diamond[0], diamond[3], diamond[1]])), true);
  assert.throws(() => orderCorners([tl, tr, br]));
});

test('볼록 검사: 한 점이 안쪽으로 들어가 움푹하면 펼 수 없음', () => {
  assert.equal(isConvex([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]), true);
  assert.equal(isConvex([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 3, y: 3 }, { x: 0, y: 10 }]), false);
  assert.equal(isConvex([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }]), false, '세 점이 한 줄');
});

test('점은 사진 밖으로 나가지 않음, 못 찾았을 때 점은 가장자리 4% 안쪽', () => {
  assert.deepEqual(clampPoint({ x: -5, y: 300 }, 200, 100), { x: 0, y: 100 });
  assert.deepEqual(clampPoint({ x: 50, y: 50 }, 200, 100), { x: 50, y: 50 });
  const d = defaultCorners(1000, 500);
  assert.equal(EDGE_INSET, 0.04);
  assert.deepEqual(d, [{ x: 40, y: 20 }, { x: 960, y: 20 }, { x: 960, y: 480 }, { x: 40, y: 480 }]);
});

test('원근 보정 계산: 네 점을 정확히 직사각형 네 귀퉁이로 옮김', () => {
  const quad = [{ x: 120, y: 80 }, { x: 900, y: 140 }, { x: 860, y: 700 }, { x: 60, y: 620 }];
  const rect = [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 800, y: 600 }, { x: 0, y: 600 }];
  const h = homography(quad, rect);
  for (let i = 0; i < 4; i++) nearPt(applyHomography(h, quad[i].x, quad[i].y), rect[i], 1e-6, `귀퉁이 ${i}`);
  // 거꾸로 변환도 맞음
  const back = homography(rect, quad);
  const mid = applyHomography(back, 400, 300);
  nearPt(applyHomography(h, mid.x, mid.y), { x: 400, y: 300 }, 1e-6, '가운데 왕복');
  // 한 줄에 놓인 점들로는 사각형이 안 됨
  assert.throws(() => homography([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }], rect));
});

test('펼친 사진 크기: 마주 보는 변 중 긴 쪽, 긴 변 1920px 이하', () => {
  assert.deepEqual(outputSize([{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 300 }, { x: 0, y: 300 }]), { width: 400, height: 300 });
  // 원근 때문에 아래 변이 더 긴 사다리꼴 → 긴 변 기준
  assert.deepEqual(outputSize([{ x: 100, y: 0 }, { x: 300, y: 0 }, { x: 400, y: 300 }, { x: 0, y: 300 }]), { width: 400, height: Math.round(Math.hypot(100, 300)) });
  const big = outputSize([{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 2000 }, { x: 0, y: 2000 }]);
  assert.deepEqual(big, { width: 1920, height: 1280 });
});

test('펴기: 비스듬히 찍힌 종이 → 반듯한 직사각형(가장자리까지 종이, 책상은 안 들어감)', () => {
  const w = 320, h = 240;
  const quad = [{ x: 60, y: 40 }, { x: 270, y: 25 }, { x: 290, y: 210 }, { x: 35, y: 200 }];
  const src = { data: fakePhoto(w, h, quad, { noise: 0 }), width: w, height: h };
  const out = warpQuad(src, quad, 200, 150);
  assert.equal(out.length, 200 * 150 * 4);
  const px = (x, y) => { const i = (y * 200 + x) * 4; return [out[i], out[i + 1], out[i + 2]]; };
  // 네 귀퉁이 근처와 가장자리 가운데: 모두 종이색(밝음)
  for (const [x, y] of [[2, 2], [197, 2], [197, 147], [2, 147], [100, 1], [100, 148], [1, 75], [198, 75]]) {
    assert.ok(px(x, y)[0] > 200, `(${x},${y})는 종이: ${px(x, y)}`);
  }
  // 글씨 줄은 펼친 뒤 가로로 곧게: 한 줄(y)을 따라가면 가운데 부분이 모두 어두움
  let lineY = -1;
  for (let y = 20; y < 130 && lineY < 0; y++) if (px(100, y)[0] < 80) lineY = y;
  assert.ok(lineY > 0, '글씨 줄을 찾음');
  for (let x = 40; x <= 160; x += 10) assert.ok(px(x, lineY + 1)[0] < 120 || px(x, lineY)[0] < 120, `줄이 곧음 x=${x}`);
});

test('밝기 기준값(오츠): 어두운 책상과 밝은 종이 사이', () => {
  const g = new Uint8Array(1000);
  g.fill(60, 0, 600); g.fill(230, 600);
  const t = otsuThreshold(g);
  assert.ok(t >= 60 && t < 230, `기준값 ${t}`);
  const rgba = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]);
  assert.deepEqual([...toGray(rgba, 3, 1)], [255, 0, 76]);
});

test('종이 자동 찾기: 똑바로·기울어짐·원근(사다리꼴)·45° 가까이 돌린 종이', () => {
  const w = 240, h = 180;
  const cases = {
    똑바로: [{ x: 40, y: 30 }, { x: 200, y: 30 }, { x: 200, y: 150 }, { x: 40, y: 150 }],
    기울어짐: [{ x: 50, y: 40 }, { x: 190, y: 20 }, { x: 205, y: 130 }, { x: 65, y: 155 }],
    원근: [{ x: 70, y: 30 }, { x: 170, y: 32 }, { x: 225, y: 168 }, { x: 15, y: 165 }],
    많이돌림: [{ x: 120, y: 8 }, { x: 205, y: 80 }, { x: 125, y: 172 }, { x: 35, y: 95 }],
  };
  for (const [name, quad] of Object.entries(cases)) {
    const gray = toGray(fakePhoto(w, h, quad), w, h);
    const r = detectPaper(gray, w, h);
    assert.equal(r.found, true, `${name}: 찾음`);
    const want = orderCorners(quad);
    r.corners.forEach((p, i) => nearPt(p, want[i], 4, `${name} 귀퉁이 ${i}`));
  }
});

test('종이 자동 찾기: 어두운 종이 + 밝은 책상도', () => {
  const w = 200, h = 150;
  const quad = [{ x: 40, y: 30 }, { x: 165, y: 22 }, { x: 170, y: 125 }, { x: 30, y: 120 }];
  const gray = toGray(fakePhoto(w, h, quad, { paper: [50, 70, 120], desk: [235, 235, 235], lines: false }), w, h);
  const r = detectPaper(gray, w, h);
  assert.equal(r.found, true);
  r.corners.forEach((p, i) => nearPt(p, quad[i], 4, `귀퉁이 ${i}`));
});

test('종이를 못 찾는 사진 → found: false, 점은 가장자리 근처(안내용)', () => {
  const w = 160, h = 120;
  const flat = new Uint8Array(w * h).fill(200); // 밋밋한 사진
  // 이미 종이만 꽉 차게 잘린 사진(책상이 없음)
  const full = toGray(fakePhoto(w, h, [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]), w, h);
  // 잡동사니(바둑판) 사진
  const checker = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) checker[y * w + x] = ((x >> 3) + (y >> 3)) % 2 ? 230 : 40;
  // 너무 작은 종이
  const tiny = toGray(fakePhoto(w, h, [{ x: 70, y: 50 }, { x: 85, y: 50 }, { x: 85, y: 62 }, { x: 70, y: 62 }]), w, h);
  for (const [name, g] of Object.entries({ flat, full, checker, tiny })) {
    const r = detectPaper(g, w, h);
    assert.equal(r.found, false, `${name}: 못 찾음`);
    assert.deepEqual(r.corners, defaultCorners(w, h));
  }
});

test('작은 사진에서 찾은 점 → 원본 좌표로, 넓이 계산', () => {
  assert.deepEqual(scaleCorners([{ x: 10, y: 20 }], 4), [{ x: 40, y: 80 }]);
  assert.deepEqual(scaleCorners([{ x: 10, y: 20 }], 2, 3), [{ x: 20, y: 60 }]);
  assert.equal(quadArea([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }]), 12);
});
