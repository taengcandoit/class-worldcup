// 교사 새로고침 복구(#9): 저장·불러오기·같은 코드로 다시 열기·학생 자동 재연결 (가짜 네트워크)
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Host, Client } from '../src/net.mjs';
import { TeacherSession, STAGES, SAVE_VERSION } from '../src/teacher-session.mjs';
import { StudentSession } from '../src/student-session.mjs';
import { Recovery, RECOVERY_MAX_AGE_MS } from '../src/recovery.mjs';
import { memoryStore } from '../src/store.mjs';
import { FakeNetwork, FakeClock } from './helpers/fake-peer.mjs';

const memStorage = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
};
const photo = n => ({ mime: 'image/webp', data: new Uint8Array(n).fill(n % 250).buffer });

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

function makeRng(seed) {
  return () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
}

function newTeacher(code = '1234', settings) {
  const host = new Host({ PeerClass: net.PeerClass, timers: clock, codeFn: () => code });
  return new TeacherSession({ host, now: clock.now, rng: makeRng(5), settings, timers: clock });
}

async function setup(names, settings) {
  const t = newTeacher('1234', settings);
  const code = await settle(t.start());
  const kids = [];
  for (const [i, name] of names.entries()) {
    const s = new StudentSession({
      client: new Client({ PeerClass: net.PeerClass, timers: clock, storage: memStorage(), maxRetries: 60 }),
      timers: clock, now: clock.now,
    });
    assert.equal((await settle(s.join(code, name))).ok, true);
    s.sendPhoto(photo(20 + i));
    kids.push(s);
  }
  await clock.advance(20);
  return { t, kids, code };
}

/** 교사 창이 갑자기 닫힘(새로고침): 방 연결만 사라지고 학생들에게 '방 종료'는 가지 않음 */
async function crash(code = '1234') {
  net.peers.get(`class-wc-${code}`).destroy();
  await clock.advance(10);
}

/** 저장 → (교사 창 닫힘) → 새 교사 화면에서 불러와 같은 코드로 다시 열기 */
async function reload(t, store, { code = '1234', fallback = '9999' } = {}) {
  const rec = new Recovery({ store, now: clock.now, timers: clock });
  await rec.saveNow(t);
  await crash(code);
  const loaded = await new Recovery({ store, now: clock.now, timers: clock }).load();
  assert.ok(loaded, '저장된 기록을 불러옴');
  const t2 = newTeacher(fallback, loaded.state.settings);
  const info = t2.restore(loaded.state, loaded.photos);
  const opened = await settle(t2.start({ code: loaded.state.code, retryMs: 1000, retries: 3 }));
  await clock.advance(8000); // 학생들은 3초마다 다시 연결을 시도함
  return { t2, info, opened, loaded };
}

test('선생님 클릭 진행 중 새로고침 → 같은 코드로 다시 열리고, 학생은 같은 이름으로 자동 재연결, 진행 그대로', async () => {
  const { t, kids } = await setup(['김민수', '김민수', '이서준', '박지우']);
  t.createTournament();
  t.startPlay();
  if (t.view.kind === 'bye') t.ackBye();
  t.pick('a');
  const before = t.view;
  const names = kids.map(k => k.state.name);
  assert.deepEqual(names, ['김민수', '김민수(2)', '이서준', '박지우']);

  const store = memoryStore();
  const { t2, info, opened } = await reload(t, store);
  assert.equal(opened, '1234', '같은 코드로 다시 열림');
  assert.deepEqual(info, { works: 4, tournament: true });
  assert.equal(t2.stage, STAGES.PLAYING);
  assert.deepEqual([t2.view.a, t2.view.b, t2.view.played], [before.a, before.b, before.played]);
  assert.equal(t2.canUndo, true, '되돌리기도 그대로');
  assert.equal(t2.students.filter(s => s.online).length, 4, '학생 4명 모두 자동으로 다시 연결');
  assert.deepEqual(kids.map(k => k.state.name), names, '이름이 뒤바뀌지 않음');
  for (const k of kids) {
    assert.equal(k.state.connection, 'online');
    assert.equal(k.state.phase, 'play');
    assert.equal(k.state.submitted, true);
    assert.equal(k.state.play.kind, 'match');
  }
  // 이어서 진행
  t2.pick('b');
  assert.equal(t2.view.played ?? 99, before.played + 1);
});

test('제출 받는 중 새로고침 → 작품·사진·제출 순서 그대로, 계속 제출 받음', async () => {
  const { t, kids } = await setup(['가', '나', '다']);
  const order = t.submissions.list().map(i => [i.name, i.data.byteLength]);
  const { t2 } = await reload(t, memoryStore());
  assert.equal(t2.stage, STAGES.COLLECT);
  assert.equal(t2.phase, 'submit');
  assert.deepEqual(t2.submissions.list().map(i => [i.name, i.data.byteLength]), order);
  assert.deepEqual(new Uint8Array(t2.submissions.list()[0].data).slice(0, 3), new Uint8Array([20, 20, 20]));
  // 다시 내면 교체(버전이 이어져서 새 사진이 됨)
  kids[1].sendPhoto(photo(99));
  await clock.advance(20);
  assert.equal(t2.submissions.count, 3);
  assert.equal(t2.submissions.get(t2.students.find(s => s.name === '나').clientId).data.byteLength, 99);
});

test('대진표 미리보기에서 새로고침 → 같은 대진표(미리보기)', async () => {
  const { t } = await setup(['가', '나', '다', '라', '마']);
  t.createTournament();
  const r1 = JSON.stringify(t.tournament.rounds[0]);
  const { t2 } = await reload(t, memoryStore());
  assert.equal(t2.stage, STAGES.PREVIEW);
  assert.equal(JSON.stringify(t2.tournament.rounds[0]), r1);
  assert.equal(t2.phase, 'closed');
});

test('학생 투표 중 새로고침 → 투표는 그때까지의 표로 멈춤, 학생들이 돌아오면 다시 투표', async () => {
  const { t, kids } = await setup(['가', '나', '다'], { mode: 'vote', voteSeconds: 30 });
  t.createTournament();
  t.startPlay();
  if (t.view.kind === 'bye') t.ackBye();
  await clock.advance(10);
  assert.equal(kids[0].vote('a'), true);
  assert.equal(kids[1].vote('b'), true);
  await clock.advance(10);
  assert.equal(t.view.vote.state, 'open');
  assert.equal(t.view.vote.voted, 2);
  const { t2 } = await reload(t, memoryStore());
  const v = t2.view.vote;
  assert.equal(v.state, 'closed');
  assert.equal(v.interrupted, true);
  assert.deepEqual(v.result, { a: 1, b: 1, eligible: 3, winner: null });
  for (const k of kids) assert.equal(k.state.play.vote.interrupted, true);
  assert.equal(t2.revote(), true);
  await clock.advance(10);
  assert.equal(t2.view.vote.state, 'open');
  assert.equal(t2.view.vote.total, 3, '다시 연결된 학생 3명이 투표자');
  assert.equal(t2.view.vote.interrupted, false);
  for (const k of kids) k.vote('b');
  await clock.advance(10);
  assert.deepEqual(t2.view.vote.result, { a: 0, b: 3, eligible: 3, winner: 'b' });
  assert.equal(t2.next(), true);
});

test('우승 화면에서 새로고침 → 우승 화면, 익명 공개 여부 그대로', async () => {
  const { t } = await setup(['가', '나'], { anonymous: true });
  t.createTournament();
  t.startPlay();
  t.pick('a');
  t.revealChampion();
  const { t2 } = await reload(t, memoryStore());
  assert.equal(t2.stage, STAGES.FINISHED);
  assert.equal(t2.revealed, true);
  assert.equal(t2.settings.anonymous, true);
  assert.equal(t2.labelOf(t2.tournament.champion), t2.nameOf(t2.tournament.champion));
});

test('같은 코드를 연결 서버가 아직 붙잡고 있으면 잠시 기다렸다 다시 시도', async () => {
  const { t } = await setup(['가', '나']);
  const store = memoryStore();
  await new Recovery({ store, now: clock.now, timers: clock }).saveNow(t);
  const old = net.peers.get('class-wc-1234');
  clock.setTimeout(() => old.destroy(), 2500); // 2.5초 뒤에 옛 연결이 풀림
  const loaded = await new Recovery({ store, now: clock.now, timers: clock }).load();
  const t2 = newTeacher('9999');
  t2.restore(loaded.state, loaded.photos);
  const opened = await settle(t2.start({ code: '1234', retries: 5, retryMs: 1000 }), 6000);
  assert.equal(opened, '1234');
});

test('끝까지 풀리지 않으면 새 코드로 열림(학생에게 새 코드를 알려야 함)', async () => {
  const { t } = await setup(['가', '나']);
  const store = memoryStore();
  await new Recovery({ store, now: clock.now, timers: clock }).saveNow(t);
  const loaded = await new Recovery({ store, now: clock.now, timers: clock }).load();
  const t2 = newTeacher('5678');
  t2.restore(loaded.state, loaded.photos);
  const opened = await settle(t2.start({ code: '1234', retries: 2, retryMs: 1000 }), 5000);
  assert.equal(opened, '5678');
  assert.equal(t2.submissions.count, 2, '작품은 그대로');
});

test('사진은 새로 들어오거나 바뀐 것만 쓰고, 지운 작품의 사진은 지움, 여러 번 바뀌어도 한 번에 저장', async () => {
  const { t, kids } = await setup(['가', '나', '다']);
  const store = memoryStore();
  const rec = new Recovery({ store, now: clock.now, timers: clock, debounceMs: 400 });
  await rec.saveNow(t);
  assert.equal(store.stats.sets, 4, '사진 3장 + 기록 1');
  await rec.saveNow(t);
  assert.equal(store.stats.sets, 5, '바뀐 사진이 없으면 기록만');
  kids[0].sendPhoto(photo(77));
  await clock.advance(20);
  await rec.saveNow(t);
  assert.equal(store.stats.sets, 7, '바뀐 사진 1장 + 기록');
  t.removeSubmission(t.submissions.list()[1].clientId);
  await rec.saveNow(t);
  assert.equal(store.stats.dels, 1);
  assert.equal((await store.keys()).filter(k => k.startsWith('photo:')).length, 2);
  const sets = store.stats.sets;
  for (let i = 0; i < 5; i++) rec.scheduleSave(t);
  await clock.advance(500);
  await rec.saveNow(t);
  assert.equal(store.stats.sets, sets + 2, '모아서 한 번 + 직접 한 번');
});

test('오래된 기록·형식이 다른 기록·잘못된 코드는 불러오지 않음', async () => {
  const { t } = await setup(['가', '나']);
  const store = memoryStore();
  const rec = new Recovery({ store, now: clock.now, timers: clock });
  await rec.saveNow(t);
  assert.ok(await rec.load());
  await clock.advance(RECOVERY_MAX_AGE_MS + 1000);
  assert.equal(await new Recovery({ store, now: clock.now, timers: clock }).load(), null, '12시간 지난 기록');
  const meta = await store.get('meta');
  for (const bad of [
    { ...meta, savedAt: clock.now() },
    { savedAt: clock.now(), state: { ...meta.state, v: SAVE_VERSION + 1 } },
    { savedAt: clock.now(), state: { ...meta.state, code: '12a4' } },
    null, 'x',
  ]) {
    await store.set('meta', bad);
    const r = await new Recovery({ store, now: clock.now, timers: clock }).load();
    if (bad?.state?.v === SAVE_VERSION && bad.state.code === '1234') assert.ok(r, '정상 기록');
    else assert.equal(r, null);
  }
});

test('사진이 빠진 작품은 버리고, 그 작품이 든 대진표도 버림(나머지 작품은 되살림)', async () => {
  const { t } = await setup(['가', '나', '다']);
  t.createTournament();
  const store = memoryStore();
  await new Recovery({ store, now: clock.now, timers: clock }).saveNow(t);
  const lost = t.submissions.list()[0].clientId;
  await store.del(`photo:${lost}`);
  await crash();
  const loaded = await new Recovery({ store, now: clock.now, timers: clock }).load();
  const t2 = newTeacher();
  assert.deepEqual(t2.restore(loaded.state, loaded.photos), { works: 2, tournament: false });
  assert.equal(t2.stage, STAGES.COLLECT);
  assert.equal(t2.submissions.has(lost), false);
});

test('지우기: 기록이 모두 사라지고 이후 저장도 멈춤, resume으로 다시 켬', async () => {
  const { t } = await setup(['가', '나']);
  const store = memoryStore();
  const rec = new Recovery({ store, now: clock.now, timers: clock });
  await rec.saveNow(t);
  rec.scheduleSave(t);
  await rec.clear();
  await clock.advance(1000);
  assert.deepEqual(await store.keys(), []);
  await rec.saveNow(t);
  assert.deepEqual(await store.keys(), [], '지운 뒤에는 저장 안 함');
  rec.resume();
  await rec.saveNow(t);
  assert.equal((await store.keys()).length, 3, '다시 저장(사진도 처음부터)');
});

test('방을 열기 전에는 저장하지 않음', async () => {
  const t = newTeacher();
  const store = memoryStore();
  await new Recovery({ store, now: clock.now, timers: clock }).saveNow(t);
  assert.deepEqual(await store.keys(), []);
});

test('학생 명단 되살리기: 잘못된 항목은 버리고, 돌아온 학생은 같은 이름(새 학생이 먼저 와도)', async () => {
  const host = new Host({ PeerClass: net.PeerClass, timers: clock, codeFn: () => '2222' });
  host.restoreStudents([
    { clientId: 'aaaaaaaaaaaa', name: '김민수(2)' },
    { clientId: 'bad id!', name: '나쁜' },
    { clientId: 'cccccccccccc', name: '' },
    null,
  ]);
  assert.deepEqual(host.students.map(s => [s.clientId, s.name, s.online]), [['aaaaaaaaaaaa', '김민수(2)', false]]);
  await settle(host.start());
  const mk = id => {
    const st = memStorage();
    st.setItem('class-wc-client-id', id);
    return new Client({ PeerClass: net.PeerClass, timers: clock, storage: st });
  };
  const newcomer = mk('dddddddddddd');
  await settle(newcomer.join('2222', '김민수(2)'));
  const back = mk('aaaaaaaaaaaa');
  const info = await settle(back.join('2222', '김민수'));
  assert.equal(info.name, '김민수(2)', '돌아온 학생은 원래 이름');
  assert.equal(newcomer.name, '김민수(2)(2)', '새 학생은 겹치지 않는 이름');
});

test('작품 되살리기: 사진 버전·형식이 맞지 않거나 비어 있으면 버림, 번호는 이어서', async () => {
  const { Submissions } = await import('../src/submissions.mjs');
  const s = new Submissions();
  const ok = { version: 3, mime: 'image/webp', data: new ArrayBuffer(4) };
  const n = s.restore({
    phase: 'closed', seq: 5,
    items: [
      { clientId: 'a', name: '가', version: 3, submittedAt: 1 },
      { clientId: 'b', name: '나', version: 4, submittedAt: 2 },
      { clientId: 'c', name: '다', version: 2, submittedAt: 3 },
      { clientId: 'd', name: '라', version: 1, submittedAt: 4 },
      { clientId: 'e', name: '마', version: 6, submittedAt: 5 },
    ],
  }, new Map([
    ['a', ok],
    ['b', { ...ok, version: 3 }],                 // 버전이 다름
    ['c', { ...ok, version: 2, mime: 'text/html' }], // 형식이 이상함
    ['d', { ...ok, version: 1, data: new ArrayBuffer(0) }], // 비어 있음
    ['e', { ...ok, version: 6 }],
  ]));
  assert.equal(n, 2);
  assert.deepEqual(s.list().map(i => i.clientId), ['a', 'e']);
  assert.equal(s.phase, 'closed');
  const r = s.submit({ clientId: 'a', name: '가' }, { mime: 'image/webp', data: new ArrayBuffer(8) });
  assert.equal(r.ok, false, '마감 상태 그대로');
  s.reopen();
  assert.equal(s.submit({ clientId: 'a', name: '가' }, { mime: 'image/webp', data: new ArrayBuffer(8) }).item.version, 7, '번호는 저장된 것 다음부터');
});
