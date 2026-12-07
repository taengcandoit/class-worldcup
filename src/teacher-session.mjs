// 우리 반 월드컵 — 교사 화면 뒤에서 도는 진행 로직
// (화면 코드는 이 세션의 상태를 그리기만 함 → 로직은 테스트로 검사 가능)

import { Emitter } from './net.mjs';
import { C2H, H2C, PHASES, PHOTO_REJECT, PHOTO_INVALID_REASONS } from './protocol.mjs';
import { Submissions } from './submissions.mjs';
import { createTournament, MODES } from './tournament.mjs';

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
  get stage() { return this.tournament ? STAGES.PREVIEW : STAGES.COLLECT; }
  get canCreateTournament() { return this.submissions.count >= 2; }

  #sync(clientId) {
    this.#host.send(clientId, { type: H2C.SYNC, phase: this.submissions.phase, submitted: this.submissions.has(clientId) });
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

  /** 제출 다시 받기(대진표를 만들어 둔 상태면 대진표는 없앰) */
  reopenSubmissions() {
    this.tournament = null;
    this.submissions.reopen();
    this.#syncAll();
    this.emit('change');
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
    if (!this.tournament) return false;
    this.#makeTournament();
    this.emit('change');
    return true;
  }

  /** 대진표 취소 → 작품 모으기 화면(제출은 마감 상태 유지) */
  cancelTournament() {
    if (!this.tournament) return false;
    this.tournament = null;
    this.emit('change');
    return true;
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
