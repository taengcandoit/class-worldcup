// 우리 반 월드컵 — 토너먼트 로직 (화면·통신과 분리된 순수 계산 코드)
//
// 상태(state)는 일반 객체라서 그대로 JSON으로 저장·복구할 수 있습니다.
//
// 규칙
// - 1라운드: 완전 랜덤으로 섞어 2개씩 대진, 홀수면 랜덤 1개 부전승
// - 2라운드부터 홀수일 때
//   · 학생 투표 모드: 직전 라운드 승자 중 득표율이 가장 높은 작품이 부전승
//     (득표율 동률 → 득표 수 → 그래도 같으면 랜덤)
//   · 교사 클릭 모드: 랜덤 부전승
//   · 두 모드 모두 직전 라운드 부전승 작품은 후보에서 제외(연속 부전승 방지)

export const MODES = Object.freeze({ TEACHER: 'teacher', VOTE: 'vote' });

/** Fisher–Yates 섞기 (원본은 건드리지 않음) */
export function shuffle(list, rng = Math.random) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** 라운드 이름: 남은 작품 수가 2의 거듭제곱이면 결승/4강/8강…, 아니면 "N라운드" */
export function roundName(entrantCount, roundNumber) {
  if (entrantCount === 2) return '결승';
  const isPowerOfTwo = entrantCount >= 4 && (entrantCount & (entrantCount - 1)) === 0;
  return isPowerOfTwo ? `${entrantCount}강` : `${roundNumber}라운드`;
}

/**
 * 토너먼트 만들기
 * @param {string[]} entryIds 작품 ID 목록(중복 불가, 1개 이상)
 * @param {{ mode?: 'teacher'|'vote', rng?: () => number }} [options]
 */
export function createTournament(entryIds, { mode = MODES.TEACHER, rng = Math.random } = {}) {
  if (!Array.isArray(entryIds) || entryIds.length === 0) throw new Error('작품이 1개 이상 있어야 해요.');
  if (new Set(entryIds).size !== entryIds.length) throw new Error('같은 작품 ID가 두 번 들어 있어요.');
  if (!Object.values(MODES).includes(mode)) throw new Error(`알 수 없는 진행 방식: ${mode}`);

  const state = attachRng({ mode, entries: [...entryIds], rounds: [], champion: null }, rng);
  if (entryIds.length === 1) { state.champion = entryIds[0]; return state; }

  const order = shuffle(entryIds, rng);
  let bye = null;
  if (order.length % 2 === 1) bye = order.splice(Math.floor(rng() * order.length), 1)[0];
  state.rounds.push(makeRound(1, entryIds.length, order, bye));
  return state;
}

function makeRound(number, entrantCount, paired, bye) {
  const matches = [];
  for (let i = 0; i < paired.length; i += 2) {
    matches.push({ a: paired[i], b: paired[i + 1], winner: null, votes: null });
  }
  return { number, name: roundName(entrantCount, number), entrantCount, matches, bye };
}

export function currentRound(state) {
  return state.rounds[state.rounds.length - 1] ?? null;
}

/** 다음에 진행할 경기({ round, index, match }) — 끝났으면 null */
export function currentMatch(state) {
  if (state.champion !== null) return null;
  const round = currentRound(state);
  const index = round.matches.findIndex(m => m.winner === null);
  return index === -1 ? null : { round, index, match: round.matches[index] };
}

/**
 * 현재 경기 결과 기록. 라운드의 마지막 경기면 다음 라운드를 자동으로 만듭니다.
 * @param {string} winner 이긴 작품 ID (현재 경기의 a 또는 b)
 * @param {{ a:number, b:number, eligible?:number }} [votes] 투표 모드에서 필수.
 *   eligible = 그 경기에 투표할 수 있었던 인원(미투표 포함)
 */
export function recordResult(state, winner, votes = null) {
  const cur = currentMatch(state);
  if (!cur) throw new Error('진행할 경기가 없어요.');
  const { match } = cur;
  if (winner !== match.a && winner !== match.b) throw new Error('이 경기에 없는 작품이에요.');

  if (state.mode === MODES.VOTE) {
    if (!votes) throw new Error('투표 모드에서는 득표를 함께 기록해야 해요.');
    for (const k of ['a', 'b']) {
      if (!Number.isInteger(votes[k]) || votes[k] < 0) throw new Error('득표 수가 올바르지 않아요.');
    }
    const eligible = votes.eligible ?? votes.a + votes.b;
    if (!Number.isInteger(eligible) || eligible < votes.a + votes.b) throw new Error('투표 가능 인원이 득표 합보다 적어요.');
    // 득표가 많은 쪽이 이겨야 함 (동점일 때만 교사가 아무 쪽이나 고를 수 있음)
    if (votes.a !== votes.b && winner !== (votes.a > votes.b ? match.a : match.b)) {
      throw new Error('득표가 더 많은 작품이 이겨야 해요.');
    }
    match.votes = { a: votes.a, b: votes.b, eligible };
  }
  match.winner = winner;

  if (!currentMatch(state)) advance(state);
  return state;
}

function winnerStats(match) {
  if (!match.votes) return null;
  const won = match.winner === match.a ? match.votes.a : match.votes.b;
  const cast = match.votes.a + match.votes.b;
  return { won, rate: cast === 0 ? 0 : won / cast };
}

/** 다음 라운드 부전승 작품 고르기 */
export function pickBye(prevRound, mode, rng = Math.random) {
  // 직전 라운드 부전승 작품은 제외 → 경기에서 이긴 작품들만 후보
  const candidates = prevRound.matches.map(m => ({ id: m.winner, stats: winnerStats(m) }));
  if (mode !== MODES.VOTE) return candidates[Math.floor(rng() * candidates.length)].id;

  const score = c => c.stats ?? { rate: 0, won: 0 };
  let best = [];
  for (const c of candidates) {
    if (best.length === 0) { best = [c]; continue; }
    const s = score(c), t = score(best[0]);
    if (s.rate > t.rate || (s.rate === t.rate && s.won > t.won)) best = [c];
    else if (s.rate === t.rate && s.won === t.won) best.push(c);
  }
  return best[Math.floor(rng() * best.length)].id;
}

function advance(state) {
  const round = currentRound(state);
  const next = round.matches.map(m => m.winner);
  if (round.bye !== null) next.push(round.bye);

  if (next.length === 1) { state.champion = next[0]; return; }

  let bye = null;
  if (next.length % 2 === 1) {
    bye = pickBye(round, state.mode, state._rng ?? Math.random);
    next.splice(next.indexOf(bye), 1);
  }
  state.rounds.push(makeRound(round.number + 1, next.length + (bye !== null ? 1 : 0), next, bye));
}

// 랜덤 함수는 JSON 저장에 섞이지 않도록 숨김 속성으로 붙임
function attachRng(state, rng) {
  Object.defineProperty(state, '_rng', { value: rng, enumerable: false, configurable: true, writable: true });
  return state;
}

/** 저장해 둔 상태(JSON)를 다시 불러오기 — 새로고침 복구(#9)용 */
export function restoreTournament(saved, { rng = Math.random } = {}) {
  const state = typeof saved === 'string' ? JSON.parse(saved) : structuredClone(saved);
  if (!state || !Array.isArray(state.entries) || !Array.isArray(state.rounds) || !Object.values(MODES).includes(state.mode)) {
    throw new Error('저장된 토너먼트 형식이 올바르지 않아요.');
  }
  return attachRng(state, rng);
}

/** 전체 경기 수(부전승 제외) — 항상 작품 수 − 1 */
export function totalMatches(entryCount) {
  return Math.max(0, entryCount - 1);
}

/** 지금까지 끝난 경기 수 */
export function playedMatches(state) {
  return state.rounds.reduce((n, r) => n + r.matches.filter(m => m.winner !== null).length, 0);
}

/** 지금까지 탈락한 작품 ID들 */
export function eliminatedIds(state) {
  const out = new Set();
  for (const r of state.rounds) for (const m of r.matches) {
    if (m.winner !== null) out.add(m.winner === m.a ? m.b : m.a);
  }
  return out;
}

/** 첫 대진표 순서대로 매긴 번호(익명일 때 "작품 3"처럼 씀) — 1부터, 없으면 0 */
export function entryNumber(state, id) {
  const r1 = state.rounds[0];
  if (!r1) return state.entries.indexOf(id) + 1;
  const order = [...r1.matches.flatMap(m => [m.a, m.b]), ...(r1.bye !== null ? [r1.bye] : [])];
  return order.indexOf(id) + 1;
}
