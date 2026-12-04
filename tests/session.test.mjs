// 교사 세션 + 학생 세션을 가짜 네트워크로 함께 돌려 보는 테스트
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Host, Client } from '../src/net.mjs';
import { TeacherSession } from '../src/teacher-session.mjs';
import { StudentSession, UPLOAD_MESSAGES } from '../src/student-session.mjs';
import { FakeNetwork, FakeClock } from './helpers/fake-peer.mjs';

const memStorage = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
};
const photo = (n, mime = 'image/webp') => ({ mime, data: new ArrayBuffer(n) });

let net, clock;
beforeEach(() => { net = new FakeNetwork(); clock = new FakeClock(); });

async function settle(promise, ms = 0) {
  let result, error, done = false;
  promise.then(r => { result = r; done = true; }, e => { error = e; done = true; });
  await clock.advance(ms);
  assert.ok(done, '아직 끝나지 않음');
  if (error) throw error;
  return result;
}

async function teacher() {
  const host = new Host({ PeerClass: net.PeerClass, timers: clock, codeFn: () => '1234' });
  const t = new TeacherSession({ host, now: clock.now });
  let changes = 0;
  t.on('change', () => changes++);
  const code = await settle(t.start());
  return { t, code, changes: () => changes };
}

async function student(code, name, storage = memStorage()) {
  const client = new Client({ PeerClass: net.PeerClass, timers: clock, storage });
  const s = new StudentSession({ client, timers: clock });
  const r = await settle(s.join(code, name));
  assert.equal(r.ok, true, r.message);
  await clock.advance(10);
  return s;
}

test('참여하면 학생에게 현재 단계(제출 중)와 제출 여부 전달', async () => {
  const { code } = await teacher();
  const s = await student(code, '가');
  assert.equal(s.state.connection, 'online');
  assert.equal(s.state.phase, 'submit');
  assert.equal(s.state.submitted, false);
  assert.ok(s.canUpload);
});

test('사진 보내기 → 교사 목록에 추가 → 학생은 제출 완료', async () => {
  const { t, code } = await teacher();
  const s = await student(code, '가');
  assert.equal(s.sendPhoto(photo(1000)), true);
  assert.equal(s.state.upload, 'sending');
  assert.equal(s.canUpload, false, '보내는 중에는 또 보낼 수 없음');
  await clock.advance(10);
  assert.equal(s.state.upload, 'sent');
  assert.equal(s.state.submitted, true);
  assert.equal(t.submissions.count, 1);
  assert.equal(t.submissions.list()[0].name, '가');
});

test('다시 내면 교체(작품 수 그대로)', async () => {
  const { t, code } = await teacher();
  const s = await student(code, '가');
  s.sendPhoto(photo(1000)); await clock.advance(10);
  s.sendPhoto(photo(2000)); await clock.advance(10);
  assert.equal(t.submissions.count, 1);
  assert.equal(t.submissions.list()[0].size, 2000);
});

test('여러 학생이 동시에 보내도 모두 받음', async () => {
  const { t, code } = await teacher();
  const kids = [];
  for (const n of ['가', '나', '다', '라', '마']) kids.push(await student(code, n));
  kids.forEach((k, i) => k.sendPhoto(photo(100 + i)));
  await clock.advance(20);
  assert.equal(t.submissions.count, 5);
  assert.ok(kids.every(k => k.state.submitted && k.state.upload === 'sent'));
});

test('제출 마감 → 학생 화면 마감, 보내려 하면 거절 / 다시 열면 제출 가능', async () => {
  const { t, code } = await teacher();
  const s = await student(code, '가');
  t.closeSubmissions();
  await clock.advance(10);
  assert.equal(s.state.phase, 'closed');
  assert.equal(s.canUpload, false);
  assert.equal(s.sendPhoto(photo(10)), false);
  assert.equal(s.state.uploadError, UPLOAD_MESSAGES.closed);
  assert.equal(t.submissions.count, 0);

  t.reopenSubmissions();
  await clock.advance(10);
  assert.equal(s.state.phase, 'submit');
  assert.equal(s.retry(), true, '마감 때 못 보낸 사진을 다시 보낼 수 있음');
  await clock.advance(10);
  assert.equal(t.submissions.count, 1);
});

test('학생 화면이 마감을 늦게 알아도 교사 쪽에서 거절', async () => {
  const { t, code } = await teacher();
  const s = await student(code, '가');
  t.submissions.close();               // 학생에게 알리지 않고 마감(전달 지연 상황)
  s.sendPhoto(photo(10));
  await clock.advance(10);
  assert.equal(s.state.upload, 'error');
  assert.equal(s.state.uploadError, UPLOAD_MESSAGES.closed);
  assert.equal(s.state.phase, 'closed', '거절과 함께 최신 단계도 받음');
  assert.equal(t.submissions.count, 0);
});

test('너무 큰 사진·이상한 형식은 바로 거절 안내(기다리지 않음), 다시 보내기 대상 아님', async () => {
  const { t, code } = await teacher();
  const s = await student(code, '가');
  s.sendPhoto(photo(4 * 1024 * 1024));
  await clock.advance(10);
  assert.equal(s.state.upload, 'error');
  assert.equal(s.state.uploadError, UPLOAD_MESSAGES.invalid);
  assert.equal(s.hasPhotoToRetry, false);
  s.sendPhoto(photo(10, 'text/html'));
  await clock.advance(10);
  assert.equal(s.state.uploadError, UPLOAD_MESSAGES.invalid);
  assert.equal(t.submissions.count, 0);
});

test('교사가 작품을 지우면 학생 화면도 미제출로 바뀜', async () => {
  const { t, code } = await teacher();
  const s = await student(code, '가');
  s.sendPhoto(photo(10)); await clock.advance(10);
  const id = t.submissions.list()[0].clientId;
  assert.equal(t.removeSubmission(id), true);
  await clock.advance(10);
  assert.equal(s.state.submitted, false);
  assert.equal(t.removeSubmission(id), false);
});

test('재접속하면 제출 여부를 다시 받음(새로고침해도 제출 완료 표시)', async () => {
  const { code } = await teacher();
  const storage = memStorage();
  const s1 = await student(code, '가', storage);
  s1.sendPhoto(photo(10)); await clock.advance(10);
  s1.leave();
  await clock.advance(100);
  const s2 = await student(code, '가', storage);     // 같은 기기에서 새로고침
  assert.equal(s2.state.submitted, true);
  assert.equal(s2.state.upload, 'idle');
});

test('보내는 중 연결이 끊기면 실패 표시, 다시 연결되면 다시 보내기', async () => {
  const { t, code } = await teacher();
  const s = await student(code, '가');
  net.silence([...net.peers.values()].at(-1).conns.find(x => x.open)); // 사진이 도착하지 않음
  s.sendPhoto(photo(10));
  await clock.advance(17000);                          // 학생 쪽이 끊김을 알아채
  assert.equal(s.state.upload, 'error');
  assert.equal(s.state.uploadError, UPLOAD_MESSAGES.disconnected);
  await clock.advance(5000);                           // 자동 재접속
  assert.equal(s.state.connection, 'online');
  assert.equal(s.retry(), true);
  await clock.advance(10);
  assert.equal(t.submissions.count, 1);
  assert.equal(s.state.submitted, true);
});

test('응답이 오지 않으면 30초 뒤 다시 보내기 안내', async () => {
  const { code } = await teacher();
  const client = new Client({ PeerClass: net.PeerClass, timers: clock, storage: memStorage() });
  const s = new StudentSession({ client, timers: clock, uploadTimeoutMs: 30000 });
  await settle(s.join(code, '가')); await clock.advance(10);
  // 교사가 결과를 보내지 않는 상황 흉내: 학생 쪽 send만 성공시키고 메시지는 버림
  const conn = [...net.peers.values()].at(-1).conns.find(x => x.open);
  const origSend = conn.send.bind(conn);
  conn.send = msg => (msg?.type === 'photo' ? undefined : origSend(msg));
  s.sendPhoto(photo(10));
  await clock.advance(29000);
  assert.equal(s.state.upload, 'sending');
  await clock.advance(2000);
  assert.equal(s.state.upload, 'error');
  assert.equal(s.state.uploadError, UPLOAD_MESSAGES.timeout);
});

test('연결 안 된 상태에서 보내기 → 안내', async () => {
  const client = new Client({ PeerClass: net.PeerClass, timers: clock, storage: memStorage() });
  const s = new StudentSession({ client, timers: clock });
  assert.equal(s.sendPhoto(photo(10)), false);
  assert.equal(s.state.uploadError, UPLOAD_MESSAGES.offline);
});

test('참여 실패 이유 안내', async () => {
  await teacher();
  const client = new Client({ PeerClass: net.PeerClass, timers: clock, storage: memStorage() });
  const s = new StudentSession({ client, timers: clock });
  const r = await settle(s.join('9999', '가'));
  assert.equal(r.ok, false);
  assert.match(r.message, /방을 찾을 수 없어요/);
});

test('교사 화면 갱신 신호(change)가 참여·제출 때 옴', async () => {
  const { code, changes } = await teacher();
  const before = changes();
  const s = await student(code, '가');
  s.sendPhoto(photo(10)); await clock.advance(10);
  assert.ok(changes() >= before + 2);
});
