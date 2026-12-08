// 우리 반 월드컵 — 교사 화면 뒤에서 도는 진행 로직
// (화면 코드는 이 세션의 상태를 그리기만 함 → 로직은 테스트로 검사 가능)

import { Emitter } from './net.mjs';
import { C2H, H2C, PHASES, PHOTO_REJECT, PHOTO_INVALID_REASONS } from './protocol.mjs';
import { Submissions } from './submissions.mjs';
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

  constructor({ host, now = () => Date.now(), rng = Math.random, settings }) {
    super();
    this.#host = host;
    this.#now = now;
    this.#rng = rng;
    if (settings) this.settings = cleanSettings(settings);

    host.on('student-join', s => { this.#sync(s.clientId); this.emit('change'); });
    host.on('student-update', s => { if (s.online) this.#sync(s.clientId); this.emit('change'); });
    host.on('message', (s, msg) => this.#onMessage(s, msg));
    host.on('invalid', (reason, s) => {
      // 사진이 형식·크기 검사에서 걸리면 학생에게 바로 알려 줌(기다리지 않게)
      if (s && PHOTO_INVALID_REASONS.includes(reason)) {
        this.#host.send(s.clientId, { type: H2C.PHOTO_RESULT, ok: false, reason: PHOTO_REJECT.INVALID });
      }
    });
    host.on('error', e => this.emit('error', e));
  }

  start() { return this.#host.start(); }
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
    if (this.#playing) this.#host.send(clientId, { type: H2C.PLAY, view: this.studentView(clientId) });
  }

  #syncAll() {
    for (const s of this.#host.students) if (s.online) this.#sync(s.clientId);
  }

  #onMessage(student, msg) {
    if (msg.type !== C2H.PHOTO) return; // 투표 등은 이후 단계에서 처리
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
    if (wasPlaying) this.#syncAll();
    this.emit('change');
    return true;
  }

  #resetPlay() {
    this.#playing = false;
    this.#ackedByes = new Set();
    this.#undo = null;
    this.#revealed = false;
  }

  // ───────────── 진행(#7: 선생님 클릭) ─────────────

  /**
   * 진행 시작
   * @returns {{ ok: true } | { ok: false, reason: 'no-tournament' | 'vote-not-ready' }}
   */
  startPlay() {
    if (this.stage !== STAGES.PREVIEW) return { ok: false, reason: 'no-tournament' };
    if (this.settings.mode !== MODES.TEACHER) return { ok: false, reason: 'vote-not-ready' };
    this.#resetPlay();
    this.#playing = true;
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
    return {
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
  }

  /** 부전승 안내 넘기기 */
  ackBye() {
    const v = this.view;
    if (v?.kind !== 'bye') return false;
    this.#ackedByes.add(v.roundNumber);
    this.#syncAll();
    this.emit('change');
    return true;
  }

  /** 선생님이 고르기: side = 'a'(왼쪽) | 'b'(오른쪽) */
  pick(side) {
    const v = this.view;
    if (v?.kind !== 'match' || (side !== 'a' && side !== 'b')) return false;
    this.#undo = { t: JSON.stringify(this.tournament), acked: [...this.#ackedByes] };
    recordResult(this.tournament, v[side]);
    this.#syncAll();
    this.emit('change');
    return true;
  }

  /** 직전 경기 되돌리기(한 번만, 다시 고르면 또 한 번) */
  undo() {
    if (!this.canUndo) return false;
    const snap = this.#undo;
    this.#undo = null;
    this.tournament = restoreTournament(snap.t, { rng: this.#rng });
    this.#ackedByes = new Set(snap.acked);
    this.#revealed = false;
    this.#syncAll();
    this.emit('change');
    return true;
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

  /** 학생 한 명에게 보낼 진행 화면(사진 없이 글자만) */
  studentView(clientId) {
    const v = this.view;
    if (!v) return null;
    const t = this.tournament;
    const entry = id => ({ label: this.labelOf(id), mine: id === clientId });
    const inTournament = t.entries.includes(clientId);
    const myStatus = !inTournament ? 'none'
      : t.champion === clientId ? 'champion'
      : eliminatedIds(t).has(clientId) ? 'out' : 'alive';
    const base = { kind: v.kind, myStatus };
    if (v.kind === 'match') return { ...base, roundName: v.roundName, matchIndex: v.matchIndex, matchCount: v.matchCount, a: entry(v.a), b: entry(v.b) };
    if (v.kind === 'bye') return { ...base, roundName: v.roundName, bye: entry(v.bye) };
    return { ...base, champion: entry(v.champion), revealed: this.#revealed || !this.settings.anonymous };
  }

  #makeTournament() {
    const ids = this.submissions.list().map(i => i.clientId);
    this.tournament = createTournament(ids, { mode: this.settings.mode, rng: this.#rng });
  }

  /** 학생 이름(작품에 표시할 이름은 접속 이름을 따라감) */
  nameOf(clientId) {
    return this.#host.students.find(s => s.clientId === clientId)?.name ?? '';
  }

  end() { this.#host.close(); }
}
