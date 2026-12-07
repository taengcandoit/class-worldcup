// 우리 반 월드컵 — 교사 화면 뒤에서 도는 진행 로직
// (화면 코드는 이 세션의 상태를 그리기만 함 → 로직은 테스트로 검사 가능)

import { Emitter } from './net.mjs';
import { C2H, H2C, PHOTO_REJECT, PHOTO_INVALID_REASONS } from './protocol.mjs';
import { Submissions } from './submissions.mjs';

/**
 * 이벤트
 *  - 'change' ()  학생 목록·제출 작품·단계가 바뀜 → 화면 다시 그리기
 *  - 'error'  (NetError)
 */
export class TeacherSession extends Emitter {
  #host;
  #now;
  submissions = new Submissions();

  constructor({ host, now = () => Date.now() }) {
    super();
    this.#host = host;
    this.#now = now;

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

  /** 제출 다시 받기 */
  reopenSubmissions() {
    this.submissions.reopen();
    this.#syncAll();
    this.emit('change');
  }

  /** 작품 삭제 → 그 학생은 다시 낼 수 있음 */
  removeSubmission(clientId) {
    if (!this.submissions.remove(clientId)) return false;
    this.#sync(clientId);
    this.emit('change');
    return true;
  }

  /** 학생 이름(작품에 표시할 이름은 접속 이름을 따라감) */
  nameOf(clientId) {
    return this.#host.students.find(s => s.clientId === clientId)?.name ?? '';
  }

  end() { this.#host.close(); }
}
