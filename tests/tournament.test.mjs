import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODES, shuffle, roundName, createTournament, currentMatch, recordResult,
  pickBye, totalMatches, playedMatches, restoreTournament,
} from '../src/tournament.mjs';

// 매번 같은 결과가 나오는 랜덤 함수 (테스트 재현용)
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ids = n => Array.from({ length: n }, (_, i) => `w${i + 1}`);

/** 끝까지 진행하면서 규칙 위반을 검사하는 시뮬레이터 */
function playAll(n, mode, seed) {
  const rng = seeded(seed);
  const t = createTournament(ids(n), { mode, rng });
  const eliminated = new Set();
  let guard = 0;

  for (let cur = currentMatch(t); cur; cur = currentMatch(t)) {
    if (++guard > 1000) throw new Error('끝나지 않음');
    const { match } = cur;
    assert.ok(!eliminated.has(match.a) && !eliminated.has(match.b), '탈락한 작품이 다시 나옴');
    assert.notEqual(match.a, match.b);

    if (mode === MODES.VOTE) {
      const eligible = 3 + Math.floor(rng() * 25);          // 결석 등으로 인원이 매번 다름
      const a = Math.floor(rng() * (eligible + 1));
      const b = Math.floor(rng() * (eligible - a + 1));
      const winner = a > b ? match.a : b > a ? match.b : (rng() < 0.5 ? match.a : match.b);
      recordResult(t, winner, { a, b, eligible });
      eliminated.add(winner === match.a ? match.b : match.a);
    } else {
      const winner = rng() < 0.5 ? match.a : match.b;
      recordResult(t, winner);
      eliminated.add(winner === match.a ? match.b : match.a);
    }
  }
  return { t, eliminated };
}

test('작품 1개면 경기 없이 바로 우승', () => {
  const t = createTournament(['only']);
  assert.equal(t.champion, 'only');
  assert.equal(currentMatch(t), null);
});

test('잘못된 입력은 거절', () => {
  assert.throws(() => createTournament([]));
  assert.throws(() => createTournament(['a', 'a']));
  assert.throws(() => createTournament(['a', 'b'], { mode: 'x' }));
});

for (const mode of [MODES.TEACHER, MODES.VOTE]) {
  test(`[${mode}] 작품 2~40개, 여러 랜덤 시드로 끝까지 진행해도 규칙이 지켜짐`, () => {
    for (let n = 2; n <= 40; n++) {
      for (let seed = 1; seed <= 15; seed++) {
        const { t, eliminated } = playAll(n, mode, seed * 1000 + n);
        const label = `n=${n}, seed=${seed}`;

        assert.ok(t.champion, `우승작 없음 (${label})`);
        assert.equal(playedMatches(t), totalMatches(n), `경기 수 ≠ 작품 수 − 1 (${label})`);
        assert.equal(eliminated.size, n - 1, `탈락 수 오류 (${label})`);
        assert.ok(!eliminated.has(t.champion), `우승작이 탈락 목록에 있음 (${label})`);

        // 모든 작품이 정확히 한 번씩: 우승 1 + 탈락 n−1
        assert.deepEqual(new Set([...eliminated, t.champion]), new Set(ids(n)), label);

        // 라운드마다 부전승은 최대 1개, 같은 작품 연속 부전승 없음
        for (let r = 1; r < t.rounds.length; r++) {
          const prev = t.rounds[r - 1].bye, cur = t.rounds[r].bye;
          if (prev !== null && cur !== null) assert.notEqual(prev, cur, `연속 부전승 (${label}, ${r + 1}라운드)`);
        }
        // 라운드마다 각 작품은 한 번만 등장
        for (const round of t.rounds) {
          const seen = round.matches.flatMap(m => [m.a, m.b]).concat(round.bye ?? []);
          assert.equal(new Set(seen).size, seen.length, `한 라운드에 같은 작품 두 번 (${label})`);
          assert.equal(seen.length, round.entrantCount, label);
        }
        // JSON 저장 가능
        assert.doesNotThrow(() => JSON.stringify(t));
      }
    }
  });
}

test('1라운드: 홀수면 부전승 1개, 짝수면 없음', () => {
  assert.notEqual(createTournament(ids(5), { rng: seeded(1) }).rounds[0].bye, null);
  assert.equal(createTournament(ids(6), { rng: seeded(1) }).rounds[0].bye, null);
});

test('1라운드 배치는 시드마다 달라짐(랜덤)', () => {
  const firsts = new Set();
  for (let s = 1; s <= 30; s++) firsts.add(createTournament(ids(16), { rng: seeded(s) }).rounds[0].matches[0].a);
  assert.ok(firsts.size > 5);
});

// pickBye 직접 검사용 라운드 만들기
const round = (matches, bye = null) => ({ number: 1, matches, bye });
const m = (a, b, winner, va, vb, eligible = va + vb) => ({ a, b, winner, votes: { a: va, b: vb, eligible } });

test('투표 모드 부전승: 득표율이 가장 높은 승자', () => {
  const r = round([m('A', 'B', 'A', 6, 4), m('C', 'D', 'D', 1, 9), m('E', 'F', 'E', 7, 3)]);
  assert.equal(pickBye(r, MODES.VOTE, seeded(1)), 'D'); // 90%
});

test('투표 모드 부전승: 결석으로 인원이 달라도 득표 수가 아닌 득표율로 비교', () => {
  // X: 12/20 = 60%, Y: 9/10 = 90%  → 득표 수는 X가 많지만 Y가 부전승
  const r = round([m('X', 'p', 'X', 12, 8), m('Y', 'q', 'Y', 9, 1)]);
  assert.equal(pickBye(r, MODES.VOTE, seeded(1)), 'Y');
});

test('투표 모드 부전승: 득표율 같으면 득표 수가 많은 쪽', () => {
  const r = round([m('A', 'B', 'A', 4, 1), m('C', 'D', 'C', 8, 2)]); // 둘 다 80%
  assert.equal(pickBye(r, MODES.VOTE, seeded(1)), 'C');
});

test('투표 모드 부전승: 득표율·득표 수 모두 같으면 랜덤(둘 다 나올 수 있음)', () => {
  const r = round([m('A', 'B', 'A', 5, 1), m('C', 'D', 'C', 5, 1)]);
  const picked = new Set();
  for (let s = 1; s <= 40; s++) picked.add(pickBye(r, MODES.VOTE, seeded(s)));
  assert.deepEqual(picked, new Set(['A', 'C']));
});

test('직전 라운드 부전승 작품은 다음 부전승 후보가 아님', () => {
  const r = round([m('A', 'B', 'A', 3, 2), m('C', 'D', 'C', 3, 2)], 'Z');
  for (let s = 1; s <= 40; s++) {
    assert.notEqual(pickBye(r, MODES.VOTE, seeded(s)), 'Z');
    assert.notEqual(pickBye(r, MODES.TEACHER, seeded(s)), 'Z');
  }
});

test('교사 모드 부전승: 승자 중 랜덤', () => {
  const r = round([
    { a: 'A', b: 'B', winner: 'A', votes: null },
    { a: 'C', b: 'D', winner: 'D', votes: null },
    { a: 'E', b: 'F', winner: 'E', votes: null },
  ]);
  const picked = new Set();
  for (let s = 1; s <= 60; s++) picked.add(pickBye(r, MODES.TEACHER, seeded(s)));
  assert.deepEqual(picked, new Set(['A', 'D', 'E']));
});

test('실제 진행: 2라운드 부전승이 1라운드 최고 득표율 작품', () => {
  // 7개 → 1라운드 3경기 + 부전승 1 → 2라운드 4개(짝수)라 부전승 없음
  // 13개 → 1라운드 6경기 + 부전승 1 → 2라운드 7개(홀수) → 최고 득표율 승자가 부전승
  const t = createTournament(ids(13), { mode: MODES.VOTE, rng: seeded(7) });
  const rates = [];
  t.rounds[0].matches.forEach((match, i) => {
    const votes = { a: 10 - i, b: i, eligible: 10 };      // 경기 i의 승자 득표율 = (10−i)/10
    recordResult(t, match.a, votes);
    rates.push({ id: match.a, rate: (10 - i) / 10 });
  });
  assert.equal(t.rounds.length, 2);
  assert.equal(t.rounds[1].bye, rates[0].id);              // 10/10 = 100%
  assert.equal(t.rounds[1].entrantCount, 7);
  assert.equal(t.rounds[1].matches.length, 3);
});

test('투표 결과와 다른 승자는 거절, 동점이면 어느 쪽이든 허용', () => {
  const t = createTournament(ids(4), { mode: MODES.VOTE, rng: seeded(3) });
  const { match } = currentMatch(t);
  assert.throws(() => recordResult(t, match.b, { a: 5, b: 2 }));
  assert.throws(() => recordResult(t, match.a));                         // 득표 없음
  assert.throws(() => recordResult(t, match.a, { a: -1, b: 2 }));        // 음수
  assert.throws(() => recordResult(t, match.a, { a: 5, b: 2, eligible: 3 })); // 인원보다 많은 표
  assert.throws(() => recordResult(t, 'nobody', { a: 1, b: 0 }));        // 없는 작품
  recordResult(t, match.b, { a: 3, b: 3, eligible: 7 });                 // 동점 → 교사 결정
  assert.equal(match.winner, match.b);
});

test('끝난 토너먼트에는 결과를 더 기록할 수 없음', () => {
  const t = createTournament(ids(2), { rng: seeded(1) });
  recordResult(t, currentMatch(t).match.a);
  assert.ok(t.champion);
  assert.throws(() => recordResult(t, 'w1'));
});

test('라운드 이름', () => {
  assert.equal(roundName(2, 5), '결승');
  assert.equal(roundName(4, 3), '4강');
  assert.equal(roundName(8, 2), '8강');
  assert.equal(roundName(16, 1), '16강');
  assert.equal(roundName(13, 1), '1라운드');
  assert.equal(roundName(3, 2), '2라운드');
});

test('저장 후 복구해도 이어서 진행 가능', () => {
  const t = createTournament(ids(9), { mode: MODES.VOTE, rng: seeded(11) });
  recordResult(t, currentMatch(t).match.a, { a: 4, b: 1 });
  const restored = restoreTournament(JSON.stringify(t), { rng: seeded(12) });
  assert.deepEqual(restored, JSON.parse(JSON.stringify(t)));
  for (let cur = currentMatch(restored); cur; cur = currentMatch(restored)) {
    recordResult(restored, cur.match.a, { a: 2, b: 1 });
  }
  assert.ok(restored.champion);
  assert.throws(() => restoreTournament('{"mode":"x"}'));
});

test('shuffle은 원본을 바꾸지 않고 같은 원소를 유지', () => {
  const src = ids(10);
  const out = shuffle(src, seeded(5));
  assert.deepEqual(src, ids(10));
  assert.deepEqual([...out].sort(), [...src].sort());
});
