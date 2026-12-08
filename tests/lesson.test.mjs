// #11 수업 기록: 걸린 시간·최대 동시 접속·끊긴 기기 수·새로고침 횟수
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { LessonLog, duration, clock as hhmm } from '../src/lesson-log.mjs';
import { Host, Client } from '../src/net.mjs';
import { TeacherSession, STAGES } from '../src/teacher-session.mjs';
import { StudentSession } from '../src/student-session.mjs';
import { Recovery } from '../src/recovery.mjs';
import { memoryStore } from '../src/store.mjs';
import { FakeNetwork, FakeClock } from './helpers/fake-peer.mjs';

// ───────────── 기록 단위 ─────────────

test('걸린 시간 글자', () => {
  assert.equal(duration(45 * 1000), '1분 미만');
  assert.equal(duration(26 * 60000 + 59000), '26분');
  assert.equal(duration(60 * 60000), '1시간');
  assert.equal(duration(65 * 60000), '1시간 5분');
  assert.equal(duration(-1), '-');
  assert.equal(duration(NaN), '-');
});

test('끊김·다시 연결: 같은 기기가 여러 번 끊겨도 기기 수는 하나, 최대 동시 접속', () => {
  const log = new LessonLog({ now: () => 0 });
  log.student('a', true, 1);
  log.student('b', true, 2);
  log.student('c', true, 3);
  log.student('a', false, 2);
  log.student('a', false, 2); // 같은 끊김이 두 번 와도 한 번
  log.student('a', true, 3);
  log.student('a', false, 2);
  log.student('b', false, 1);
  log.student('a', true, 2);
  assert.equal(log.disconnects, 3);
  assert.equal(log.droppedDevices, 2);
  assert.equal(log.reconnects, 2);
  assert.equal(log.peakOnline, 3);
  log.student('d', true, 3); // 처음 들어온 학생은 다시 연결이 아님
  assert.equal(log.reconnects, 2);
});

test('선생님 새로고침: 학생이 돌아오는 것은 다시 연결로 세고, 끊김으로는 세지 않음', () => {
  const log = new LessonLog({ now: () => 0 });
  log.student('a', true, 1);
  log.student('b', true, 2);
  log.resumed(['a', 'b']);
  log.student('a', true, 1);
  log.student('b', true, 2);
  assert.equal(log.refreshes, 1);
  assert.equal(log.disconnects, 0);
  assert.equal(log.reconnects, 2);
});

test('저장·되살리기, 망가진 기록은 0으로', () => {
  let now = 1000;
  const log = new LessonLog({ now: () => now });
  log.opened();
  now = 5000; log.opened(); // 처음 연 시각은 바뀌지 않음
  assert.equal(log.openedAt, 1000);
  log.student('a', true, 1); log.student('a', false, 0);
  log.playStarted(); now = 9000; log.playStarted();
  log.finished();
  const copy = new LessonLog({ now: () => now });
  copy.restore(JSON.parse(JSON.stringify(log.toJSON())));
  assert.deepEqual(copy.toJSON(), log.toJSON());
  assert.equal(copy.playStartedAt, 5000);
  assert.equal(copy.droppedDevices, 1);

  const bad = new LessonLog();
  bad.restore({ openedAt: 'x', disconnects: -3, reconnects: 1.5, dropped: [1, 'a', null], finishes: 'many' });
  assert.deepEqual(bad.toJSON(), { openedAt: null, playStartedAt: null, finishedAt: null, finishes: 0, peakOnline: 0, disconnects: 0, reconnects: 0, refreshes: 0, dropped: ['a'] });
  bad.restore(null); // 오류 없이 넘어감
});

test('수업 기록 글: 시각·걸린 시간·참여·방식·연결 + 직접 적을 칸, 학생 이름은 없음', () => {
  const base = new Date(2026, 11, 9, 9, 5).getTime();
  let now = base;
  const log = new LessonLog({ now: () => now });
  log.opened();
  log.student('a', true, 1); log.student('b', true, 2);
  log.student('b', false, 1); log.student('b', true, 2);
  now = base + 10 * 60000; log.playStarted();
  now = base + 26 * 60000; log.finished();
  now = base + 40 * 60000; // 나중에 복사해도 우승 시각 기준
  const text = log.report({ students: 25, works: 24, settings: { anonymous: true, mode: 'vote', voteSeconds: 20 } });
  const lines = text.split('\n');
  assert.equal(lines[0], '[우리 반 월드컵 수업 기록] 2026-12-09');
  assert.equal(lines[1], `- 시각: 방 열기 09:05 · 진행 시작 09:15 · 우승 09:31`);
  assert.equal(lines[2], '- 걸린 시간: 작품 모으기 10분 · 토너먼트 16분 · 전체 26분');
  assert.equal(lines[3], '- 참여: 학생 25명(최대 동시 접속 2명) · 작품 24개');
  assert.equal(lines[4], '- 방식: 학생 투표(20초) · 익명');
  assert.equal(lines[5], '- 연결: 끊김 1번(기기 1대) · 다시 연결 1번 · 선생님 화면 새로고침 0번');
  assert.match(text, /- 사용 기기: /);
  assert.match(text, /- 학생 의견: /);
  assert.match(text, /- 고칠 점: /);
  assert.equal(hhmm(base), '09:05');

  // 아직 시작 전이면 전체 시간만
  const fresh = new LessonLog({ now: () => base + 3 * 60000 });
  fresh.restore({ openedAt: base });
  const t2 = fresh.report({ students: 0, works: 0, settings: { anonymous: false, mode: 'teacher', voteSeconds: 20 } });
  assert.match(t2, /- 시각: 방 열기 09:05\n/);
  assert.match(t2, /- 걸린 시간: 전체 3분\n/);
  assert.match(t2, /- 방식: 선생님이 클릭 · 이름 보이기/);
});

// ───────────── 선생님 화면과 함께 ─────────────

let net, fclock;
beforeEach(() => { net = new FakeNetwork(); fclock = new FakeClock(); });
const memStorage = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
};
async function settle(promise, ms = 0) {
  let result, error, done = false;
  promise.then(r => { result = r; done = true; }, e => { error = e; done = true; });
  await fclock.advance(ms);
  assert.ok(done, '아직 끝나지 않음');
  if (error) throw error;
  return result;
}
const rng = (seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; })(7);
const newTeacher = (code = '1234') => new TeacherSession({ host: new Host({ PeerClass: net.PeerClass, timers: fclock, codeFn: () => code }), now: fclock.now, rng, timers: fclock });
const newKid = () => new StudentSession({ client: new Client({ PeerClass: net.PeerClass, timers: fclock, storage: memStorage(), maxRetries: 60 }), timers: fclock, now: fclock.now });

function finish(t) {
  for (let i = 0; i < 50 && t.stage === STAGES.PLAYING; i++) {
    if (t.view.kind === 'bye') t.ackBye(); else t.pick('a');
  }
  assert.equal(t.stage, STAGES.FINISHED);
}

test('선생님 화면: 방 열기·접속·끊김·진행·우승이 기록되고, 되돌렸다 다시 골라도 우승은 한 번', async () => {
  const t = newTeacher();
  const code = await settle(t.start());
  assert.ok(t.log.openedAt !== null);
  const kids = [];
  for (let i = 0; i < 5; i++) {
    const k = newKid();
    assert.equal((await settle(k.join(code, `학생${i}`))).ok, true);
    k.sendPhoto({ mime: 'image/webp', data: new ArrayBuffer(10 + i) });
    kids.push(k);
  }
  await fclock.advance(20);
  assert.equal(t.log.peakOnline, 5);

  // 한 명이 나갔다가 다시 들어옴
  kids[2].leave();
  await fclock.advance(20);
  assert.equal(t.log.disconnects, 1);
  assert.equal((await settle(kids[2].join(code, '학생2'))).ok, true);
  await fclock.advance(20);
  assert.equal(t.log.reconnects, 1);
  assert.equal(t.log.droppedDevices, 1);

  await fclock.advance(5 * 60000);
  t.createTournament();
  t.startPlay();
  assert.equal(t.log.playStartedAt, fclock.now());
  finish(t);
  assert.equal(t.log.finishes, 1);
  t.undo();
  finish(t);
  assert.equal(t.log.finishes, 1, '되돌렸다가 다시 골라도 한 번');
  t.playAgain();
  t.startPlay();
  finish(t);
  assert.equal(t.log.finishes, 2, '다시 하기로 한 번 더 우승');

  const text = t.lessonReport();
  assert.match(text, /- 참여: 학생 5명\(최대 동시 접속 5명\) · 작품 5개/);
  assert.match(text, /끊김 1번\(기기 1대\) · 다시 연결 1번/);
  assert.match(text, /작품 모으기 5분/);
  assert.match(text, /우승까지 2번 진행/);
  for (let i = 0; i < 5; i++) assert.ok(!text.includes(`학생${i}`), '학생 이름은 들어가지 않음');
});

test('선생님 새로고침 뒤에도 기록이 이어지고, 새로고침 횟수·학생 재연결이 더해짐', async () => {
  const t = newTeacher();
  const code = await settle(t.start());
  const opened = t.log.openedAt;
  const kids = [];
  for (let i = 0; i < 3; i++) {
    const k = newKid();
    await settle(k.join(code, `학생${i}`));
    k.sendPhoto({ mime: 'image/webp', data: new ArrayBuffer(10 + i) });
    kids.push(k);
  }
  await fclock.advance(20);
  t.createTournament();
  t.startPlay();

  const store = memoryStore();
  await new Recovery({ store, now: fclock.now, timers: fclock }).saveNow(t);
  net.peers.get(`class-wc-${code}`).destroy(); // 교사 창이 닫힘
  await fclock.advance(10);
  const loaded = await new Recovery({ store, now: fclock.now, timers: fclock }).load();
  const t2 = newTeacher('9999');
  t2.restore(loaded.state, loaded.photos);
  assert.equal(await settle(t2.start({ code: loaded.state.code, retryMs: 1000, retries: 3 })), code);
  await fclock.advance(20000); // 학생들이 저절로 다시 연결
  assert.equal(t2.log.openedAt, opened, '처음 방을 연 시각 그대로');
  assert.equal(t2.log.refreshes, 1);
  assert.equal(t2.log.disconnects, 0, '선생님 새로고침은 학생 끊김으로 세지 않음');
  assert.equal(t2.log.reconnects, 3);
  assert.equal(t2.log.peakOnline, 3);
  finish(t2);
  assert.equal(t2.log.finishes, 1);
});
