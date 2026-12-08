// #10 결과 이미지(위치 계산·파일 이름·이름 생략), 효과음 켜기/끄기, 방 닫기 정리
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { champCaption, resultFileName, dateText, champLayout, bracketLayout, fitText, FOOTER_TEXT } from '../src/result-image.mjs';
import { createSound, SOUNDS, SOUND_KEY } from '../src/sound.mjs';
import { createTournament, recordResult, currentMatch } from '../src/tournament.mjs';
import { Submissions } from '../src/submissions.mjs';
import { PHASES } from '../src/protocol.mjs';
import { Host, Client } from '../src/net.mjs';
import { TeacherSession, STAGES } from '../src/teacher-session.mjs';
import { StudentSession } from '../src/student-session.mjs';
import { FakeNetwork, FakeClock } from './helpers/fake-peer.mjs';

// ───────────── 이름·파일 이름 ─────────────

test('우승 이미지 이름: 익명이고 공개 전이면 생략, 공개했거나 이름 보이기면 넣음', () => {
  assert.equal(champCaption({ label: '작품 3', anonymous: true, revealed: false }), null);
  assert.equal(champCaption({ label: '김민수', anonymous: true, revealed: true }), '김민수');
  assert.equal(champCaption({ label: '김민수', anonymous: false, revealed: false }), '김민수');
  assert.equal(champCaption({ label: '   ', anonymous: false, revealed: false }), null);
  assert.equal(champCaption({ label: undefined, anonymous: false, revealed: false }), null);
});

test('파일 이름·날짜 글자', () => {
  const d = new Date(2026, 11, 8, 9, 5);
  assert.equal(resultFileName('champion', d), 'class-worldcup-champion-2026-12-08.png');
  assert.equal(resultFileName('bracket', d), 'class-worldcup-bracket-2026-12-08.png');
  assert.equal(resultFileName('bracket', new Date(2027, 0, 31)), 'class-worldcup-bracket-2027-01-31.png');
  assert.match(resultFileName('champion', d), /^[\x21-\x7e]+$/, '영문·숫자만(브라우저마다 이름이 바뀌지 않게)');
  assert.equal(dateText(d), '2026년 12월 8일');
  assert.equal(FOOTER_TEXT, 'by.아기강최');
});

test('우승 이미지 칸: 이름이 없으면 사진 칸이 더 크고, 모든 칸이 그림 안', () => {
  const withName = champLayout({ hasName: true });
  const noName = champLayout({ hasName: false });
  assert.equal(noName.name, null);
  assert.ok(noName.photo.h > withName.photo.h);
  for (const L of [withName, noName]) {
    assert.equal(L.width, 1080);
    assert.equal(L.height, 1350);
    assert.ok(L.photo.x >= 0 && L.photo.x + L.photo.w <= L.width);
    const bottom = L.name ? L.name.y + 40 : L.photo.y + L.photo.h;
    assert.ok(bottom < L.info.y - 20, '이름·사진이 아래 글자와 겹치지 않음');
    assert.ok(L.info.y < L.footer.y && L.footer.y < L.height);
  }
});

// ───────────── 대진표 위치 ─────────────

function played(n, mode = 'teacher', seed = 3) {
  const rng = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const ids = Array.from({ length: n }, (_, i) => `w${i + 1}`);
  const t = createTournament(ids, { mode, rng });
  for (let g = 0; g < 200 && t.champion === null; g++) {
    const { match } = currentMatch(t);
    recordResult(t, match.a, mode === 'vote' ? { a: 2, b: 1 } : null);
  }
  return t;
}

function overlaps(p, q) {
  return p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
}

test('대진표 위치: 라운드마다 한 열 + 우승 열, 모든 경기·부전승이 들어가고 겹치지 않음', () => {
  for (const n of [2, 3, 5, 7, 8, 13, 30]) {
    const t = played(n);
    const L = bracketLayout(t);
    assert.equal(L.columns.length, t.rounds.length + 1, `${n}개: 열 수`);
    assert.equal(L.columns.at(-1).title, '우승');
    assert.deepEqual(L.columns.at(-1).boxes.map(b => [b.kind, b.a]), [['champion', t.champion]]);
    assert.deepEqual(L.columns.slice(0, -1).map(c => c.title), t.rounds.map(r => r.name));

    const matchBoxes = L.columns.flatMap(c => c.boxes.filter(b => b.kind === 'match'));
    assert.equal(matchBoxes.length, n - 1, `${n}개: 경기 수 = 작품 수 − 1`);
    const byes = L.columns.flatMap(c => c.boxes.filter(b => b.kind === 'bye'));
    assert.equal(byes.length, t.rounds.filter(r => r.bye !== null).length);
    // 1라운드에 모든 작품이 한 번씩 나옴
    const first = L.columns[0].boxes.flatMap(b => b.kind === 'match' ? [b.a, b.b] : [b.a]);
    assert.deepEqual([...first].sort(), [...t.entries].sort());

    for (const col of L.columns) {
      for (const b of col.boxes) {
        assert.ok(b.x >= 0 && b.y >= L.top - 0.001 && b.x + b.w <= L.width && b.y + b.h <= L.height - 40, `${n}개: 칸이 그림 안`);
      }
      for (let i = 1; i < col.boxes.length; i++) {
        assert.ok(col.boxes[i].y >= col.boxes[i - 1].y + col.boxes[i - 1].h + 10, `${n}개: 위아래 칸 사이에 틈`);
      }
      // 두 칸 이상인 열은 위아래로 꽉 펼쳐짐(첫 칸은 맨 위, 끝 칸은 맨 아래)
      if (col.boxes.length > 1) {
        const last = col.boxes.at(-1);
        assert.ok(Math.abs(col.boxes[0].y - L.top) < 1, `${n}개: 첫 칸 맨 위`);
        assert.ok(Math.abs(last.y + last.h - (L.top + L.bodyH)) < 1, `${n}개: 끝 칸 맨 아래`);
      }
    }
    const all = L.columns.flatMap(c => c.boxes);
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.ok(!overlaps(all[i], all[j]));
    assert.ok(L.footer.y > Math.max(...all.map(b => b.y + b.h)), '아래 글자가 칸과 겹치지 않음');
  }
});

test('대진표 위치: 투표 결과·승자가 칸에 담김, 30명이어도 그릴 수 있는 크기', () => {
  const t = played(30, 'vote');
  const L = bracketLayout(t);
  const m = L.columns[0].boxes.find(b => b.kind === 'match');
  assert.deepEqual({ a: m.votes.a, b: m.votes.b }, { a: 2, b: 1 });
  assert.equal(m.winner, m.a);
  assert.ok(L.width <= 4000 && L.height <= 4000, `크기 ${L.width}×${L.height}`);
  // 한 칸짜리 열(결승)은 세로 가운데
  const fin = L.columns.at(-2);
  assert.equal(fin.boxes.length, 1);
  const mid = fin.boxes[0].y + fin.boxes[0].h / 2;
  assert.ok(Math.abs(mid - (L.top + L.bodyH / 2)) < 1);
});

test('대진표 위치: 아직 진행 중(우승 전)이면 우승 열 없음', () => {
  const t = createTournament(['a', 'b', 'c', 'd'], { rng: () => 0.3 });
  const L = bracketLayout(t);
  assert.equal(L.columns.length, 1);
  assert.equal(L.columns[0].boxes.every(b => b.winner === null), true);
});

test('긴 글자는 …으로 줄임', () => {
  const ctx = { measureText: s => ({ width: [...s].length * 10 }) };
  assert.equal(fitText(ctx, '짧음', 100), '짧음');
  const out = fitText(ctx, '아주아주아주아주긴이름입니다', 60);
  assert.ok(out.endsWith('…'));
  assert.ok([...out].length * 10 <= 60);
  assert.equal(fitText(ctx, '가나다', 5), '…');
});

// ───────────── 효과음 ─────────────

function fakeAudio() {
  const made = { oscs: 0, ctxs: 0, resumed: 0 };
  class Param { setValueAtTime() {} exponentialRampToValueAtTime() {} set value(v) { this.v = v; } }
  class AC {
    state = 'suspended';
    currentTime = 0;
    destination = {};
    constructor() { made.ctxs++; }
    resume() { made.resumed++; this.state = 'running'; return Promise.resolve(); }
    createOscillator() { made.oscs++; return { frequency: new Param(), connect: g => g, start() {}, stop() {} }; }
    createGain() { return { gain: new Param(), connect: d => d }; }
  }
  return { AC, made };
}
const kv = () => { const m = new Map(); return { get: k => m.get(k) ?? null, set: (k, v) => m.set(k, v), m }; };

test('효과음: 기본은 켜짐, 끄면 소리 안 나고 설정이 저장됨', () => {
  const { AC, made } = fakeAudio();
  const storage = kv();
  const s = createSound({ storage, AudioCtx: AC });
  assert.equal(s.enabled, true);
  assert.equal(s.play('pick'), true);
  assert.equal(made.oscs, SOUNDS.pick.length);
  assert.equal(made.ctxs, 1);
  assert.equal(made.resumed, 1, '멈춰 있던 소리 장치를 깨움');
  s.play('fanfare');
  assert.equal(made.ctxs, 1, '소리 장치는 하나만 만듦');

  assert.equal(s.setEnabled(false), false);
  assert.equal(storage.m.get(SOUND_KEY), 'off');
  const before = made.oscs;
  assert.equal(s.play('pick'), false);
  assert.equal(made.oscs, before);

  // 다시 열어도 꺼진 상태 그대로
  assert.equal(createSound({ storage, AudioCtx: AC }).enabled, false);
  s.setEnabled(true);
  assert.equal(createSound({ storage, AudioCtx: AC }).enabled, true);
});

test('효과음: 소리를 못 내는 브라우저·없는 소리 이름·장치 오류에도 오류 없이 false', () => {
  assert.equal(createSound({ AudioCtx: null }).play('pick'), false);
  assert.equal(createSound({ AudioCtx: null }).supported, false);
  const { AC } = fakeAudio();
  assert.equal(createSound({ AudioCtx: AC }).play('없는소리'), false);
  class Broken { constructor() { throw new Error('no audio'); } }
  assert.equal(createSound({ AudioCtx: Broken }).play('pick'), false);
  class BadOsc extends AC { createOscillator() { throw new Error('x'); } }
  assert.equal(createSound({ AudioCtx: BadOsc }).play('tick'), false);
});

test('효과음 모양이 올바름(주파수·시간·크기)', () => {
  for (const [name, notes] of Object.entries(SOUNDS)) {
    assert.ok(notes.length > 0, name);
    for (const [f, start, dur, type, vol] of notes) {
      assert.ok(f > 50 && f < 5000 && start >= 0 && dur > 0 && dur <= 1 && vol > 0 && vol <= 0.3, name);
      assert.ok(['sine', 'square', 'triangle', 'sawtooth'].includes(type), name);
    }
  }
});

// ───────────── 방 닫기 정리 ─────────────

test('작품 목록 모두 지우기', () => {
  const s = new Submissions();
  s.submit({ clientId: 'c1', name: '가' }, { mime: 'image/webp', data: new ArrayBuffer(3) });
  assert.equal(s.count, 1);
  s.clear();
  assert.equal(s.count, 0);
  assert.equal(s.phase, PHASES.CLOSED);
  assert.equal(s.submit({ clientId: 'c2', name: '나' }, { mime: 'image/webp', data: new ArrayBuffer(3) }).ok, false, '닫은 뒤에는 받지 않음');
});

let net, clock;
beforeEach(() => { net = new FakeNetwork(); clock = new FakeClock(); });
const memStorage = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
};
async function settle(promise, ms = 0) {
  let result, error, done = false;
  promise.then(r => { result = r; done = true; }, e => { error = e; done = true; });
  await clock.advance(ms);
  assert.ok(done, '아직 끝나지 않음');
  if (error) throw error;
  return result;
}

test('방 닫기: 학생 연결 종료, 작품·대진표·작은 사진을 지우고 학생 기기에서도 받은 사진 정리', async () => {
  const host = new Host({ PeerClass: net.PeerClass, timers: clock, codeFn: () => '5555' });
  const fakeThumb = async item => ({ mime: 'image/webp', data: new Uint8Array(item.data.byteLength + 3).buffer });
  const t = new TeacherSession({ host, now: clock.now, timers: clock, settings: { mode: 'vote', voteSeconds: 10 }, makeThumb: fakeThumb });
  const code = await settle(t.start());
  const kids = [];
  for (let i = 0; i < 3; i++) {
    const s = new StudentSession({ client: new Client({ PeerClass: net.PeerClass, timers: clock, storage: memStorage() }), timers: clock, now: clock.now });
    assert.equal((await settle(s.join(code, `학생${i + 1}`))).ok, true);
    s.sendPhoto({ mime: 'image/webp', data: new ArrayBuffer(20 + i) });
    kids.push(s);
  }
  await clock.advance(20);
  assert.equal(t.createTournament().ok, true);
  await clock.advance(1);
  t.startPlay();
  if (t.view.kind === 'bye') t.ackBye();
  await clock.advance(5);
  assert.ok(kids.some(k => k.state.thumbs > 0), '학생이 작은 사진을 받음');
  const keyed = kids.find(k => k.state.play?.a?.thumb && k.getThumb(k.state.play.a.thumb));
  assert.ok(keyed, '받은 작은 사진을 꺼낼 수 있음');
  const thumbKey = keyed.state.play.a.thumb;
  assert.equal(t.view.vote.state, 'open', '투표 중에 방 닫기');
  const timersBefore = clock.pending;
  let changes = 0;
  t.on('change', () => changes++);

  t.end();
  await clock.advance(1000);
  assert.equal(t.ended, true);
  assert.equal(t.submissions.count, 0);
  assert.equal(t.tournament, null);
  assert.equal(t.view, null);
  assert.equal(t.stage, STAGES.COLLECT);
  assert.ok(timersBefore > 0);
  assert.equal(clock.pending, 0, '투표 시간·연결 확인 타이머가 모두 멈춤');
  for (const k of kids) {
    assert.equal(k.state.connection, 'closed');
    assert.equal(k.state.thumbs, 0);
    assert.equal(k.state.play, null);
    assert.equal(k.hasPhotoToRetry, false);
  }
  assert.equal(keyed.getThumb(thumbKey), null, '학생 기기에서 받은 사진 지움');
  await clock.advance(20000); // 투표 시간(10초)이 지나도
  assert.equal(changes, 0, '닫은 방에서는 투표 마감 등 아무 일도 일어나지 않음');
  t.end(); // 두 번 눌러도 문제없음
  assert.equal(t.exportState().submissions.items.length, 0, '저장할 것도 남지 않음');
});
