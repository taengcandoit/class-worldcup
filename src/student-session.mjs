// 우리 반 월드컵 — 학생 화면 뒤에서 도는 로직
// (화면 코드는 state를 그리기만 함)

import { Emitter, ERROR_MESSAGES } from './net.mjs';
import { C2H, H2C, PHASES, PHOTO_REJECT, PHOTO_MIMES, THUMB_MAX_BYTES, THUMB_KEY_RE } from './protocol.mjs';

const realTimers = { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: id => clearTimeout(id) };

export const UPLOAD_MESSAGES = Object.freeze({
  [PHOTO_REJECT.CLOSED]: '제출이 마감됐어요.',
  [PHOTO_REJECT.INVALID]: '이 사진은 보낼 수 없어요. 다른 사진을 골라 주세요.',
  timeout: '사진을 보내지 못했어요. 다시 보내기를 눌러 주세요.',
  disconnected: '연결이 끊겨서 사진을 보내지 못했어요. 연결되면 다시 보내 주세요.',
  offline: '선생님 컴퓨터와 연결되어 있지 않아요.',
  removed: '선생님이 작품을 지웠어요. 다른 사진으로 다시 올려 주세요.',
  removedClosed: '선생님이 작품을 지웠어요.',
});

/**
 * state
 *  - connection : Client.status (idle·connecting·online·reconnecting·offline·closed·replaced)
 *  - name       : 참여 이름(겹치면 교사가 바꾼 이름)
 *  - phase      : null(아직 모름) | 'submit' | 'closed' | 'play' | 'done'
 *  - submitted  : 교사가 내 작품을 가지고 있는지(교사 기준 사실)
 *  - upload     : 'idle' | 'sending' | 'sent' | 'error'
 *  - uploadError: 오류 문구
 *  - notice     : 선생님 쪽에서 생긴 일 안내(예: 작품 삭제) | null
 *  - play       : 토너먼트 진행 화면 | null — phase가 play·done일 때
 *                 (투표 경기면 play.vote.deadline = 이 기기 시계 기준 마감 시각)
 *  - myVote     : 방금 보낸 투표 { key, choice } | null (선생님 확인 전에도 바로 표시하려고)
 *  - thumbs     : 받은 작은 사진 수(바뀌면 화면 다시 그리기용)
 *
 * 이벤트 'change' (state)
 */
export class StudentSession extends Emitter {
  #client;
  #timers;
  #uploadTimeoutMs;
  #uploadTimer = null;
  #lastPhoto = null;
  #now;
  #thumbs = new Map(); // key → { mime, data }
  state = { connection: 'idle', name: null, phase: null, submitted: false, upload: 'idle', uploadError: null, notice: null, play: null, myVote: null, thumbs: 0 };

  constructor({ client, timers = realTimers, uploadTimeoutMs = 30000, now = () => Date.now() }) {
    super();
    this.#client = client;
    this.#timers = timers;
    this.#uploadTimeoutMs = uploadTimeoutMs;
    this.#now = now;

    client.on('status', status => {
      const patch = { connection: status };
      // 보내는 중에 연결이 끊기면 실패로 표시(다시 보내기 가능)
      if (status !== 'online' && this.state.upload === 'sending') {
        this.#clearUploadTimer();
        Object.assign(patch, { upload: 'error', uploadError: UPLOAD_MESSAGES.disconnected });
      }
      // 선생님이 방을 닫으면 받은 작은 사진과 다시 보낼 사진을 메모리에서 지움
      if (status === 'closed') {
        this.#thumbs.clear();
        this.#lastPhoto = null;
        Object.assign(patch, { play: null, myVote: null, thumbs: 0 });
      }
      this.#set(patch);
    });
    client.on('welcome', info => this.#set({ name: info.name }));
    client.on('message', msg => this.#onMessage(msg));
  }

  #set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('change', this.state);
  }

  /** 참여 → 실패하면 { ok:false, message } */
  async join(code, name) {
    try {
      const info = await this.#client.join(code, name);
      this.#set({ name: info.name });
      return { ok: true };
    } catch (e) {
      return { ok: false, code: e.code, message: ERROR_MESSAGES[e.code] ?? '참여하지 못했어요. 다시 시도해 주세요.' };
    }
  }

  get canUpload() {
    return this.state.connection === 'online' && this.state.phase === PHASES.SUBMIT && this.state.upload !== 'sending';
  }

  /** 압축된 사진 보내기 */
  sendPhoto({ mime, data }) {
    if (this.state.upload === 'sending') return false;
    // 지금 못 보내도(연결 끊김·마감) 나중에 '다시 보내기'로 보낼 수 있게 기억
    this.#lastPhoto = { mime, data };
    if (this.state.connection !== 'online') {
      this.#set({ upload: 'error', uploadError: UPLOAD_MESSAGES.offline });
      return false;
    }
    if (this.state.phase !== PHASES.SUBMIT) {
      this.#set({ upload: 'error', uploadError: UPLOAD_MESSAGES[PHOTO_REJECT.CLOSED] });
      return false;
    }
    if (!this.#client.send({ type: C2H.PHOTO, mime, data })) {
      this.#set({ upload: 'error', uploadError: UPLOAD_MESSAGES.offline });
      return false;
    }
    this.#set({ upload: 'sending', uploadError: null, notice: null });
    this.#uploadTimer = this.#timers.setTimeout(() => {
      this.#uploadTimer = null;
      if (this.state.upload === 'sending') this.#set({ upload: 'error', uploadError: UPLOAD_MESSAGES.timeout });
    }, this.#uploadTimeoutMs);
    return true;
  }

  /** 마지막으로 고른 사진 다시 보내기 */
  retry() {
    return this.#lastPhoto ? this.sendPhoto(this.#lastPhoto) : false;
  }

  get hasPhotoToRetry() { return this.#lastPhoto !== null; }

  /** 받은 작은 사진 { mime, data } | null */
  getThumb(key) {
    return (typeof key === 'string' && this.#thumbs.get(key)) || null;
  }

  /** 지금 경기에서 내가 고른 쪽('a'|'b'|null) — 방금 누른 것도 바로 반영 */
  get myChoice() {
    const vote = this.state.play?.vote;
    if (!vote) return null;
    const mine = this.state.myVote;
    return mine && mine.key === vote.key ? mine.choice : vote.myChoice ?? null;
  }

  get canVote() {
    const vote = this.state.play?.vote;
    return this.state.connection === 'online' && this.state.play?.kind === 'match'
      && vote?.state === 'open' && vote.canVote === true;
  }

  /** 투표 보내기(마감 전에는 바꿀 수 있음) */
  vote(choice) {
    if (!this.canVote || (choice !== 'a' && choice !== 'b')) return false;
    const key = this.state.play.vote.key;
    if (!this.#client.send({ type: C2H.VOTE, matchKey: key, choice })) return false;
    this.#set({ myVote: { key, choice } });
    return true;
  }

  #clearUploadTimer() {
    if (this.#uploadTimer !== null) { this.#timers.clearTimeout(this.#uploadTimer); this.#uploadTimer = null; }
  }

  #onMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === H2C.SYNC) {
      const phase = Object.values(PHASES).includes(msg.phase) ? msg.phase : this.state.phase;
      const submitted = msg.submitted === true;
      const patch = { phase, submitted };
      // 냈던 작품이 사라짐 = 선생님이 지움(보내는 중이 아닐 때만)
      if (this.state.submitted && !submitted && this.state.upload !== 'sending') {
        Object.assign(patch, {
          notice: phase === PHASES.SUBMIT ? UPLOAD_MESSAGES.removed : UPLOAD_MESSAGES.removedClosed,
          upload: 'idle', uploadError: null,
        });
      }
      if (submitted) patch.notice = null;
      if (phase !== PHASES.PLAY && phase !== PHASES.DONE) patch.play = null;
      this.#set(patch);
      return;
    }
    if (msg.type === H2C.PLAY) {
      const v = msg.view;
      const ok = v && typeof v === 'object' && ['match', 'bye', 'champion'].includes(v.kind);
      let play = ok ? v : null;
      if (play?.vote && typeof play.vote === 'object') {
        const endsIn = Number.isFinite(play.vote.endsIn) ? Math.max(0, play.vote.endsIn) : 0;
        play = { ...play, vote: { ...play.vote, deadline: this.#now() + endsIn } };
      }
      const patch = { play };
      if (this.state.myVote && play?.vote?.key !== this.state.myVote.key) patch.myVote = null;
      this.#set(patch);
      return;
    }
    if (msg.type === H2C.THUMB) {
      const { key, mime } = msg;
      const data = ArrayBuffer.isView(msg.data)
        ? msg.data.buffer.slice(msg.data.byteOffset, msg.data.byteOffset + msg.data.byteLength) : msg.data;
      if (typeof key !== 'string' || !THUMB_KEY_RE.test(key) || !PHOTO_MIMES.includes(mime)) return;
      if (!(data instanceof ArrayBuffer) || data.byteLength === 0 || data.byteLength > THUMB_MAX_BYTES) return;
      if (this.#thumbs.size >= 200) this.#thumbs.delete(this.#thumbs.keys().next().value); // 너무 많이 쌓이지 않게
      this.#thumbs.set(key, { mime, data });
      this.#set({ thumbs: this.#thumbs.size });
      return;
    }
    if (msg.type === H2C.PHOTO_RESULT) {
      if (this.state.upload !== 'sending') return;
      this.#clearUploadTimer();
      if (msg.ok === true) {
        this.#lastPhoto = null;
        this.#set({ upload: 'sent', uploadError: null });
      } else {
        // 형식·크기 문제면 같은 사진을 다시 보내도 소용없으므로 다시 보내기 대상에서 뺌
        if (msg.reason === PHOTO_REJECT.INVALID) this.#lastPhoto = null;
        this.#set({ upload: 'error', uploadError: UPLOAD_MESSAGES[msg.reason] ?? UPLOAD_MESSAGES.timeout });
      }
    }
  }

  leave() {
    this.#clearUploadTimer();
    this.#client.leave();
  }
}
