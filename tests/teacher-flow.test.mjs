// 교사: 설정·작품 삭제·대진표 미리보기 (가짜 네트워크)
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Host, Client } from '../src/net.mjs';
import { TeacherSession, cleanSettings, DEFAULT_SETTINGS, STAGES } from '../src/teacher-session.mjs';
import { StudentSession, UPLOAD_MESSAGES } from '../src/student-session.mjs';
import { currentMatch, recordResult } from '../src/tournament.mjs';
import { FakeNetwork, FakeClock } from './helpers/fake-peer.mjs';

const memStorage = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
};
const photo = n => ({ mime: 'image/webp', data: new ArrayBuffer(n) });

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

async function room(opts = {}) {
  const host = new Host({ PeerClass: net.PeerClass, timers: clock, codeFn: () => '1234' });
  const t = new TeacherSession({ host, now: clock.now, ...opts });
  const code = await settle(t.start());
  return { t, code };
}

async function kid(code, name) {
  const s = new StudentSession({ client: new Client({ PeerClass: net.PeerClass, timers: clock, storage: memStorage() }), timers: clock });
  assert.equal((await settle(s.join(code, name))).ok, true);
  await clock.advance(10);
  return s;
}

async function withWorks(n) {
  const r = await room();
  const kids = [];
  for (let i = 0; i < n; i++) {
    const k = await kid(r.code, `학생${i + 1}`);
    k.sendPhoto(photo(100 + i));
    kids.push(k);
  }
  await clock.advance(20);
  assert.equal(r.t.submissions.count, n);
  return { ...r, kids };
}

test('설정 정리: 모르는 값은 기본값', () => {
  assert.deepEqual(cleanSettings(), DEFAULT_SETTINGS);
  assert.deepEqual(cleanSettings({ anonymous: true, mode: 'vote', voteSeconds: 30 }), { anonymous: true, mode: 'vote', voteSeconds: 30 });
  assert.deepEqual(cleanSettings({ anonymous: 'yes', mode: 'robot', voteSeconds: 7 }), DEFAULT_SETTINGS);
  assert.deepEqual(cleanSettings(null), DEFAULT_SETTINGS);
});

test('저장해 둔 설정으로 시작, 설정 바꾸기', async () => {
  const { t } = await room({ settings: { anonymous: true, mode: 'vote', voteSeconds: 10 } });
  assert.deepEqual(t.settings, { anonymous: true, mode: 'vote', voteSeconds: 10 });
  t.updateSettings({ voteSeconds: 60 });
  assert.equal(t.settings.voteSeconds, 60);
  t.updateSettings({ voteSeconds: 999, mode: 'nope' });   // 잘못된 값은 무시
  assert.equal(t.settings.voteSeconds, DEFAULT_SETTINGS.voteSeconds);
  assert.equal(t.settings.mode, DEFAULT_SETTINGS.mode);
});

test('작품이 2개 미만이면 토너먼트를 만들 수 없음', async () => {
  const { t } = await withWorks(1);
  assert.equal(t.canCreateTournament, false);
  assert.deepEqual(t.createTournament(), { ok: false, reason: 'too-few' });
  assert.equal(t.stage, STAGES.COLLECT);
  assert.equal(t.phase, 'submit', '실패하면 제출도 그대로');
});

test('토너먼트 만들기 → 제출 자동 마감, 학생 화면도 마감, 대진표에 모든 작품', async () => {
  const { t, kids } = await withWorks(5);
  assert.deepEqual(t.createTournament(), { ok: true });
  await clock.advance(10);
  assert.equal(t.stage, STAGES.PREVIEW);
  assert.equal(t.phase, 'closed');
  assert.ok(kids.every(k => k.state.phase === 'closed'));
  const r1 = t.tournament.rounds[0];
  const ids = [...r1.matches.flatMap(m => [m.a, m.b]), r1.bye].filter(Boolean);
  assert.deepEqual(new Set(ids), new Set(t.submissions.list().map(i => i.clientId)));
  assert.equal(r1.matches.length, 2);
  assert.notEqual(r1.bye, null, '5개면 부전승 1개');
});

test('다시 섞기: 같은 작품으로 새 대진', async () => {
  let seed = 1;
  const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const r = await room({ rng });
  for (let i = 0; i < 8; i++) { const k = await kid(r.code, `학생${i}`); k.sendPhoto(photo(10)); }
  await clock.advance(20);
  r.t.createTournament();
  const first = JSON.stringify(r.t.tournament.rounds[0].matches);
  let changed = false;
  for (let i = 0; i < 5 && !changed; i++) {
    assert.equal(r.t.reshuffle(), true);
    changed = JSON.stringify(r.t.tournament.rounds[0].matches) !== first;
  }
  assert.ok(changed, '섞으면 대진이 바뀜');
  assert.equal(r.t.tournament.entries.length, 8);
});

test('대진표 미리보기 중에는 작품 삭제 불가, 취소하면 삭제 가능', async () => {
  const { t } = await withWorks(3);
  t.createTournament();
  const id = t.submissions.list()[0].clientId;
  assert.equal(t.removeSubmission(id), false);
  assert.equal(t.submissions.count, 3);
  assert.equal(t.cancelTournament(), true);
  assert.equal(t.stage, STAGES.COLLECT);
  assert.equal(t.phase, 'closed', '취소해도 제출은 마감 상태');
  assert.equal(t.removeSubmission(id), true);
  assert.equal(t.cancelTournament(), false);
});

test('제출 다시 받기 → 대진표 없어지고 학생이 다시 낼 수 있음', async () => {
  const { t, code } = await withWorks(2);
  t.createTournament();
  t.reopenSubmissions();
  await clock.advance(10);
  assert.equal(t.stage, STAGES.COLLECT);
  const late = await kid(code, '늦은학생');
  late.sendPhoto(photo(5));
  await clock.advance(10);
  assert.equal(t.submissions.count, 3);
});

test('진행 방식을 바꾸면 대진표를 새 방식으로 다시 만듦', async () => {
  const { t } = await withWorks(3);
  t.createTournament();
  assert.equal(t.tournament.mode, 'teacher');
  t.updateSettings({ mode: 'vote' });
  assert.equal(t.tournament.mode, 'vote');
  t.updateSettings({ anonymous: true });                  // 익명은 표시만 바뀜 → 대진 유지
  assert.equal(t.tournament.mode, 'vote');
});

test('만든 대진표로 끝까지 진행 가능(다음 단계 연결 확인)', async () => {
  const { t } = await withWorks(7);
  t.createTournament();
  for (let cur = currentMatch(t.tournament); cur; cur = currentMatch(t.tournament)) recordResult(t.tournament, cur.match.a);
  assert.ok(t.submissions.has(t.tournament.champion));
});

test('선생님이 작품을 지우면 학생에게 안내, 다시 내면 안내 사라짐', async () => {
  const { t, kids } = await withWorks(2);
  const [k] = kids;
  const id = t.submissions.list().find(i => i.name === '학생1').clientId;
  t.removeSubmission(id);
  await clock.advance(10);
  assert.equal(k.state.submitted, false);
  assert.equal(k.state.notice, UPLOAD_MESSAGES.removed);
  assert.equal(k.state.upload, 'idle');
  k.sendPhoto(photo(50));
  assert.equal(k.state.notice, null);
  await clock.advance(10);
  assert.equal(k.state.submitted, true);
});

test('마감 후 지우면 "다시 올려 주세요" 없이 안내', async () => {
  const { t, kids } = await withWorks(2);
  t.closeSubmissions();
  const id = t.submissions.list().find(i => i.name === '학생2').clientId;
  t.removeSubmission(id);
  await clock.advance(10);
  assert.equal(kids[1].state.notice, UPLOAD_MESSAGES.removedClosed);
});
