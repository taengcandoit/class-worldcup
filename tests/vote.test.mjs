// 학생 투표 진행(#8): 투표 열기·마감·결과 비공개·동점·선생님 투표·되돌리기·작은 사진 (가짜 네트워크)
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Host, Client } from '../src/net.mjs';
import { TeacherSession, STAGES } from '../src/teacher-session.mjs';
import { StudentSession } from '../src/student-session.mjs';
import { H2C } from '../src/protocol.mjs';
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

/** 작은 사진 만들기 흉내: 작품마다 길이가 다른 가짜 데이터 */
const fakeThumb = async item => ({ mime: 'image/webp', data: new Uint8Array(item.data.byteLength % 200 + 5).fill(7).buffer });

function newKid(storage = memStorage()) {
  const client = new Client({ PeerClass: net.PeerClass, timers: clock, storage });
  const s = new StudentSession({ client, timers: clock, now: clock.now });
  s.received = [];
  client.on('message', m => s.received.push(m));
  return s;
}

/**
 * 작품 n개(학생 n명) + 구경만 하는 학생 extra명, 학생 투표 방식으로 시작
 * 대진은 rng로 정해지므로, 부전승 안내가 먼저 나오면 넘김
 */
async function setup(n, { extra = 0, voteSeconds = 10, thumbs = true, anonymous = false } = {}) {
  let seed = 11;
  const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const host = new Host({ PeerClass: net.PeerClass, timers: clock, codeFn: () => '4321' });
  const t = new TeacherSession({
    host, now: clock.now, rng, timers: clock,
    settings: { mode: 'vote', voteSeconds, anonymous },
    makeThumb: thumbs ? fakeThumb : null,
  });
  const code = await settle(t.start());
  const kids = [];
  for (let i = 0; i < n + extra; i++) {
    const storage = memStorage();
    const s = newKid(storage);
    s.storage = storage; // 같은 기기(같은 학생)로 다시 들어가기 테스트용
    assert.equal((await settle(s.join(code, `학생${i + 1}`))).ok, true);
    if (i < n) s.sendPhoto(photo(10 + i));
    kids.push(s);
  }
  await clock.advance(20);
  assert.equal(t.createTournament().ok, true);
  await clock.advance(1);
  return { t, kids, code };
}

async function begin(t) {
  assert.deepEqual(t.startPlay(), { ok: true });
  if (t.view.kind === 'bye') t.ackBye();
  await clock.advance(5);
  assert.equal(t.view.kind, 'match');
}

test('투표 열림: 접속한 학생 수가 홀수면 선생님은 투표하지 않음, 학생 화면에 투표 정보', async () => {
  const { t, kids } = await setup(4, { extra: 1 }); // 접속 5명(홀수)
  await begin(t);
  const v = t.view.vote;
  assert.equal(v.state, 'open');
  assert.equal(v.total, 5);
  assert.equal(v.teacherVotes, false);
  assert.equal(v.voted, 0);
  assert.equal(v.result, null);
  assert.ok(v.remainingMs > 9900 && v.remainingMs <= 10000);
  for (const k of kids) {
    const pv = k.state.play.vote;
    assert.equal(pv.state, 'open');
    assert.equal(pv.canVote, true);
    assert.equal(pv.result, null);
    assert.equal(pv.deadline, v.endsAt, '이 기기 시계로 바꾼 마감 시각(가짜 시계라 교사와 같음)');
    assert.ok(k.canVote);
  }
  assert.equal(t.teacherVote('a'), false, '홀수면 선생님 투표 없음');
});

test('투표 중에는 결과(어느 쪽이 몇 표)를 학생에게도 교사 화면 정보에도 내보내지 않음', async () => {
  const { t, kids } = await setup(4, { extra: 1 });
  await begin(t);
  kids[0].vote('a'); kids[1].vote('a'); kids[2].vote('b');
  await clock.advance(5);
  assert.equal(t.view.vote.voted, 3);
  assert.equal(t.view.vote.result, null);
  for (const k of kids) {
    assert.equal(k.state.play.vote.voted, 3);
    assert.equal(k.state.play.vote.result, null);
    const raw = JSON.stringify(k.received.filter(m => m.type === H2C.PLAY).at(-1));
    assert.ok(!/"a":\d|"b":\d/.test(raw), '득표 수가 메시지에 섞이지 않음');
  }
  assert.equal(kids[0].myChoice, 'a');
  assert.equal(kids[2].myChoice, 'b');
  assert.equal(kids[3].myChoice, null);
});

test('모두 투표하면 시간 전에 바로 마감 → 결과 공개 → 다음 경기로(득표 기록)', async () => {
  const { t, kids } = await setup(4, { extra: 1 });
  await begin(t);
  const first = t.view;
  for (const [i, k] of kids.entries()) k.vote(i < 3 ? 'b' : 'a');
  await clock.advance(5);
  const v = t.view.vote;
  assert.equal(v.state, 'closed');
  assert.deepEqual(v.result, { a: 2, b: 3, eligible: 5, winner: 'b' });
  for (const k of kids) assert.deepEqual(k.state.play.vote.result, v.result);
  assert.equal(kids[0].canVote, false, '마감 뒤에는 투표 못 함');
  assert.equal(t.decideTie('a'), false, '동점이 아니면 선생님이 고를 수 없음');
  assert.equal(t.next(), true);
  const m = t.tournament.rounds[0].matches[0];
  assert.equal(m.winner, first.b);
  assert.deepEqual(m.votes, { a: 2, b: 3, eligible: 5 });
  assert.notEqual(t.view.vote.key, v.key, '다음 경기는 새 투표');
  assert.equal(t.view.vote.state, 'open');
});

test('시간이 끝나면 다 투표하지 않아도 마감, 끝나기 전엔 열려 있음', async () => {
  const { t, kids } = await setup(4, { extra: 1, voteSeconds: 10 });
  await begin(t);
  kids[0].vote('a');
  await clock.advance(9000);
  assert.equal(t.view.vote.state, 'open');
  await clock.advance(1100);
  assert.equal(t.view.vote.state, 'closed');
  assert.deepEqual(t.view.vote.result, { a: 1, b: 0, eligible: 5, winner: 'a' });
});

test('마감 전에는 표를 바꿀 수 있고, 한 사람은 한 표', async () => {
  const { t, kids } = await setup(4, { extra: 1 });
  await begin(t);
  kids[0].vote('a'); await clock.advance(5);
  kids[0].vote('b'); await clock.advance(5);
  kids[0].vote('b'); await clock.advance(5);
  assert.equal(t.view.vote.voted, 1);
  t.closeVoteNow();
  assert.deepEqual(t.view.vote.result, { a: 0, b: 1, eligible: 5, winner: 'b' });
});

test('짝수면 선생님도 한 표: 선생님이 투표해야 마감, 선생님 선택은 학생에게 알리지 않음', async () => {
  const { t, kids } = await setup(4); // 접속 4명(짝수)
  await begin(t);
  assert.equal(t.view.vote.teacherVotes, true);
  assert.equal(t.view.vote.total, 5);
  for (const k of kids) k.vote('a');
  await clock.advance(5);
  assert.equal(t.view.vote.state, 'open', '선생님 표가 남음');
  assert.equal(t.view.vote.voted, 4);
  assert.equal(t.teacherVote('b'), true);
  await clock.advance(5);
  assert.equal(t.view.vote.state, 'closed');
  assert.deepEqual(t.view.vote.result, { a: 4, b: 1, eligible: 5, winner: 'a' });
  for (const k of kids) {
    for (const m of k.received) assert.ok(!JSON.stringify(m).includes('teacherChoice'), '선생님이 고른 쪽은 보내지 않음');
  }
});

test('동점이면 선생님이 고름(next는 안 됨), 득표도 기록', async () => {
  const { t, kids } = await setup(4, { extra: 1 });
  await begin(t);
  const first = t.view;
  kids[0].vote('a'); kids[1].vote('b');
  await clock.advance(5);
  t.closeVoteNow();
  assert.deepEqual(t.view.vote.result, { a: 1, b: 1, eligible: 5, winner: null });
  assert.equal(t.next(), false);
  assert.equal(t.decideTie('b'), true);
  const m = t.tournament.rounds[0].matches[0];
  assert.equal(m.winner, first.b);
  assert.deepEqual(m.votes, { a: 1, b: 1, eligible: 5 });
});

test('아무도 투표하지 않아도(0:0) 동점 → 선생님이 고름', async () => {
  const { t } = await setup(3);
  await begin(t);
  await clock.advance(10000);
  assert.deepEqual(t.view.vote.result, { a: 0, b: 0, eligible: 3, winner: null });
  assert.equal(t.decideTie('a'), true);
});

test('엉뚱한 표는 무시: 지난 투표 표식, 투표 시작 뒤 들어온 학생, 마감 뒤', async () => {
  const { t, kids, code } = await setup(4, { extra: 1 });
  await begin(t);
  const oldKey = t.view.vote.key;
  const late = newKid();
  await settle(late.join(code, '늦게옴'));
  await clock.advance(5);
  assert.equal(late.state.play.vote.canVote, false, '투표가 열린 뒤 들어오면 이번 경기는 구경');
  assert.equal(late.vote('a'), false);
  // 화면 검사를 건너뛰고 직접 보내도 교사가 무시
  late.state.play.vote.canVote = true;
  late.vote('a');
  await clock.advance(5);
  assert.equal(t.view.vote.voted, 0);

  t.closeVoteNow();
  kids[0].state.play.vote.state = 'open';
  kids[0].vote('a');
  await clock.advance(5);
  assert.deepEqual(t.view.vote.result, { a: 0, b: 0, eligible: 5, winner: null });

  t.revote();
  await clock.advance(5);
  assert.notEqual(t.view.vote.key, oldKey);
  // 옛 투표 표식으로 보낸 표는 무시
  kids[1].state.play.vote.key = oldKey;
  kids[1].state.play.vote.state = 'open';
  kids[1].vote('b');
  await clock.advance(5);
  assert.equal(t.view.vote.voted, 0);
});

test('투표 중 끊긴 학생은 기다리지 않음(나머지가 다 투표하면 마감)', async () => {
  const { t, kids } = await setup(4, { extra: 1 });
  await begin(t);
  kids[4].leave();
  await clock.advance(20);
  for (const k of kids.slice(0, 4)) k.vote('a');
  await clock.advance(5);
  assert.equal(t.view.vote.state, 'closed');
  assert.equal(t.view.vote.result.eligible, 5);
});

test('다시 투표: 같은 경기 새 투표(시간도 새로), 이전 표는 사라짐', async () => {
  const { t, kids } = await setup(4, { extra: 1 });
  await begin(t);
  const first = t.view;
  for (const k of kids) k.vote('a');
  await clock.advance(5);
  assert.equal(t.revote(), true);
  await clock.advance(5);
  const v = t.view;
  assert.deepEqual([v.a, v.b], [first.a, first.b]);
  assert.equal(v.vote.state, 'open');
  assert.equal(v.vote.voted, 0);
  assert.ok(v.vote.remainingMs > 9000);
  for (const k of kids) assert.equal(k.myChoice, null);
  assert.equal(t.revote(), false, '열려 있을 때는 다시 투표 안 됨');
});

test('되돌리기: 직전 경기의 투표 결과 화면으로(다시 다음/다시 투표 가능)', async () => {
  const { t, kids } = await setup(4, { extra: 1 });
  await begin(t);
  for (const k of kids) k.vote('b');
  await clock.advance(5);
  const closed = t.view.vote;
  t.next();
  assert.equal(t.view.vote.state, 'open');
  assert.equal(t.undo(), true);
  await clock.advance(5);
  assert.equal(t.view.vote.key, closed.key);
  assert.equal(t.view.vote.state, 'closed');
  assert.deepEqual(t.view.vote.result, closed.result);
  for (const k of kids) assert.equal(k.myChoice, 'b');
  await clock.advance(20000);
  assert.equal(t.view.vote.key, closed.key, '되돌린 뒤 옛 타이머가 엉뚱하게 마감하지 않음');
  assert.equal(t.next(), true);
});

test('부전승: 2라운드부터는 득표율이 가장 높은 승자', async () => {
  const { t, kids } = await setup(6, { extra: 1 }); // 작품 6개 → 1라운드 3경기 → 2라운드 3개(부전승 1)
  await begin(t);
  const rates = [[4, 3], [6, 1], [5, 2]]; // 승자 득표: 4/7, 6/7, 5/7
  const winners = [];
  for (const [w] of rates) {
    const v = t.view;
    kids.forEach((k, i) => k.vote(i < w ? 'a' : 'b'));
    await clock.advance(5);
    assert.equal(t.view.vote.state, 'closed');
    winners.push(v.a);
    t.next();
    await clock.advance(5);
  }
  assert.equal(t.view.kind, 'bye');
  assert.equal(t.view.bye, winners[1]);
});

test('작은 사진: 학생마다 작품당 한 번만, 다시 들어오면 다시 보냄, clientId는 보내지 않음', async () => {
  const { t, kids, code } = await setup(4, { extra: 1 });
  await begin(t);
  await clock.advance(5);
  const k = kids[4];
  const thumbsOf = s => s.received.filter(m => m.type === H2C.THUMB);
  assert.equal(thumbsOf(k).length, 2);
  const { a, b } = k.state.play;
  assert.ok(a.thumb && b.thumb && a.thumb !== b.thumb);
  assert.ok(k.getThumb(a.thumb).data.byteLength > 0);
  assert.ok(k.getThumb(b.thumb));
  const ids = t.students.map(s => s.clientId);
  for (const m of k.received) {
    const raw = JSON.stringify(m);
    for (const id of ids) assert.ok(!raw.includes(id), 'clientId가 학생에게 가지 않음');
  }
  // 투표가 오가며 화면이 여러 번 바뀌어도 같은 사진은 다시 안 보냄
  kids[0].vote('a'); kids[1].vote('a');
  await clock.advance(5);
  t.closeVoteNow();
  await clock.advance(5);
  assert.equal(thumbsOf(k).length, 2);
  // 같은 기기의 새 창(새로고침)으로 다시 들어오면 그 창에는 사진이 없으므로 다시 보냄
  const again = newKid(k.storage);
  await settle(again.join(code, k.state.name));
  await clock.advance(400);
  assert.equal(thumbsOf(again).length, 2);
  assert.ok(again.getThumb(again.state.play.a.thumb));
  // 다음 경기로 가면 새 작품 사진만 받음
  const before = thumbsOf(again).length;
  t.next() || t.decideTie('a');
  await clock.advance(5);
  const p = again.state.play;
  const need = [p.a?.thumb, p.b?.thumb, p.bye?.thumb].filter(Boolean);
  for (const key of need) assert.ok(again.getThumb(key), '지금 화면의 사진은 모두 있음');
  assert.ok(thumbsOf(again).length - before <= 2);
  assert.equal(new Set(thumbsOf(again).map(m => m.key)).size, thumbsOf(again).length, '같은 사진을 두 번 받지 않음');
});

test('작은 사진이 없으면(만들기 실패·없음) 글자만: thumb는 null', async () => {
  const { t, kids } = await setup(3, { thumbs: false });
  await begin(t);
  await clock.advance(5);
  assert.equal(kids[0].state.play.a.thumb, null);
  assert.equal(kids[0].received.filter(m => m.type === H2C.THUMB).length, 0);
});

test('잘못된 작은 사진 메시지는 버림(형식·크기·표식)', async () => {
  const handlers = {};
  const client = { on: (e, fn) => { handlers[e] = fn; }, send: () => true, join: async () => ({}), leave() {} };
  const ss = new StudentSession({ client, timers: clock, now: clock.now });
  handlers.message({ type: H2C.THUMB, key: 'ok.1', mime: 'image/webp', data: new ArrayBuffer(10) });
  handlers.message({ type: H2C.THUMB, key: 'large.1', mime: 'image/webp', data: new ArrayBuffer(500 * 1024) }); // 1080px 사진(#35)
  handlers.message({ type: H2C.THUMB, key: '../x', mime: 'image/webp', data: new ArrayBuffer(10) });
  handlers.message({ type: H2C.THUMB, key: 'gif.1', mime: 'image/gif', data: new ArrayBuffer(10) });
  handlers.message({ type: H2C.THUMB, key: 'big.1', mime: 'image/webp', data: new ArrayBuffer(700 * 1024) });
  handlers.message({ type: H2C.THUMB, key: 'empty.1', mime: 'image/webp', data: new ArrayBuffer(0) });
  handlers.message({ type: H2C.THUMB, key: 'view.1', mime: 'image/jpeg', data: new Uint8Array(4) });
  assert.ok(ss.getThumb('ok.1'));
  assert.ok(ss.getThumb('large.1'), '500KB 사진도 받음(#35)');
  assert.ok(ss.getThumb('view.1'), 'Uint8Array도 받음');
  for (const key of ['../x', 'gif.1', 'big.1', 'empty.1']) assert.equal(ss.getThumb(key), null, key);
  assert.equal(ss.state.thumbs, 3);
});

test('그만하기·다시 하기·방 닫기 뒤에는 투표 타이머가 남지 않음', async () => {
  const { t } = await setup(4, { extra: 1 });
  const base = clock.pending; // 연결 확인 등 원래 있는 타이머 수
  await begin(t);
  assert.equal(clock.pending, base + 1, '투표 타이머 1개');
  t.cancelTournament();
  assert.equal(clock.pending, base, '그만하면 투표 타이머 정리');
  await clock.advance(20000);
  assert.equal(t.stage, STAGES.COLLECT);
  t.createTournament();
  await begin(t);
  t.playAgain();
  assert.equal(clock.pending, base, '다시 하기도 정리');
  await clock.advance(20000);
  assert.equal(t.stage, STAGES.PREVIEW);
  assert.equal(t.view, null);
});

test('투표 방식 끝까지: 여러 크기에서 우승 1개(동점은 왼쪽)', async () => {
  for (const n of [2, 3, 5, 8]) {
    net = new FakeNetwork(); clock = new FakeClock();
    const { t, kids } = await setup(n);
    t.startPlay();
    for (let g = 0; g < 100 && t.stage === STAGES.PLAYING; g++) {
      const v = t.view;
      if (v.kind === 'bye') { t.ackBye(); continue; }
      if (v.vote.state === 'open') {
        kids.forEach((k, i) => k.vote(i % 3 === 0 ? 'b' : 'a'));
        await clock.advance(5);
        if (t.view.vote.state === 'open') { t.teacherVote('a'); await clock.advance(5); }
        continue;
      }
      if (!t.next()) t.decideTie('a');
      await clock.advance(5);
    }
    assert.equal(t.stage, STAGES.FINISHED, `n=${n}`);
    for (const r of t.tournament.rounds) for (const m of r.matches) assert.ok(m.votes, '모든 경기에 득표 기록');
  }
});

// ───────────── 투표 안 한 학생(#26) ─────────────
test('투표 안 한 학생(선생님 화면용): 투표하면 빠지고, 끊긴 학생은 표시, 마감 뒤엔 비어 있음', async () => {
  const { t, kids } = await setup(4, { extra: 1 }); // 학생1~5
  assert.deepEqual(t.pendingVoters, [], '투표 전(진행 시작 전)에는 없음');
  await begin(t);
  assert.deepEqual(t.pendingVoters.map(p => p.name), ['학생1', '학생2', '학생3', '학생4', '학생5']);
  assert.ok(t.pendingVoters.every(p => p.online === true));
  kids[1].vote('a');
  kids[3].vote('b');
  await clock.advance(5);
  assert.deepEqual(t.pendingVoters.map(p => p.name), ['학생1', '학생3', '학생5']);
  kids[4].leave();
  await clock.advance(20);
  assert.deepEqual(t.pendingVoters, [
    { name: '학생1', online: true }, { name: '학생3', online: true }, { name: '학생5', online: false },
  ], '끊긴 학생은 online: false');
  assert.ok(t.pendingVoters.every(p => !('clientId' in p)), '기기 ID는 담지 않음');
  kids[0].vote('a');
  kids[2].vote('b');
  await clock.advance(5);
  assert.equal(t.view.vote.state, 'closed', '끊긴 학생은 기다리지 않고 마감');
  assert.deepEqual(t.pendingVoters, [], '마감 뒤에는 비어 있음');
});

test('투표 안 한 학생 명단은 학생에게 보내지 않음(학생 화면 투표 정보는 정해진 항목만)', async () => {
  const { t, kids } = await setup(3);
  await begin(t);
  kids[0].vote('a');
  await clock.advance(5);
  assert.equal(t.pendingVoters.length, 2);
  for (const k of kids) {
    const plays = k.received.filter(m => m.type === H2C.PLAY && m.view?.vote);
    assert.ok(plays.length > 0);
    for (const m of plays) {
      assert.deepEqual(Object.keys(m.view.vote).sort(),
        ['canVote', 'endsIn', 'interrupted', 'key', 'myChoice', 'result', 'seconds', 'state', 'total', 'voted']);
    }
  }
});
