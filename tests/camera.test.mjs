// 학생 화면 '바로 찍기'(#27): 카메라 요청 조건·안내 문구·찍은 장면 그리기
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FACING, cameraConstraints, nextFacing, cameraError, shotSize, drawFrame, stopStream, SHOT_MAX_SIDE } from '../src/camera.mjs';

test('카메라 요청: 처음엔 뒤쪽 카메라를 원하지만 없으면 있는 카메라로(ideal), 소리는 안 씀', () => {
  const c = cameraConstraints();
  assert.equal(c.audio, false);
  assert.deepEqual(c.video.facingMode, { ideal: 'environment' });
  assert.deepEqual(cameraConstraints(FACING.FRONT).video.facingMode, { ideal: 'user' });
  assert.ok(!('exact' in c.video.facingMode), 'exact면 뒤쪽 카메라가 없는 크롬북에서 실패함');
});

test('카메라 바꾸기: 뒤 ↔ 앞', () => {
  assert.equal(nextFacing(FACING.BACK), FACING.FRONT);
  assert.equal(nextFacing(FACING.FRONT), FACING.BACK);
});

test('카메라를 못 켰을 때 안내: 이유마다 다르고, 모두 사진첩 고르기를 알려 줌(사용 중인 앱은 닫기 안내)', () => {
  const named = name => Object.assign(new Error(name), { name });
  const cases = {
    NotAllowedError: /허락되지 않았어요.*허용/,
    SecurityError: /허락되지 않았어요/,
    NotFoundError: /찾지 못했어요/,
    OverconstrainedError: /찾지 못했어요/,
    NotReadableError: /다른 앱이 쓰고 있어요/,
    TypeError: /켜지 못했어요/,
  };
  for (const [name, re] of Object.entries(cases)) assert.match(cameraError(named(name)), re, name);
  assert.match(cameraError(null, { secure: false }), /https/);
  assert.match(cameraError(null, { supported: false }), /쓸 수 없어요/);
  for (const name of ['NotAllowedError', 'NotFoundError', 'TypeError']) assert.match(cameraError(named(name)), /사진첩/);
  assert.match(cameraError(null, { secure: false }), /사진첩/);
});

test('찍을 사진 크기: 비율 그대로, 긴 변 2560px 이하(작은 카메라는 그대로)', () => {
  assert.deepEqual(shotSize(4032, 3024), { width: SHOT_MAX_SIDE, height: 1920 });
  assert.deepEqual(shotSize(1080, 1920), { width: 1080, height: 1920 });
  assert.deepEqual(shotSize(640, 480), { width: 640, height: 480 });
  assert.throws(() => shotSize(0, 0), '카메라 화면이 아직 없으면 찍지 않음');
});

test('찍은 장면은 좌우로 뒤집지 않음(앞쪽 카메라여도 글씨가 거울처럼 안 됨)', () => {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (_, k) => (...args) => calls.push([k, ...args]),
    set: (_, k, v) => { calls.push(['set', k, v]); return true; },
  });
  const video = { tag: 'video' };
  drawFrame(ctx, video, 640, 480);
  assert.deepEqual(calls.at(-1), ['drawImage', video, 0, 0, 640, 480], '왼쪽 위(0,0)부터 같은 방향으로 그림');
  assert.ok(!calls.some(([k]) => ['scale', 'setTransform', 'transform', 'translate'].includes(k)), '뒤집기·이동 없음');
});

test('카메라 끄기: 모든 트랙을 멈춤(카메라 불이 꺼짐), 없으면 그냥 넘어감', () => {
  const stopped = [];
  stopStream({ getTracks: () => [{ stop: () => stopped.push(1) }, { stop: () => stopped.push(2) }] });
  assert.deepEqual(stopped, [1, 2]);
  stopStream(null);
  stopStream(undefined);
});
