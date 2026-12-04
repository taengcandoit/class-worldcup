import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeName, uniqueName, isValidCode, isValidClientId, validateClientMessage,
  makeClientId, C2H, PHOTO_MAX_BYTES, NAME_MAX,
} from '../src/protocol.mjs';

const ch = code => String.fromCharCode(code);

test('이름 정리: 공백·줄바꿈·보이지 않는 문자 제거, 10자 제한', () => {
  assert.equal(normalizeName('  김민수  '), '김민수');
  assert.equal(normalizeName('김\n\t민수'), '김 민수');
  assert.equal(normalizeName('김' + ch(0x200b) + '민수' + ch(0x2028)), '김민수');
  assert.equal(normalizeName('가'.repeat(15)), '가'.repeat(NAME_MAX));
  assert.equal(normalizeName('😀'.repeat(12)).length, '😀'.repeat(NAME_MAX).length); // 이모지를 반으로 자르지 않음
  assert.equal(normalizeName('   '), '');
  assert.equal(normalizeName(null), '');
  assert.equal(normalizeName(123), '');
});

test('겹치는 이름에 번호 붙이기', () => {
  assert.equal(uniqueName('김민수', new Set()), '김민수');
  assert.equal(uniqueName('김민수', new Set(['김민수'])), '김민수(2)');
  assert.equal(uniqueName('김민수', new Set(['김민수', '김민수(2)'])), '김민수(3)');
});

test('참여 코드·학생 ID 형식', () => {
  assert.ok(isValidCode('0123'));
  for (const bad of ['123', '12345', 'abcd', ' 123', 1234, null]) assert.ok(!isValidCode(bad), String(bad));
  assert.ok(isValidClientId(makeClientId()));
  assert.ok(!isValidClientId('short'));
  assert.ok(!isValidClientId('<script>alert(1)</script>'));
});

test('hello 검사', () => {
  const id = makeClientId();
  assert.deepEqual(validateClientMessage({ type: 'hello', clientId: id, name: ' 김민수 ', extra: 'x' }),
    { ok: true, msg: { type: 'hello', clientId: id, name: '김민수' } }); // 모르는 항목은 버림
  assert.equal(validateClientMessage({ type: 'hello', clientId: 'bad', name: '김민수' }).reason, 'bad-client-id');
  assert.equal(validateClientMessage({ type: 'hello', clientId: id, name: '   ' }).reason, 'bad-name');
});

test('사진 검사: 형식·크기', () => {
  const ok = validateClientMessage({ type: 'photo', mime: 'image/webp', data: new ArrayBuffer(1000) });
  assert.ok(ok.ok);
  assert.ok(ok.msg.data instanceof ArrayBuffer);
  const view = validateClientMessage({ type: 'photo', mime: 'image/jpeg', data: new Uint8Array([1, 2, 3]) });
  assert.equal(view.msg.data.byteLength, 3);
  assert.equal(validateClientMessage({ type: 'photo', mime: 'text/html', data: new ArrayBuffer(10) }).reason, 'bad-mime');
  assert.equal(validateClientMessage({ type: 'photo', mime: 'image/png', data: new ArrayBuffer(0) }).reason, 'no-data');
  assert.equal(validateClientMessage({ type: 'photo', mime: 'image/png', data: 'abc' }).reason, 'no-data');
  assert.equal(validateClientMessage({ type: 'photo', mime: 'image/png', data: new ArrayBuffer(PHOTO_MAX_BYTES + 1) }).reason, 'too-big');
});

test('투표·연결 확인 검사', () => {
  assert.ok(validateClientMessage({ type: 'vote', matchKey: 'r1-m0', choice: 'a' }).ok);
  assert.equal(validateClientMessage({ type: 'vote', matchKey: 'r1-m0', choice: 'c' }).reason, 'bad-choice');
  assert.equal(validateClientMessage({ type: 'vote', matchKey: '', choice: 'a' }).reason, 'bad-match');
  assert.equal(validateClientMessage({ type: 'vote', matchKey: 'x'.repeat(65), choice: 'a' }).reason, 'bad-match');
  assert.ok(validateClientMessage({ type: C2H.PONG, t: 5 }).ok);
  assert.equal(validateClientMessage({ type: C2H.PONG, t: 'x' }).reason, 'bad-time');
});

test('형식이 아닌 메시지는 거절', () => {
  for (const bad of [null, undefined, 'hello', 42, [], { type: 'evil' }, {}]) {
    assert.equal(validateClientMessage(bad).ok, false, JSON.stringify(bad));
  }
});
