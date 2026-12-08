// 선생님 클릭 진행: 경기·부전승 안내·되돌리기·우승·학생 화면 (가짜 네트워크)
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Host, Client } from '../src/net.mjs';
import { TeacherSession, STAGES } from '../src/teacher-session.mjs';
import { StudentSession } from '../src/student-session.mjs';
import { eliminatedIds, entryNumber, createTournament, recordResult, currentMatch } from '../src/tournament.mjs';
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

async function setup(n, settings) {
  let seed = 7;
  const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const host = new Host({ PeerClass: net.PeerClass, timers: clock, codeFn: () => '1234' });
  const t = new TeacherSession({ host, now: clock.now, rng, settings, timers: clock });
  const code = await settle(t.start());
  const kids = [];
  for (let i = 0; i < n; i++) {
    const s = new StudentSession({ client: new Client({ PeerClass: net.PeerClass, timers: clock, storage: memStorage() }), timers: clock });
    assert.equal((await settle(s.join(code, `학생${i + 1}`))).ok, true);
    s.sendPhoto(photo(10 + i));
    kids.push(s);
  }
  await clock.advance(20);
  assert.equal(t.createTournament().ok, true);
  return { t, kids, code };
}

/** 학생 세션 → 서버 clientId */
const idOf = (t, k) => t.students.find(s => s.name === k.state.name).clientId;

/** 부전승 안내는 넘기고, 경기는 늘 왼쪽을 골라 끝까지 */
function playToEnd(t) {
  for (let guard = 0; guard < 200 && t.stage === STAGES.PLAYING; guard++) {
    if (t.view.kind === 'bye') t.ackBye(); else t.pick('a');
  }
}

test('탈락 목록·첫 대진 번호', () => {
  const s = createTournament(['a', 'b', 'c', 'd'], { rng: () => 0 });
  assert.deepEqual([...eliminatedIds(s)], []);
  const { match } = currentMatch(s);
  recordResult(s, match.a);
  assert.deepEqual([...eliminatedIds(s)], [match.b]);
  const nums = ['a', 'b', 'c', 'd'].map(id => entryNumber(s, id)).sort();
  assert.deepEqual(nums, [1, 2, 3, 4]);
});

test('진행 시작은 대진표 미리보기에서만, 학생 투표 방식이면 선생님 클릭(pick)은 안 됨', async () => {
  const { t } = await setup(2, { mode: 'vote' });
  assert.deepEqual(t.startPlay(), { ok: true });
  assert.equal(t.pick('a'), false, '투표 방식에서는 선생님이 바로 고를 수 없음');
  t.cancelTournament();
  t.updateSettings({ mode: 'teacher' });
  t.createTournament();
  assert.deepEqual(t.startPlay(), { ok: true });
  assert.equal(t.stage, STAGES.PLAYING);
  assert.deepEqual(t.startPlay(), { ok: false, reason: 'no-tournament' });
});

test('작품 4개: 4강 2경기 → 결승 → 우승, 경기 번호·진행 수', async () => {
  const { t } = await setup(4);
  t.startPlay();
  let v = t.view;
  assert.equal(v.kind, 'match');
  assert.equal(v.roundName, '4강');
  assert.deepEqual([v.matchIndex, v.matchCount, v.played, v.total], [1, 2, 0, 3]);
  t.pick('b');
  v = t.view;
  assert.deepEqual([v.roundName, v.matchIndex, v.played], ['4강', 2, 1]);
  t.pick('a');
  v = t.view;
  assert.deepEqual([v.roundName, v.matchIndex, v.matchCount, v.played], ['결승', 1, 1, 2]);
  t.pick('a');
  assert.equal(t.stage, STAGES.FINISHED);
  assert.equal(t.view.kind, 'champion');
  assert.equal(t.pick('a'), false, '끝난 뒤에는 고를 수 없음');
});

test('부전승이 있으면 그 라운드 첫 경기 전에 안내, 넘겨야 경기 시작', async () => {
  const { t } = await setup(3);
  t.startPlay();
  assert.equal(t.view.kind, 'bye');
  assert.equal(t.pick('a'), false, '안내 화면에서는 고를 수 없음');
  assert.equal(t.ackBye(), true);
  assert.equal(t.view.kind, 'match');
  assert.equal(t.ackBye(), false);
  t.pick('a');
  assert.equal(t.view.kind, 'match');               // 결승(부전승 없음)
  assert.equal(t.view.roundName, '결승');
  t.pick('a');
  assert.equal(t.view.kind, 'champion');
});

test('되돌리기: 직전 경기만 한 번, 다시 고르면 또 가능', async () => {
  const { t } = await setup(4);
  t.startPlay();
  assert.equal(t.canUndo, false);
  const first = t.view;
  t.pick('a');
  assert.equal(t.canUndo, true);
  assert.equal(t.undo(), true);
  assert.equal(t.canUndo, false);
  assert.equal(t.undo(), false, '두 번 연속 되돌리기 불가');
  assert.deepEqual([t.view.a, t.view.b, t.view.played], [first.a, first.b, 0]);
  t.pick('b');
  assert.equal(t.tournament.rounds[0].matches[0].winner, first.b, '되돌린 뒤 다른 쪽을 고름');
  assert.equal(t.canUndo, true);
});

test('되돌리기는 라운드가 넘어간 경우와 우승 결정도 되돌림', async () => {
  const { t } = await setup(2);
  t.startPlay();
  t.pick('a');
  assert.equal(t.stage, STAGES.FINISHED);
  t.undo();
  assert.equal(t.stage, STAGES.PLAYING);
  assert.equal(t.tournament.champion, null);
  t.pick('b');
  assert.equal(t.tournament.champion, t.view.champion);
});

test('되돌리기로 부전승 안내 직후 상태도 정확히 복원', async () => {
  const { t } = await setup(5);       // 1라운드 2경기 + 부전승 → 2라운드 3개(홀수) → 다시 부전승
  t.startPlay();
  t.ackBye();
  t.pick('a');
  t.pick('a');                         // 1라운드 끝 → 2라운드 부전승 안내
  assert.equal(t.view.kind, 'bye');
  assert.equal(t.view.roundNumber, 2);
  t.undo();
  assert.equal(t.view.kind, 'match');
  assert.equal(t.view.roundNumber, 1);
  assert.equal(t.view.matchIndex, 2);
});

test('여러 크기(2~17개)에서 끝까지 진행하면 우승 1개', async () => {
  for (const n of [2, 3, 5, 8, 11, 17]) {
    net = new FakeNetwork(); clock = new FakeClock();
    const { t } = await setup(n);
    t.startPlay();
    playToEnd(t);
    assert.equal(t.stage, STAGES.FINISHED, `n=${n}`);
    assert.ok(t.submissions.has(t.tournament.champion), `n=${n}`);
  }
});

test('진행 중에는 설정·작품 삭제·제출 다시 받기·다시 섞기 잠금', async () => {
  const { t } = await setup(3);
  t.startPlay();
  t.updateSettings({ anonymous: true, mode: 'vote' });
  assert.equal(t.settings.anonymous, false);
  assert.equal(t.settings.mode, 'teacher');
  assert.equal(t.removeSubmission(t.submissions.list()[0].clientId), false);
  assert.equal(t.reopenSubmissions(), false);
  assert.equal(t.reshuffle(), false);
  assert.equal(t.createTournament().ok, false);
  assert.equal(t.stage, STAGES.PLAYING);
});

test('학생 화면: 진행 단계·경기 정보·내 작품 표시·탈락·우승', async () => {
  const { t, kids } = await setup(4);
  t.startPlay();
  await clock.advance(10);
  for (const k of kids) {
    assert.equal(k.state.phase, 'play');
    assert.equal(k.state.play.kind, 'match');
    assert.equal(k.state.play.roundName, '4강');
    assert.equal(k.state.play.myStatus, 'alive');
  }
  const v = t.view;
  const inMatch = kids.filter(k => [v.a, v.b].includes(idOf(t, k)));
  assert.equal(inMatch.length, 2);
  assert.ok(inMatch.every(k => k.state.play.a.mine || k.state.play.b.mine), '경기에 나온 학생은 "내 작품" 표시');
  assert.ok(kids.filter(k => !inMatch.includes(k)).every(k => !k.state.play.a.mine && !k.state.play.b.mine));

  t.pick('a');
  await clock.advance(10);
  const loser = kids.find(k => idOf(t, k) === v.b);
  assert.equal(loser.state.play.myStatus, 'out');

  playToEnd(t);
  await clock.advance(10);
  const champ = kids.find(k => idOf(t, k) === t.tournament.champion);
  assert.equal(champ.state.phase, 'done');
  assert.equal(champ.state.play.kind, 'champion');
  assert.equal(champ.state.play.myStatus, 'champion');
  assert.equal(champ.state.play.champion.mine, true);
  assert.equal(champ.state.play.champion.label, champ.state.name);
});

test('익명: 학생 화면도 "작품 n", 우승 공개 후 이름', async () => {
  const { t, kids } = await setup(2, { anonymous: true });
  t.startPlay();
  await clock.advance(10);
  assert.match(kids[0].state.play.a.label, /^작품 [12]$/);
  t.pick('a');
  await clock.advance(10);
  const champ = kids.find(k => idOf(t, k) === t.tournament.champion);
  assert.match(champ.state.play.champion.label, /^작품 [12]$/);
  assert.equal(champ.state.play.revealed, false);
  assert.equal(t.revealChampion(), true);
  await clock.advance(10);
  assert.equal(champ.state.play.champion.label, champ.state.name);
  assert.equal(champ.state.play.revealed, true);
  assert.equal(t.revealChampion(), false);
});

test('진행 중에 들어온(새로고침한) 학생도 현재 화면을 받음', async () => {
  const { t, code } = await setup(3);
  t.startPlay();
  t.ackBye();
  const late = new StudentSession({ client: new Client({ PeerClass: net.PeerClass, timers: clock, storage: memStorage() }), timers: clock });
  await settle(late.join(code, '구경꾼'));
  await clock.advance(10);
  assert.equal(late.state.phase, 'play');
  assert.equal(late.state.play.kind, 'match');
  assert.equal(late.state.play.myStatus, 'none');
});

test('다시 하기: 같은 작품으로 새 대진표(미리보기), 학생 화면은 마감 상태로', async () => {
  const { t, kids } = await setup(3);
  t.startPlay();
  playToEnd(t);
  assert.equal(t.playAgain(), true);
  await clock.advance(10);
  assert.equal(t.stage, STAGES.PREVIEW);
  assert.equal(t.tournament.entries.length, 3);
  assert.equal(t.tournament.champion, null);
  assert.ok(kids.every(k => k.state.phase === 'closed' && k.state.play === null));
  assert.equal(t.canUndo, false);
});

test('그만하기(대진표 취소) → 작품 목록, 학생 화면도 진행 끝', async () => {
  const { t, kids } = await setup(4);
  t.startPlay();
  t.pick('a');
  assert.equal(t.cancelTournament(), true);
  await clock.advance(10);
  assert.equal(t.stage, STAGES.COLLECT);
  assert.ok(kids.every(k => k.state.phase === 'closed' && k.state.play === null));
});
