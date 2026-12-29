import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Submissions } from '../src/submissions.mjs';
import { fitSize, isHeic, looksLikeImage, MAX_SIDE, TARGET_BYTES, UPLOAD_STEPS, THUMB_SIDE, THUMB_STEPS, THUMB_TARGET_BYTES } from '../src/image.mjs';
import { THUMB_MAX_BYTES, PHOTO_MAX_BYTES } from '../src/protocol.mjs';

const photo = n => ({ mime: 'image/webp', data: new ArrayBuffer(n) });
const kid = (id, name = id) => ({ clientId: id, name });

test('학생 1명당 작품 1개: 다시 내면 교체, 처음 낸 순서 유지', () => {
  const s = new Submissions();
  assert.deepEqual(s.submit(kid('a'), photo(10), 1).replaced, false);
  s.submit(kid('b'), photo(20), 2);
  const r = s.submit(kid('a'), photo(30), 3);
  assert.equal(r.ok, true);
  assert.equal(r.replaced, true);
  assert.equal(s.count, 2);
  assert.deepEqual(s.list().map(i => [i.clientId, i.size]), [['a', 30], ['b', 20]]);
  assert.ok(s.get('a').version > s.get('b').version);
});

test('제출 마감 후에는 받지 않고, 다시 열면 받음', () => {
  const s = new Submissions();
  s.close();
  assert.deepEqual(s.submit(kid('a'), photo(10)), { ok: false, reason: 'closed' });
  assert.equal(s.count, 0);
  s.reopen();
  assert.equal(s.submit(kid('a'), photo(10)).ok, true);
});

test('작품 삭제', () => {
  const s = new Submissions();
  s.submit(kid('a'), photo(10));
  assert.equal(s.remove('a'), true);
  assert.equal(s.remove('a'), false);
  assert.equal(s.has('a'), false);
});

test('사진 크기 맞추기: 긴 변 1920, 비율 유지, 작은 사진은 그대로', () => {
  assert.deepEqual(fitSize(4032, 3024), { width: 1920, height: 1440 });
  assert.deepEqual(fitSize(3024, 4032), { width: 1440, height: 1920 });
  assert.deepEqual(fitSize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(fitSize(10000, 10), { width: 1920, height: 2 });   // 아주 가는 사진도 0이 되지 않음
  assert.throws(() => fitSize(0, 100));
  assert.throws(() => fitSize(NaN, 100));
});

test('제출 사진(#35): 긴 변 1920px부터, 단계마다 작아지고 상한보다 넉넉히 작게', () => {
  assert.equal(MAX_SIDE, 1920);
  assert.deepEqual(UPLOAD_STEPS[0], [1920, 0.82]);
  for (let i = 1; i < UPLOAD_STEPS.length; i++) {
    const [ps, pq] = UPLOAD_STEPS[i - 1];
    const [cs, cq] = UPLOAD_STEPS[i];
    assert.ok(cs <= ps && cq <= pq && (cs < ps || cq < pq), '다음 단계는 더 작게');
  }
  assert.ok(PHOTO_MAX_BYTES >= TARGET_BYTES * 2);
});

test('학생 화면용 사진(#25, #35): 긴 변 1080px부터, 글씨가 보이게 화질 0.7 이상으로 시작', () => {
  assert.equal(THUMB_SIDE, 1080);
  assert.deepEqual(THUMB_STEPS[0], [1080, 0.8]);
  assert.ok(THUMB_STEPS.every(([side, q]) => side >= 720 && q >= 0.66), '줄여도 긴 변 720px·화질 0.66 아래로는 안 내려감');
  for (let i = 1; i < THUMB_STEPS.length; i++) {
    const [ps, pq] = THUMB_STEPS[i - 1];
    const [cs, cq] = THUMB_STEPS[i];
    assert.ok(cs <= ps && cq <= pq && (cs < ps || cq < pq), '단계마다 크기나 화질이 낮아짐');
  }
  // 세로로 긴 작품(A4 학습지)도 긴 변 1080px
  assert.deepEqual(fitSize(3024, 4032, THUMB_SIDE), { width: 810, height: 1080 });
  // 받는 쪽 상한은 목표 크기보다 넉넉하게(목표를 조금 넘는 사진도 버리지 않음)
  assert.ok(THUMB_MAX_BYTES >= THUMB_TARGET_BYTES * 2);
});

test('아이폰 HEIC와 이미지 파일 구분', () => {
  assert.ok(isHeic({ type: 'image/heic', name: 'a.jpg' }));
  assert.ok(isHeic({ type: '', name: 'IMG_0001.HEIC' }));
  assert.ok(!isHeic({ type: 'image/jpeg', name: 'a.jpg' }));
  assert.ok(looksLikeImage({ type: 'image/png', name: 'x' }));
  assert.ok(looksLikeImage({ type: '', name: 'IMG_0001.HEIC' }));
  assert.ok(!looksLikeImage({ type: 'application/pdf', name: 'a.pdf' }));
  assert.ok(!looksLikeImage({ type: '', name: 'notes.txt' }));
});
