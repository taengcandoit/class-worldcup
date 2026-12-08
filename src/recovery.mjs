// 우리 반 월드컵 — 교사 새로고침 복구(#9)
//
// 교사 화면의 상태(학생 명단·제출 작품·대진표·진행 상황)를 교사 브라우저 저장소에 계속 저장해 두고,
// 새로고침하거나 창이 닫혔다 다시 열리면 "이어서 하기"로 되살림.
// - 사진은 작품이 새로 들어오거나 바뀔 때만 다시 씀(투표 때마다 사진을 다시 쓰지 않음)
// - 오래된 기록(12시간)은 쓰지 않음

import { isValidCode } from './protocol.mjs';
import { SAVE_VERSION } from './teacher-session.mjs';

export const RECOVERY_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const META = 'meta';
const PHOTO = 'photo:';

const realTimers = { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: id => clearTimeout(id) };

export class Recovery {
  #store;
  #now;
  #timers;
  #debounceMs;
  #timer = null;
  #pending = null;       // 저장을 기다리는 세션
  #chain = Promise.resolve();
  #saved = new Map();    // clientId → 저장해 둔 사진 버전
  #disabled = false;

  constructor({ store, now = () => Date.now(), timers = realTimers, debounceMs = 400 }) {
    this.#store = store;
    this.#now = now;
    this.#timers = timers;
    this.#debounceMs = debounceMs;
  }

  /**
   * 저장된 기록 불러오기 → { state, photos, savedAt } | null
   * 형식이 맞지 않거나 오래된 기록은 null(지우지는 않음 — 지우기는 clear)
   */
  async load() {
    let meta;
    try { meta = await this.#store.get(META); } catch { return null; }
    if (!meta || typeof meta !== 'object' || meta.state?.v !== SAVE_VERSION) return null;
    if (!Number.isFinite(meta.savedAt) || this.#now() - meta.savedAt > RECOVERY_MAX_AGE_MS || meta.savedAt > this.#now() + 60000) return null;
    if (!isValidCode(meta.state.code)) return null;
    const photos = new Map();
    for (const it of meta.state.submissions?.items ?? []) {
      let p;
      try { p = await this.#store.get(PHOTO + it.clientId); } catch { p = null; }
      if (p && p.version === it.version) {
        photos.set(it.clientId, p);
        this.#saved.set(it.clientId, p.version);
      }
    }
    return { state: meta.state, photos, savedAt: meta.savedAt };
  }

  /** 바뀔 때마다 부름 — 잠깐 모았다가 한 번에 저장 */
  scheduleSave(session) {
    if (this.#disabled) return;
    this.#pending = session;
    if (this.#timer !== null) return;
    this.#timer = this.#timers.setTimeout(() => {
      this.#timer = null;
      const s = this.#pending;
      this.#pending = null;
      if (s) this.saveNow(s);
    }, this.#debounceMs);
  }

  /** 지금 바로 저장(앞선 저장이 끝난 뒤 차례대로) */
  saveNow(session) {
    if (this.#disabled) return this.#chain;
    this.#chain = this.#chain.then(() => this.#write(session)).catch(() => { /* 저장 실패해도 수업은 계속 */ });
    return this.#chain;
  }

  async #write(session) {
    if (this.#disabled) return;
    const state = session.exportState();
    if (!isValidCode(state.code)) return; // 방이 열리기 전에는 저장하지 않음
    const items = session.submissions.list();
    const current = new Set(items.map(i => i.clientId));
    // 새로 들어오거나 바뀐 사진만 씀
    for (const it of items) {
      if (this.#saved.get(it.clientId) === it.version) continue;
      await this.#store.set(PHOTO + it.clientId, { clientId: it.clientId, version: it.version, mime: it.mime, data: it.data });
      this.#saved.set(it.clientId, it.version);
    }
    // 지워진 작품의 사진은 지움
    for (const id of [...this.#saved.keys()]) {
      if (current.has(id)) continue;
      await this.#store.del(PHOTO + id);
      this.#saved.delete(id);
    }
    await this.#store.set(META, { savedAt: this.#now(), state });
  }

  /** 기록 모두 지우기(새로 시작·방 닫기) — 이후 저장도 멈춤(resume()으로 다시 켬) */
  async clear() {
    this.#disabled = true;
    if (this.#timer !== null) { this.#timers.clearTimeout(this.#timer); this.#timer = null; }
    this.#pending = null;
    await this.#chain;
    try { await this.#store.clear(); } catch { /* 무시 */ }
    this.#saved.clear();
  }

  /** 새 방을 열 때 저장 다시 켜기 */
  resume() { this.#disabled = false; }
}
