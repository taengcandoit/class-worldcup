// 우리 반 월드컵 — 교사 쪽 제출 작품 관리 (화면·통신과 분리된 순수 코드)
//
// - 학생 1명당 작품 1개: 다시 내면 교체
// - 제출 마감 후에는 받지 않음
// - 사진 데이터는 교사 브라우저 메모리에만 있음

import { PHASES, PHOTO_REJECT } from './protocol.mjs';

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

  close() { this.phase = PHASES.CLOSED; }
  reopen() { this.phase = PHASES.SUBMIT; }
}
