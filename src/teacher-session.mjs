// 우리 반 월드컵 — 교사 화면 뒤에서 도는 진행 로직
// (화면 코드는 이 세션의 상태를 그리기만 함 → 로직은 테스트로 검사 가능)

import { Emitter } from './net.mjs';
import { C2H, H2C, PHASES, PHOTO_REJECT, PHOTO_INVALID_REASONS, THUMB_MAX_BYTES, makeClientId } from './protocol.mjs';
import { Submissions } from './submissions.mjs';
import { LessonLog } from './lesson-log.mjs';
import {
  createTournament, restoreTournament, currentMatch, currentRound, recordResult,
  eliminatedIds, entryNumber, totalMatches, playedMatches, MODES,
} from './tournament.mjs';

export const VOTE_SECONDS = Object.freeze([10, 20, 30, 60]);
export const DEFAULT_SETTINGS = Object.freeze({ anonymous: false, mode: MODES.TEACHER, voteSeconds: 20 });

/** 설정 값 검사·정리(모르는 값은 기본값) */
export function cleanSettings(raw = {}) {
  const base = { ...DEFAULT_SETTINGS };
  if (typeof raw?.anonymous === 'boolean') base.anonymous = raw.anonymous;
  if (Object.values(MODES).includes(raw?.mode)) base.mode = raw.mode;
  if (VOTE_SECONDS.includes(raw?.voteSeconds)) base.voteSeconds = raw.voteSeconds;
  return base;
}

const realTimers = { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: id => clearTimeout(id) };

/** 투표 결과 세기(선생님 표 포함) */
function tally(v) {
  let a = 0, b = 0;
  for (const c of v.votes.values()) c === 'a' ? a++ : b++;
  if (v.teacherChoice === 'a') a++; else if (v.teacherChoice === 'b') b++;
  return { a, b, eligible: v.voters.size + (v.teacherVotes ? 1 : 0), winner: a === b ? null : a > b ? 'a' : 'b' };
}

export const SAVE_VERSION = 1;

/** 진행 단계(교사 화면 기준) */
export const STAGES = Object.freeze({
  COLLECT: 'collect',   // 작품 모으기(제출 중이거나 마감)
  PREVIEW: 'preview',   // 첫 대진표 미리보기
  PLAYING: 'playing',   // 진행 중
  FINISHED: 'finished', // 우승 결정
});

/**
 * 이벤트
 *  - 'change' ()  학생 목록·제출 작품·단계·설정이 바뀜 → 화면 다시 그리기
 *  - 'error'  (NetError)
 */
export class TeacherSession extends Emitter {
  #host;
  #now;
  #rng;
  submissions = new Submissions();
  settings = { ...DEFAULT_SETTINGS };
  tournament = null;   // 만들어진 토너먼트(미리보기·진행)
  #playing = false;
  #ackedByes = new Set(); // 부전승 안내를 이미 넘긴 라운드 번호
  #undo = null;           // 직전 경기 되돌리기용 저장본(1회)
  #revealed = false;      // 익명일 때 우승작 주인 공개 여부
  #timers;
  #vote = null;           // 지금 경기의 투표(학생 투표 방식)
  #voteSeq = 0;
  #makeThumb;             // 작은 사진 만들기(화면에서 넣어 줌, 없으면 사진 없이 글자만)
  #thumbs = new Map();    // clientId → { version, key, ready, mime, data }
  #tokens = new Map();    // clientId → 학생에게 보여도 되는 무작위 표식(clientId는 절대 보내지 않음)
  #sentThumbs = new Map(); // clientId(받는 학생) → 이미 보낸 사진 key 모음
  #ended = false;          // 방을 닫았는지
  #log;                    // 수업 기록(#11)
  #finishLogged = false;   // 지금 토너먼트의 우승을 기록했는지(되돌렸다 다시 골라도 한 번만)

  constructor({ host, now = () => Date.now(), rng = Math.random, settings, timers = realTimers, makeThumb = null }) {
    super();
    this.#host = host;
    this.#now = now;
    this.#rng = rng;
    this.#timers = timers;
    this.#makeThumb = makeThumb;
    if (settings) this.settings = cleanSettings(settings);
    this.#log = new LessonLog({ now });
    const logStudent = s => this.#log.student(s.clientId, s.online, this.#host.students.filter(x => x.online).length);
    host.on('student-join', logStudent);
    host.on('student-update', logStudent);

    // 새로 들어오거나 다시 연결되면 그 기기에는 사진이 없을 수 있으므로 처음부터 다시 보냄
    host.on('student-join', s => { this.#sentThumbs.delete(s.clientId); this.#sync(s.clientId); this.emit('change'); });
    host.on('student-update', s => {
      if (s.online) { this.#sentThumbs.delete(s.clientId); this.#sync(s.clientId); }
      else this.#checkVoteDone(); // 끊긴 학생은 기다리지 않음
      this.emit('change');
    });
    host.on('message', (s, msg) => this.#onMessage(s, msg));
    host.on('invalid', (reason, s) => {
      // 사진이 형식·크기 검사에서 걸리면 학생에게 바로 알려 줌(기다리지 않게)
      if (s && PHOTO_INVALID_REASONS.includes(reason)) {
        this.#host.send(s.clientId, { type: H2C.PHOTO_RESULT, ok: false, reason: PHOTO_REJECT.INVALID });
      }
    });
    host.on('error', e => this.emit('error', e));
  }

  /** 방 열기. code를 주면 그 코드로 다시 열기를 먼저 시도(새로고침 복구) */
  async start(opts) {
    const code = await this.#host.start(opts);
    this.#log.opened();
    return code;
  }

  /** 수업 기록(걸린 시간·끊긴 기기 수 등) */
  get log() { return this.#log; }

  /** 개선 이슈에 붙여 넣을 수업 기록 글 */
  lessonReport() {
    return this.#log.report({ students: this.#host.students.length, works: this.submissions.count, settings: this.settings });
  }
  get code() { return this.#host.code; }
  get students() { return this.#host.students; }
  get phase() { return this.submissions.phase; }
  get stage() {
    if (!this.tournament) return STAGES.COLLECT;
    if (!this.#playing) return STAGES.PREVIEW;
    return this.tournament.champion !== null ? STAGES.FINISHED : STAGES.PLAYING;
  }
  get canUndo() { return this.#undo !== null && this.stage !== STAGES.COLLECT; }
  get revealed() { return this.#revealed; }

  /** 학생들에게 보여 줄 단계 */
  #studentPhase() {
    const st = this.stage;
    if (st === STAGES.PLAYING) return PHASES.PLAY;
    if (st === STAGES.FINISHED) return PHASES.DONE;
    return this.submissions.phase;
  }
  get canCreateTournament() { return this.submissions.count >= 2; }

  #sync(clientId) {
    this.#host.send(clientId, { type: H2C.SYNC, phase: this.#studentPhase(), submitted: this.submissions.has(clientId) });
    if (!this.#playing) return;
    const view = this.studentView(clientId);
    this.#sendThumbs(clientId, view);
    this.#host.send(clientId, { type: H2C.PLAY, view });
  }

  /** 지금 화면에 나오는 작품의 작은 사진 중 그 학생이 아직 못 받은 것만 보냄 */
  #sendThumbs(clientId, view) {
    const keys = [view?.a, view?.b, view?.bye, view?.champion].map(e => e?.thumb).filter(Boolean);
    if (keys.length === 0) return;
    let sent = this.#sentThumbs.get(clientId);
    if (!sent) this.#sentThumbs.set(clientId, sent = new Set());
    for (const key of keys) {
      if (sent.has(key)) continue;
      const rec = [...this.#thumbs.values()].find(t => t.key === key && t.ready);
      if (!rec) continue;
      if (this.#host.send(clientId, { type: H2C.THUMB, key, mime: rec.mime, data: rec.data })) sent.add(key);
    }
  }

  #syncAll() {
    for (const s of this.#host.students) if (s.online) this.#sync(s.clientId);
  }

  #onMessage(student, msg) {
    if (msg.type === C2H.VOTE) { this.#onVote(student, msg); return; }
    if (msg.type !== C2H.PHOTO) return;
    const result = this.submissions.submit(student, msg, this.#now());
    this.#host.send(student.clientId, result.ok
      ? { type: H2C.PHOTO_RESULT, ok: true }
      : { type: H2C.PHOTO_RESULT, ok: false, reason: result.reason });
    this.#sync(student.clientId);
    if (result.ok) this.emit('change');
  }

  /** 제출 마감 */
  closeSubmissions() {
    this.submissions.close();
    this.#syncAll();
    this.emit('change');
  }

  /** 제출 다시 받기(대진표를 만들어 둔 상태면 대진표는 없앰, 진행 중에는 불가) */
  reopenSubmissions() {
    if (this.#playing) return false;
    this.tournament = null;
    this.submissions.reopen();
    this.#syncAll();
    this.emit('change');
    return true;
  }

  /** 작품 삭제 → 그 학생은 다시 낼 수 있음(대진표 미리보기 중에는 불가) */
  removeSubmission(clientId) {
    if (this.tournament) return false;
    if (!this.submissions.remove(clientId)) return false;
    this.#sync(clientId);
    this.emit('change');
    return true;
  }

  /** 설정 바꾸기 → 바뀐 설정. 진행 방식이 바뀌면 대진표도 새로 만듦(부전승 규칙이 달라서) */
  updateSettings(patch) {
    if (this.#playing) return this.settings; // 진행 중에는 잠금
    const next = cleanSettings({ ...this.settings, ...patch });
    const modeChanged = next.mode !== this.settings.mode;
    this.settings = next;
    if (modeChanged && this.tournament) this.#makeTournament();
    this.emit('change');
    return next;
  }

  /**
   * 랜덤 토너먼트 만들기(제출은 자동 마감)
   * @returns {{ ok: true } | { ok: false, reason: 'too-few' }}
   */
  createTournament() {
    if (this.#playing) return { ok: false, reason: 'playing' };
    if (!this.canCreateTournament) return { ok: false, reason: 'too-few' };
    if (this.submissions.phase !== PHASES.CLOSED) {
      this.submissions.close();
      this.#syncAll();
    }
    this.#makeTournament();
    this.emit('change');
    return { ok: true };
  }

  /** 같은 작품으로 대진 다시 섞기 */
  reshuffle() {
    if (!this.tournament || this.#playing) return false;
    this.#makeTournament();
    this.emit('change');
    return true;
  }

  /** 대진표 취소 → 작품 모으기 화면(제출은 마감 상태 유지) */
  cancelTournament() {
    if (!this.tournament) return false;
    const wasPlaying = this.#playing;
    this.tournament = null;
    this.#resetPlay();
    this.#thumbs.clear();
    if (wasPlaying) this.#syncAll();
    this.emit('change');
    return true;
  }

  #resetPlay() {
    this.#playing = false;
    this.#ackedByes = new Set();
    this.#undo = null;
    this.#revealed = false;
    this.#clearVoteTimer();
    this.#vote = null;
  }

  get voteMode() { return this.tournament?.mode === MODES.VOTE; }

  // ───────────── 진행(#7: 선생님 클릭, #8: 학생 투표) ─────────────

  /**
   * 진행 시작
   * @returns {{ ok: true } | { ok: false, reason: 'no-tournament' }}
   */
  startPlay() {
    if (this.stage !== STAGES.PREVIEW) return { ok: false, reason: 'no-tournament' };
    this.#resetPlay();
    this.#playing = true;
    this.#log.playStarted();
    this.#enterCurrent();
    this.#syncAll();
    this.emit('change');
    return { ok: true };
  }

  /** 지금 보여 줄 화면: 경기 / 부전승 안내 / 우승 */
  get view() {
    if (!this.#playing || !this.tournament) return null;
    const t = this.tournament;
    if (t.champion !== null) return { kind: 'champion', champion: t.champion };
    const round = currentRound(t);
    const played = round.matches.filter(m => m.winner !== null).length;
    if (round.bye !== null && played === 0 && !this.#ackedByes.has(round.number)) {
      return { kind: 'bye', roundName: round.name, roundNumber: round.number, bye: round.bye };
    }
    const cur = currentMatch(t);
    const view = {
      kind: 'match',
      roundName: round.name,
      roundNumber: round.number,
      matchIndex: cur.index + 1,
      matchCount: round.matches.length,
      played: playedMatches(t),
      total: totalMatches(t.entries.length),
      a: cur.match.a,
      b: cur.match.b,
    };
    if (t.mode === MODES.VOTE) view.vote = this.#voteInfo(round.number, cur.index);
    return view;
  }

  /** 부전승 안내 넘기기 */
  ackBye() {
    const v = this.view;
    if (v?.kind !== 'bye') return false;
    this.#ackedByes.add(v.roundNumber);
    this.#enterCurrent();
    this.#syncAll();
    this.emit('change');
    return true;
  }

  /** 선생님이 고르기(선생님 클릭 방식): side = 'a'(왼쪽) | 'b'(오른쪽) */
  pick(side) {
    const v = this.view;
    if (this.voteMode || v?.kind !== 'match' || (side !== 'a' && side !== 'b')) return false;
    this.#record(v, side, null);
    return true;
  }

  #record(view, side, votes) {
    this.#undo = { t: JSON.stringify(this.tournament), acked: [...this.#ackedByes], vote: this.#vote ? this.#saveVote(this.#vote) : null };
    recordResult(this.tournament, view[side], votes ?? undefined);
    if (this.tournament.champion !== null && !this.#finishLogged) { this.#finishLogged = true; this.#log.finished(); }
    this.#enterCurrent();
    this.#syncAll();
    this.emit('change');
  }

  /** 직전 경기 되돌리기(한 번만, 다시 고르면 또 한 번) */
  undo() {
    if (!this.canUndo) return false;
    const snap = this.#undo;
    this.#undo = null;
    this.tournament = restoreTournament(snap.t, { rng: this.#rng });
    this.#ackedByes = new Set(snap.acked);
    this.#revealed = false;
    this.#clearVoteTimer();
    this.#vote = snap.vote ? this.#loadVote(snap.vote) : null; // 되돌린 경기는 투표 결과 화면으로
    this.#enterCurrent();
    this.#syncAll();
    this.emit('change');
    return true;
  }

  // ───────────── 학생 투표(#8) ─────────────

  /** 지금 경기의 투표 상태(교사 화면용) */
  #voteInfo(roundNumber, index) {
    const v = this.#vote;
    if (!v || v.round !== roundNumber || v.index !== index) return null;
    return {
      key: v.key,
      state: v.closed ? 'closed' : 'open',
      endsAt: v.endsAt,
      seconds: v.seconds,
      remainingMs: Math.max(0, v.endsAt - this.#now()),
      voted: v.votes.size + (v.teacherChoice !== null ? 1 : 0),
      total: v.voters.size + (v.teacherVotes ? 1 : 0),
      teacherVotes: v.teacherVotes,
      teacherVoted: v.teacherChoice !== null,
      interrupted: v.interrupted === true, // 새로고침으로 멈춘 투표
      result: v.closed ? { ...v.result } : null, // 마감 전에는 결과를 숨김
    };
  }

  /**
   * 아직 투표하지 않은 학생(선생님 화면 전용, #26) → [{ name, online }]
   * 학생에게는 보내지 않음. 투표가 열려 있을 때만, 학생이 들어온 순서대로
   */
  get pendingVoters() {
    const v = this.#vote;
    if (!this.#playing || !v || v.closed) return [];
    const online = new Map(this.#host.students.map(s => [s.clientId, s.online]));
    return [...v.voters].filter(id => !v.votes.has(id))
      .map(id => ({ name: this.nameOf(id), online: online.get(id) === true }));
  }

  /** 지금 화면이 투표할 경기면 투표를 엶(이미 열려 있으면 그대로) */
  #enterCurrent() {
    if (!this.#playing || !this.voteMode) return;
    const v = this.view;
    if (v?.kind !== 'match') { this.#clearVoteTimer(); this.#vote = null; return; }
    if (this.#vote && this.#vote.round === v.roundNumber && this.#vote.index === v.matchIndex - 1) return;
    this.#openVote(v.roundNumber, v.matchIndex - 1);
  }

  #openVote(round, index) {
    this.#clearVoteTimer();
    // 지금 접속한 학생이 이 경기의 투표자(짝수면 선생님도 한 표)
    const voters = new Set(this.#host.students.filter(s => s.online).map(s => s.clientId));
    const ms = this.settings.voteSeconds * 1000;
    const vote = {
      key: `v${++this.#voteSeq}`, round, index, voters, votes: new Map(),
      teacherVotes: voters.size % 2 === 0, teacherChoice: null,
      seconds: this.settings.voteSeconds, endsAt: this.#now() + ms, closed: false, result: null, timer: null,
    };
    vote.timer = this.#timers.setTimeout(() => {
      vote.timer = null;
      if (this.#vote === vote && !vote.closed) this.#closeVote();
    }, ms);
    this.#vote = vote;
  }

  #clearVoteTimer() {
    if (this.#vote?.timer != null) { this.#timers.clearTimeout(this.#vote.timer); this.#vote.timer = null; }
  }

  #onVote(student, msg) {
    const v = this.#vote;
    if (!this.#playing || !v || v.closed || msg.matchKey !== v.key || !v.voters.has(student.clientId)) return;
    if (v.votes.get(student.clientId) === msg.choice) return;
    v.votes.set(student.clientId, msg.choice); // 마감 전에는 바꿀 수 있음
    if (!this.#checkVoteDone()) { this.#syncAll(); this.emit('change'); }
  }

  /** 접속 중인 투표자가 모두 투표했으면 바로 마감 → 마감했으면 true */
  #checkVoteDone() {
    const v = this.#vote;
    if (!this.#playing || !v || v.closed) return false;
    const online = new Set(this.#host.students.filter(s => s.online).map(s => s.clientId));
    for (const id of v.voters) if (online.has(id) && !v.votes.has(id)) return false;
    if (v.teacherVotes && v.teacherChoice === null) return false;
    this.#closeVote();
    return true;
  }

  #closeVote() {
    const v = this.#vote;
    this.#clearVoteTimer();
    v.closed = true;
    v.result = tally(v);
    this.#syncAll();
    this.emit('change');
  }

  #currentVote() {
    const view = this.view;
    if (!this.voteMode || view?.kind !== 'match' || !view.vote) return null;
    return { view, vote: this.#vote };
  }

  /** 선생님 투표(투표자 수가 짝수일 때만, 화면에는 고른 쪽을 표시하지 않음) */
  teacherVote(side) {
    const cur = this.#currentVote();
    if (!cur || cur.vote.closed || !cur.vote.teacherVotes || (side !== 'a' && side !== 'b')) return false;
    cur.vote.teacherChoice = side;
    if (!this.#checkVoteDone()) { this.#syncAll(); this.emit('change'); }
    return true;
  }

  /** 시간이 남았어도 지금 마감 */
  closeVoteNow() {
    const cur = this.#currentVote();
    if (!cur || cur.vote.closed) return false;
    this.#closeVote();
    return true;
  }

  /** 같은 경기를 처음부터 다시 투표 */
  revote() {
    const cur = this.#currentVote();
    if (!cur || !cur.vote.closed) return false;
    this.#openVote(cur.vote.round, cur.vote.index);
    this.#syncAll();
    this.emit('change');
    return true;
  }

  /** 투표 결과대로 다음 경기로(동점이면 decideTie) */
  next() {
    const cur = this.#currentVote();
    if (!cur || !cur.vote.closed || cur.vote.result.winner === null) return false;
    const { a, b, eligible } = cur.vote.result;
    this.#record(cur.view, cur.vote.result.winner, { a, b, eligible });
    return true;
  }

  /** 동점일 때 선생님이 고르기 */
  decideTie(side) {
    const cur = this.#currentVote();
    if (!cur || !cur.vote.closed || cur.vote.result.winner !== null || (side !== 'a' && side !== 'b')) return false;
    const { a, b, eligible } = cur.vote.result;
    this.#record(cur.view, side, { a, b, eligible });
    return true;
  }

  // ───────────── 새로고침 복구(#9) ─────────────

  /** 저장할 상태(사진 데이터 제외, JSON으로 바꿀 수 있는 값만) */
  exportState() {
    return {
      v: SAVE_VERSION,
      code: this.code,
      settings: { ...this.settings },
      students: this.#host.students.map(({ clientId, name, joinedAt }) => ({ clientId, name, joinedAt })),
      submissions: this.submissions.exportMeta(),
      tournament: this.tournament ? JSON.parse(JSON.stringify(this.tournament)) : null,
      playing: this.#playing,
      ackedByes: [...this.#ackedByes],
      revealed: this.#revealed,
      undo: this.#undo,
      vote: this.#vote ? this.#saveVote(this.#vote) : null,
      lesson: this.#log.toJSON(),
      finishLogged: this.#finishLogged,
    };
  }

  /**
   * 저장해 둔 상태 되살리기 — 방을 열기(start) 전에 부름
   * 사진이 빠졌거나 대진표가 맞지 않으면 그 부분은 버리고 가능한 만큼만 되살림
   * @param {object} state exportState()로 저장한 값
   * @param {Map<string, { version, mime, data }>} photos
   * @returns {{ works: number, tournament: boolean }}
   */
  restore(state, photos) {
    if (!state || state.v !== SAVE_VERSION) throw new Error('저장된 기록 형식이 맞지 않아요.');
    this.settings = cleanSettings(state.settings);
    this.#host.restoreStudents(state.students);
    this.#log.restore(state.lesson);
    this.#log.resumed(this.#host.students.map(s => s.clientId));
    const works = this.submissions.restore(state.submissions, photos);

    this.#resetPlay();
    this.tournament = null;
    if (state.tournament) {
      try {
        const t = restoreTournament(state.tournament, { rng: this.#rng });
        if (t.entries.length >= 2 && t.entries.every(id => this.submissions.has(id))) this.tournament = t;
      } catch { /* 대진표만 버림(작품은 그대로) */ }
    }
    if (this.tournament) {
      this.#playing = state.playing === true;
      this.#ackedByes = new Set((state.ackedByes ?? []).filter(Number.isInteger));
      this.#revealed = state.revealed === true && this.tournament.champion !== null;
      this.#undo = this.#playing && state.undo && typeof state.undo.t === 'string' ? state.undo : null;
      this.#finishLogged = state.finishLogged === true || this.tournament.champion !== null;
      if (this.#playing && this.voteMode) this.#restoreVote(state.vote);
      this.#enterCurrent();
      this.#prepareThumbs();
    }
    this.emit('change');
    return { works, tournament: Boolean(this.tournament) };
  }

  /**
   * 새로고침 순간의 투표 되살리기
   * - 마감된 투표: 결과 그대로
   * - 열려 있던 투표: 그때까지의 표로 멈춤(interrupted) → 학생들이 돌아오면 "다시 투표"
   * - 기록이 없거나 맞지 않으면: 0표로 멈춘 투표(바로 새 투표를 열면 접속한 학생이 없어 투표자가 0명이 됨)
   */
  #restoreVote(saved) {
    const view = this.view;
    if (view?.kind !== 'match') return;
    const round = view.roundNumber, index = view.matchIndex - 1;
    let vote = null;
    try {
      if (saved) vote = this.#loadVote(saved);
    } catch { vote = null; }
    if (!vote || vote.round !== round || vote.index !== index || typeof vote.key !== 'string') {
      vote = {
        key: `v${this.#voteSeq + 1}`, round, index, voters: new Set(), votes: new Map(),
        teacherVotes: false, teacherChoice: null, seconds: this.settings.voteSeconds,
        endsAt: this.#now(), closed: false, result: null, timer: null,
      };
    }
    if (!vote.closed) {
      vote.closed = true;
      vote.result = tally(vote);
      vote.interrupted = true;
    }
    this.#voteSeq = Math.max(this.#voteSeq, Number(vote.key.slice(1)) || 0);
    this.#vote = vote;
  }

  #saveVote(v) {
    return { ...v, voters: [...v.voters], votes: [...v.votes], timer: null };
  }

  #loadVote(saved) {
    return { ...saved, voters: new Set(saved.voters), votes: new Map(saved.votes), timer: null };
  }

  // ───────────── 학생 화면용 작은 사진 ─────────────

  #tokenOf(clientId) {
    let t = this.#tokens.get(clientId);
    if (!t) { t = makeClientId().slice(0, 12); this.#tokens.set(clientId, t); }
    return t;
  }

  #thumbKey(clientId) {
    const rec = this.#thumbs.get(clientId);
    const item = this.submissions.get(clientId);
    return rec?.ready && item && rec.version === item.version ? rec.key : null;
  }

  /** 토너먼트 작품들의 작은 사진을 미리 만들어 둠(만들어지면 진행 중인 화면에 바로 보냄) */
  #prepareThumbs() {
    if (!this.#makeThumb || !this.tournament) return;
    for (const id of this.tournament.entries) {
      const item = this.submissions.get(id);
      if (!item) continue;
      const have = this.#thumbs.get(id);
      if (have && have.version === item.version) continue;
      const rec = { version: item.version, key: `${this.#tokenOf(id)}.${item.version}`, ready: false, mime: null, data: null };
      this.#thumbs.set(id, rec);
      Promise.resolve()
        .then(() => this.#makeThumb(item))
        .then(r => {
          if (this.#thumbs.get(id) !== rec || !r || !(r.data instanceof ArrayBuffer)) return;
          if (r.data.byteLength === 0 || r.data.byteLength > THUMB_MAX_BYTES) return;
          Object.assign(rec, { mime: r.mime, data: r.data, ready: true });
          if (this.#playing) this.#syncAll();
        })
        .catch(() => { /* 사진 없이 글자로 보여 줌 */ });
    }
  }

  /** 익명일 때 우승작 주인 공개 */
  revealChampion() {
    if (this.stage !== STAGES.FINISHED || this.#revealed) return false;
    this.#revealed = true;
    this.#syncAll();
    this.emit('change');
    return true;
  }

  /** 같은 작품으로 새로 섞어서 다시 하기 → 미리보기 */
  playAgain() {
    if (!this.tournament) return false;
    this.#resetPlay();
    this.#makeTournament();
    this.#syncAll();
    this.emit('change');
    return true;
  }

  /** 화면에 쓸 이름: 익명이면 "작품 3"(우승 공개 뒤의 우승작은 이름) */
  labelOf(clientId) {
    const name = this.nameOf(clientId) || this.submissions.get(clientId)?.name || '';
    if (!this.settings.anonymous) return name;
    if (this.#revealed && this.tournament?.champion === clientId) return name;
    return `작품 ${this.tournament ? entryNumber(this.tournament, clientId) : 0}`;
  }

  /** 학생 한 명에게 보낼 진행 화면(글자 정보 + 작은 사진 표식, 학생 투표면 투표 상태) */
  studentView(clientId) {
    const v = this.view;
    if (!v) return null;
    const t = this.tournament;
    const entry = id => ({ label: this.labelOf(id), mine: id === clientId, thumb: this.#thumbKey(id) });
    const inTournament = t.entries.includes(clientId);
    const myStatus = !inTournament ? 'none'
      : t.champion === clientId ? 'champion'
      : eliminatedIds(t).has(clientId) ? 'out' : 'alive';
    const base = { kind: v.kind, myStatus };
    if (v.kind === 'match') {
      const out = { ...base, roundName: v.roundName, matchIndex: v.matchIndex, matchCount: v.matchCount, a: entry(v.a), b: entry(v.b) };
      if (v.vote) {
        const vote = this.#vote;
        out.vote = {
          key: v.vote.key,
          state: v.vote.state,
          endsIn: v.vote.remainingMs,
          seconds: v.vote.seconds,
          canVote: vote.voters.has(clientId),
          myChoice: vote.votes.get(clientId) ?? null,
          voted: v.vote.voted,
          total: v.vote.total,
          interrupted: v.vote.interrupted,
          result: v.vote.result, // 마감 전에는 null(선생님 표도 따로 알리지 않음)
        };
      }
      return out;
    }
    if (v.kind === 'bye') return { ...base, roundName: v.roundName, bye: entry(v.bye) };
    return { ...base, champion: entry(v.champion), revealed: this.#revealed || !this.settings.anonymous };
  }

  #makeTournament() {
    const ids = this.submissions.list().map(i => i.clientId);
    this.tournament = createTournament(ids, { mode: this.settings.mode, rng: this.#rng });
    this.#finishLogged = false;
    this.#prepareThumbs();
  }

  /** 학생 이름(작품에 표시할 이름은 접속 이름을 따라감) */
  nameOf(clientId) {
    return this.#host.students.find(s => s.clientId === clientId)?.name ?? '';
  }

  get ended() { return this.#ended; }

  /** 방 닫기: 학생 연결을 끊고, 받은 작품·작은 사진·진행 기록을 메모리에서 지움 */
  end() {
    if (this.#ended) return;
    this.#ended = true;
    this.#clearVoteTimer();
    this.#vote = null;
    this.#host.close();
    this.#playing = false;
    this.tournament = null;
    this.#undo = null;
    this.#revealed = false;
    this.#ackedByes.clear();
    this.#thumbs.clear();
    this.#tokens.clear();
    this.#sentThumbs.clear();
    this.submissions.clear();
  }
}
