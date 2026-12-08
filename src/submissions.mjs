// 우리 반 월드컵 — 교사 쪽 제출 작품 관리 (화면·통신과 분리된 순수 코드)
//
// - 학생 1명당 작품 1개: 다시 내면 교체
// - 제출 마감 후에는 받지 않음
// - 사진 데이터는 교사 브라우저 안에만 있음(새로고침 복구용으로 브라우저 저장소에도 저장 — recovery.mjs)

import { PHASES, PHOTO_REJECT, PHOTO_MIMES } from './protocol.mjs';

export class Submissions {
  phase = PHASES.SUBMIT;
  #items = new Map(); // clientId → { clientId, name, mime, data, size, submittedAt, version }
  #seq = 0;

  /**
   * 작품 받기
   * @returns {{ ok: true, replaced: boolean, item } | { ok: false, reason: string }}
   */
  submit(student, { mime, data }, now = Date.now()) {
    if (this.phase !== PHASES.SUBMIT) return { ok: false, reason: PHOTO_REJECT.CLOSED };
    const prev = this.#items.get(student.clientId);
    const item = {
      clientId: student.clientId,
      name: student.name,
      mime,
      data,
      size: data.byteLength,
      // 다시 내도 처음 낸 순서는 유지(목록이 뒤섞이지 않게)
      submittedAt: prev ? prev.submittedAt : now,
      updatedAt: now,
      version: ++this.#seq,
    };
    this.#items.set(student.clientId, item);
    return { ok: true, replaced: Boolean(prev), item };
  }

  /** 작품 삭제(교사) → 삭제했으면 true */
  remove(clientId) {
    return this.#items.delete(clientId);
  }

  has(clientId) {
    return this.#items.has(clientId);
  }

  get(clientId) {
    return this.#items.get(clientId) ?? null;
  }

  /** 처음 제출한 순서대로 */
  list() {
    return [...this.#items.values()].sort((a, b) => a.submittedAt - b.submittedAt || a.version - b.version);
  }

  get count() {
    return this.#items.size;
  }

  /** 저장용(사진 데이터 제외) — 교사 새로고침 복구 */
  exportMeta() {
    return {
      phase: this.phase,
      seq: this.#seq,
      items: this.list().map(({ clientId, name, mime, size, submittedAt, updatedAt, version }) =>
        ({ clientId, name, mime, size, submittedAt, updatedAt, version })),
    };
  }

  /**
   * 저장해 둔 목록 + 사진 되살리기. 사진이 없거나 버전이 다른 작품은 버림
   * @param {{ phase, seq, items }} meta
   * @param {Map<string, { version, mime, data }>} photos clientId → 사진
   * @returns {number} 되살린 작품 수
   */
  restore(meta, photos) {
    this.#items.clear();
    this.phase = meta?.phase === PHASES.CLOSED ? PHASES.CLOSED : PHASES.SUBMIT;
    let maxVersion = 0;
    for (const it of Array.isArray(meta?.items) ? meta.items : []) {
      const photo = photos?.get(it?.clientId);
      if (!photo || photo.version !== it.version || !PHOTO_MIMES.includes(photo.mime)) continue;
      if (!(photo.data instanceof ArrayBuffer) || photo.data.byteLength === 0) continue;
      if (!Number.isInteger(it.version) || typeof it.name !== 'string') continue;
      this.#items.set(it.clientId, {
        clientId: it.clientId,
        name: it.name,
        mime: photo.mime,
        data: photo.data,
        size: photo.data.byteLength,
        submittedAt: Number.isFinite(it.submittedAt) ? it.submittedAt : 0,
        updatedAt: Number.isFinite(it.updatedAt) ? it.updatedAt : 0,
        version: it.version,
      });
      maxVersion = Math.max(maxVersion, it.version);
    }
    this.#seq = Math.max(Number.isInteger(meta?.seq) ? meta.seq : 0, maxVersion);
    return this.#items.size;
  }

  /** 모든 작품 지우기(방 닫기) */
  clear() {
    this.#items.clear();
    this.phase = PHASES.CLOSED;
  }

  close() { this.phase = PHASES.CLOSED; }
  reopen() { this.phase = PHASES.SUBMIT; }
}
