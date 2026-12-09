// 우리 반 월드컵 — 수업 기록(#11)
//
// 실제 수업에서 "걸린 시간, 끊긴 기기 수"를 선생님이 따로 세지 않아도 되게 자동으로 모아 두고,
// 우승 화면에서 글로 복사해 개선 이슈에 붙여 넣을 수 있게 함.
// 학생 이름은 담지 않음(숫자만).

const pad = n => String(n).padStart(2, '0');
export const clock = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const dateOf = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

/** 걸린 시간 글자: 45초 → "1분 미만", 26분, 1시간 5분 */
export function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '-';
  const min = Math.floor(ms / 60000);
  if (min < 1) return '1분 미만';
  return min < 60 ? `${min}분` : `${Math.floor(min / 60)}시간${min % 60 ? ` ${min % 60}분` : ''}`;
}

export class LessonLog {
  #now;
  openedAt = null;      // 처음 방을 연 시각(새로고침해도 그대로)
  playStartedAt = null; // 처음 토너먼트를 시작한 시각
  finishedAt = null;    // 마지막으로 우승이 정해진 시각
  finishes = 0;         // 우승까지 간 횟수(다시 하기 포함)
  peakOnline = 0;       // 가장 많이 동시에 접속한 학생 수
  disconnects = 0;      // 연결이 끊긴 횟수
  reconnects = 0;       // 끊겼다가 다시 연결된 횟수
  refreshes = 0;        // 선생님 화면 새로고침(이어서 하기) 횟수
  #dropped = new Set(); // 한 번이라도 끊긴 기기
  #wasOffline = new Set();

  constructor({ now = () => Date.now() } = {}) { this.#now = now; }

  get droppedDevices() { return this.#dropped.size; }

  opened() { if (this.openedAt === null) this.openedAt = this.#now(); }

  /** 학생 연결 상태가 바뀜(online: 지금 접속한 학생 수) */
  student(clientId, isOnline, online) {
    if (isOnline) {
      if (this.#wasOffline.delete(clientId)) this.reconnects++;
    } else if (!this.#wasOffline.has(clientId)) {
      this.#wasOffline.add(clientId);
      this.#dropped.add(clientId);
      this.disconnects++;
    }
    this.peakOnline = Math.max(this.peakOnline, online);
  }

  playStarted() { if (this.playStartedAt === null) this.playStartedAt = this.#now(); }

  finished() { this.finishedAt = this.#now(); this.finishes++; }

  /** 선생님 새로고침 뒤 이어서 하기: 학생들은 모두 끊긴 상태에서 다시 들어옴(끊김으로 세지 않음) */
  resumed(clientIds) {
    this.refreshes++;
    for (const id of clientIds) this.#wasOffline.add(id);
  }

  toJSON() {
    return {
      openedAt: this.openedAt, playStartedAt: this.playStartedAt, finishedAt: this.finishedAt, finishes: this.finishes,
      peakOnline: this.peakOnline, disconnects: this.disconnects, reconnects: this.reconnects, refreshes: this.refreshes,
      dropped: [...this.#dropped],
    };
  }

  restore(saved) {
    if (!saved || typeof saved !== 'object') return;
    const num = v => (Number.isFinite(v) ? v : null);
    const cnt = v => (Number.isInteger(v) && v >= 0 ? v : 0);
    this.openedAt = num(saved.openedAt);
    this.playStartedAt = num(saved.playStartedAt);
    this.finishedAt = num(saved.finishedAt);
    for (const k of ['finishes', 'peakOnline', 'disconnects', 'reconnects', 'refreshes']) this[k] = cnt(saved[k]);
    this.#dropped = new Set(Array.isArray(saved.dropped) ? saved.dropped.filter(x => typeof x === 'string') : []);
  }

  /**
   * 개선 이슈에 붙여 넣을 수업 기록
   * @param {{ students: number, works: number, settings: { anonymous, mode, voteSeconds } }} info
   */
  report({ students, works, settings }) {
    const now = this.#now();
    const t0 = this.openedAt ?? now;
    const end = this.finishedAt ?? now;
    const mode = settings?.mode === 'vote' ? `학생 투표(${settings.voteSeconds}초)` : '선생님이 클릭';
    const lines = [
      `[우리 반 월드컵 수업 기록] ${dateOf(t0)}`,
      `- 시각: 방 열기 ${clock(t0)}`
        + (this.playStartedAt !== null ? ` · 진행 시작 ${clock(this.playStartedAt)}` : '')
        + (this.finishedAt !== null ? ` · 우승 ${clock(this.finishedAt)}` : ''),
      `- 걸린 시간: `
        + (this.playStartedAt !== null
          ? `작품 모으기 ${duration(this.playStartedAt - t0)} · 토너먼트 ${duration(end - this.playStartedAt)} · 전체 ${duration(end - t0)}`
          : `전체 ${duration(end - t0)}`)
        + (this.finishes > 1 ? ` (우승까지 ${this.finishes}번 진행)` : ''),
      `- 참여: 학생 ${students}명(최대 동시 접속 ${this.peakOnline}명) · 작품 ${works}개`,
      `- 방식: ${mode} · ${settings?.anonymous ? '익명' : '이름 보이기'}`,
      `- 연결: 끊김 ${this.disconnects}번(기기 ${this.droppedDevices}대) · 다시 연결 ${this.reconnects}번 · 선생님 화면 새로고침 ${this.refreshes}번`,
      `- 사용 기기: (예: 디벗 24대, 크롬북 2대)`,
      `- 학생 의견: `,
      `- 고칠 점: `,
    ];
    return lines.join('\n');
  }
}
