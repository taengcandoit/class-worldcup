import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Submissions } from '../src/submissions.mjs';
import { fitSize, isHeic, looksLikeImage } from '../src/image.mjs';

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

test('사진 크기 맞추기: 긴 변 1280, 비율 유지, 작은 사진은 그대로', () => {
  assert.deepEqual(fitSize(4032, 3024), { width: 1280, height: 960 });
  assert.deepEqual(fitSize(3024, 4032), { width: 960, height: 1280 });
  assert.deepEqual(fitSize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(fitSize(10000, 10), { width: 1280, height: 1 });   // 아주 가는 사진도 0이 되지 않음
  assert.throws(() => fitSize(0, 100));
  assert.throws(() => fitSize(NaN, 100));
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
