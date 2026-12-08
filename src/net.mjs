// 우리 반 월드컵 — P2P 통신 계층
//
// Host  : 교사 브라우저(방장). 방 코드 생성, 학생 목록, 연결 확인(하트비트)
// Client: 학생 브라우저. 참여, 끊기면 자동 재접속(같은 학생으로 인식)
//
// PeerJS의 Peer 클래스와 타이머를 바깥에서 넣어 주게 되어 있어서,
// 테스트에서는 가짜 네트워크·가짜 시계로 끊김·재접속 상황을 재현할 수 있습니다.

import {
  PEER_PREFIX, C2H, H2C, isValidCode, isValidClientId, normalizeName, uniqueName,
  validateClientMessage, makeClientId,
} from './protocol.mjs';

export const DEFAULT_PEER_OPTIONS = Object.freeze({
  config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] },
});

const realTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: id => clearTimeout(id),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: id => clearInterval(id),
  now: () => Date.now(),
};

/** 오류 종류(code)를 담는 Error */
export class NetError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.code = code;
  }
}

/** 이유별 학생 안내 문구 */
export const ERROR_MESSAGES = Object.freeze({
  'bad-input': '참여 코드 4자리와 이름을 확인해 주세요.',
  'bad-code': '방을 찾을 수 없어요. 참여 코드를 다시 확인해 주세요.',
  'server': '연결 서버에 접속할 수 없어요. 인터넷 연결을 확인해 주세요.',
  'p2p-timeout': '선생님 컴퓨터와 연결되지 않아요. 잠시 후 다시 시도해 주세요.',
  'closed': '선생님이 방을 닫았어요.',
  'replaced': '다른 창에서 참여해서 이 창은 연결을 끊었어요.',
  'offline': '연결이 끊겼어요. 다시 참여하기를 눌러 주세요.',
});

export class Emitter {
  #handlers = new Map();
  on(event, fn) {
    if (!this.#handlers.has(event)) this.#handlers.set(event, new Set());
    this.#handlers.get(event).add(fn);
    return () => this.off(event, fn);
  }
  off(event, fn) { this.#handlers.get(event)?.delete(fn); }
  emit(event, ...args) {
    for (const fn of [...(this.#handlers.get(event) ?? [])]) {
      // 화면 코드의 오류가 통신까지 멈추지 않게 막음
      try { fn(...args); } catch (e) { console.error(`[${event}] 처리 중 오류`, e); }
    }
  }
}

// 연결 상태가 애매할 때 send가 예외를 던져도 전체가 멈추지 않게
function safeSend(conn, msg) {
  try { conn.send(msg); return true; } catch { return false; }
}

function randomCode() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

// ───────────────────────────── 교사(방장) ─────────────────────────────

/**
 * 이벤트
 *  - 'student-join'   (student)              새 학생 참여
 *  - 'student-update' (student)              재접속·끊김 등 상태 변화(student.online)
 *  - 'message'        (student, msg)         검사를 통과한 학생 메시지(hello·pong 제외)
 *  - 'invalid'        (reason, student|null) 잘못된 메시지를 버림
 *  - 'error'          (NetError)
 */
export class Host extends Emitter {
  #peer = null;
  #timers;
  #opts;
  #clients = new Map();      // clientId → 학생 정보
  #connOwner = new Map();    // conn → clientId
  #pending = new Map();      // conn → 인사(hello) 대기 타이머
  #heartbeat = null;
  #reconnectTimer = null;
  #closed = false;
  code = null;

  constructor({
    PeerClass, peerOptions = DEFAULT_PEER_OPTIONS, timers = realTimers, codeFn = randomCode,
    heartbeatMs = 5000, timeoutMs = 15000, helloTimeoutMs = 5000, openTimeoutMs = 10000, maxCodeTries = 5,
  } = {}) {
    super();
    if (!PeerClass) throw new Error('PeerClass가 필요해요.');
    this.#timers = timers;
    this.#opts = { PeerClass, peerOptions, codeFn, heartbeatMs, timeoutMs, helloTimeoutMs, openTimeoutMs, maxCodeTries };
  }

  /**
   * 방 만들기 → 참여 코드(4자리)
   * @param {{ code?: string, retries?: number, retryMs?: number }} [opts]
   *   code: 이 코드로 다시 열기(교사 새로고침 복구). 연결 서버가 옛 연결을 아직 붙잡고 있으면
   *   retryMs 간격으로 retries번 더 시도하고, 그래도 안 되면 새 코드로 열기
   */
  async start({ code: preferred = null, retries = 10, retryMs = 2000 } = {}) {
    if (this.#peer) throw new Error('이미 방이 열려 있어요.');
    if (isValidCode(preferred)) {
      for (let i = 0; i <= retries; i++) {
        if (await this.#tryOpen(preferred) !== 'taken') return this.#opened(preferred);
        if (i < retries) await new Promise(r => this.#timers.setTimeout(r, retryMs));
      }
    }
    const { maxCodeTries } = this.#opts;
    for (let i = 0; i < maxCodeTries; i++) {
      const code = this.#opts.codeFn();
      const result = await this.#tryOpen(code);
      if (result === 'taken') continue;
      return this.#opened(code);
    }
    throw new NetError('server', '쓸 수 있는 참여 코드를 찾지 못했어요.');
  }

  #opened(code) {
    this.code = code;
    this.#heartbeat = this.#timers.setInterval(() => this.#beat(), this.#opts.heartbeatMs);
    return code;
  }

  /**
   * 저장해 둔 학생 명단 되살리기(교사 새로고침 복구) — 방을 열기 전에 부름
   * 학생들이 다시 연결되면 같은 학생·같은 이름으로 인식됨(김민수/김민수(2)가 뒤바뀌지 않게)
   */
  restoreStudents(list) {
    const now = this.#timers.now();
    for (const s of Array.isArray(list) ? list : []) {
      if (!isValidClientId(s?.clientId) || this.#clients.has(s.clientId)) continue;
      const name = typeof s.name === 'string' ? s.name.trim().slice(0, 20) : '';
      if (!name) continue;
      this.#clients.set(s.clientId, { clientId: s.clientId, name, conn: null, online: false, joinedAt: Number.isFinite(s.joinedAt) ? s.joinedAt : now, lastSeen: now });
    }
  }

  #tryOpen(code) {
    const { PeerClass, peerOptions, openTimeoutMs } = this.#opts;
    return new Promise((resolve, reject) => {
      const peer = new PeerClass(PEER_PREFIX + code, peerOptions);
      let settled = false;
      const timer = this.#timers.setTimeout(() => {
        if (settled) return;
        settled = true; peer.destroy();
        reject(new NetError('server', '연결 서버가 응답하지 않아요.'));
      }, openTimeoutMs);

      peer.on('open', () => {
        if (settled) return;
        settled = true; this.#timers.clearTimeout(timer);
        this.#attach(peer);
        resolve('ok');
      });
      peer.on('error', err => {
        if (!settled) {
          settled = true; this.#timers.clearTimeout(timer); peer.destroy();
          if (err?.type === 'unavailable-id') resolve('taken');
          else reject(new NetError('server', err?.message));
          return;
        }
        if (this.#peer === peer) this.emit('error', new NetError(err?.type ?? 'unknown', err?.message));
      });
    });
  }

  #attach(peer) {
    this.#peer = peer;
    peer.on('connection', conn => this.#onConnection(conn));
    // 연결 서버와만 끊긴 경우: 이미 연결된 학생은 그대로, 새 참여를 위해 다시 접속
    peer.on('disconnected', () => {
      if (this.#closed || this.#reconnectTimer !== null) return;
      this.#reconnectTimer = this.#timers.setTimeout(() => {
        this.#reconnectTimer = null;
        if (!this.#closed && !peer.destroyed) peer.reconnect();
      }, 2000);
    });
  }

  #onConnection(conn) {
    if (this.#closed) { conn.close(); return; }
    const timer = this.#timers.setTimeout(() => {
      if (this.#pending.has(conn)) { this.#pending.delete(conn); conn.close(); }
    }, this.#opts.helloTimeoutMs);
    this.#pending.set(conn, timer);

    conn.on('data', data => this.#onData(conn, data));
    conn.on('close', () => this.#onConnClosed(conn));
    conn.on('error', () => this.#onConnClosed(conn));
  }

  #onData(conn, data) {
    if (this.#closed) return;
    const ownerId = this.#connOwner.get(conn);
    const student = ownerId ? this.#clients.get(ownerId) : null;
    const checked = validateClientMessage(data);
    if (!checked.ok) { this.emit('invalid', checked.reason, student ? this.#public(student) : null); return; }
    const msg = checked.msg;

    if (!student) {
      // 인사 전에는 hello만 받음
      if (msg.type !== C2H.HELLO) { this.emit('invalid', 'before-hello', null); return; }
      if (!this.#pending.has(conn)) return; // 이미 시간 초과로 닫힌 연결
      this.#timers.clearTimeout(this.#pending.get(conn));
      this.#pending.delete(conn);
      this.#bind(conn, msg);
      return;
    }
    if (student.conn !== conn) return; // 새 연결로 바뀐 옛 연결

    student.lastSeen = this.#timers.now();
    if (msg.type === C2H.PONG) return;
    if (msg.type === C2H.HELLO) { this.emit('invalid', 'duplicate-hello', this.#public(student)); return; }
    this.emit('message', this.#public(student), msg);
  }

  #bind(conn, hello) {
    const now = this.#timers.now();
    let student = this.#clients.get(hello.clientId);
    const isNew = !student;

    if (isNew) {
      const taken = new Set([...this.#clients.values()].map(s => s.name));
      student = { clientId: hello.clientId, name: uniqueName(hello.name, taken), conn: null, online: false, joinedAt: now, lastSeen: now };
      this.#clients.set(student.clientId, student);
    } else if (student.conn && student.conn !== conn) {
      // 같은 학생이 새 연결로 들어옴(새로고침·다른 창) → 옛 창에 알리고 정리
      // (알리지 않으면 옛 창이 재접속하면서 두 창이 서로 연결을 빼앗음)
      const old = student.conn;
      this.#connOwner.delete(old);
      safeSend(old, { type: H2C.REPLACED });
      this.#timers.setTimeout(() => old.close(), 300);
    }

    student.conn = conn;
    student.online = true;
    student.lastSeen = now;
    this.#connOwner.set(conn, student.clientId);
    safeSend(conn, { type: H2C.WELCOME, clientId: student.clientId, name: student.name });
    this.emit(isNew ? 'student-join' : 'student-update', this.#public(student));
  }

  #onConnClosed(conn) {
    if (this.#pending.has(conn)) {
      this.#timers.clearTimeout(this.#pending.get(conn));
      this.#pending.delete(conn);
      return;
    }
    const id = this.#connOwner.get(conn);
    if (!id) return;
    this.#connOwner.delete(conn);
    const student = this.#clients.get(id);
    if (student && student.conn === conn) this.#markOffline(student);
  }

  #markOffline(student) {
    if (!student.online) return;
    student.online = false;
    student.conn = null;
    if (!this.#closed) this.emit('student-update', this.#public(student));
  }

  #beat() {
    if (this.#closed) return;
    const now = this.#timers.now();
    for (const student of this.#clients.values()) {
      if (!student.online || !student.conn) continue;
      if (now - student.lastSeen > this.#opts.timeoutMs) {
        // 응답 없는 연결(와이파이 끊김 등) → 끊긴 것으로 처리
        const conn = student.conn;
        this.#connOwner.delete(conn);
        this.#markOffline(student);
        conn.close();
      } else {
        safeSend(student.conn, { type: H2C.PING, t: now });
      }
    }
  }

  #public(s) {
    return { clientId: s.clientId, name: s.name, online: s.online, joinedAt: s.joinedAt };
  }

  /** 학생 목록(참여 순) */
  get students() {
    return [...this.#clients.values()].map(s => this.#public(s));
  }

  get onlineCount() {
    return [...this.#clients.values()].filter(s => s.online).length;
  }

  /** 한 학생에게 보내기 → 보냈으면 true */
  send(clientId, msg) {
    const s = this.#clients.get(clientId);
    if (this.#closed || !s?.online || !s.conn) return false;
    return safeSend(s.conn, msg);
  }

  /** 연결된 학생 모두에게 보내기 → 보낸 수 */
  broadcast(msg) {
    let n = 0;
    for (const s of this.#clients.values()) if (this.send(s.clientId, msg)) n++;
    return n;
  }

  /** 방 닫기: 학생들에게 알리고 연결 정리 */
  close() {
    if (this.#closed) return;
    this.broadcast({ type: H2C.CLOSED });
    this.#closed = true;
    if (this.#heartbeat !== null) this.#timers.clearInterval(this.#heartbeat);
    if (this.#reconnectTimer !== null) this.#timers.clearTimeout(this.#reconnectTimer);
    for (const [conn, timer] of this.#pending) { this.#timers.clearTimeout(timer); conn.close(); }
    this.#pending.clear();
    // 학생에게 '방 종료' 메시지가 도착할 시간을 조금 준 뒤 정리
    const peer = this.#peer;
    this.#timers.setTimeout(() => peer?.destroy(), 500);
  }
}

// ───────────────────────────── 학생 ─────────────────────────────

const STORAGE_KEY = 'class-wc-client-id';

function defaultStorage() {
  try {
    const s = globalThis.localStorage;
    s.setItem('__t', '1'); s.removeItem('__t');
    return s;
  } catch {
    const mem = new Map();
    return { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k) };
  }
}

/**
 * 상태(status): idle → connecting → online ⇄ reconnecting → offline | closed | replaced
 *   offline  : 재접속을 여러 번 실패함(다시 참여하기 버튼 필요)
 *   closed   : 교사가 방을 닫음
 *   replaced : 같은 기기의 다른 창에서 참여해서 이 창은 연결을 끊음
 * 이벤트
 *  - 'status'  (status)
 *  - 'message' (msg)       교사가 보낸 메시지(ping·welcome·closed 제외)
 *  - 'welcome' ({ clientId, name })  참여·재접속 확인
 */
export class Client extends Emitter {
  #peer = null;
  #conn = null;
  #timers;
  #opts;
  #code = null;
  #name = null;
  #lastSeen = 0;
  #watchdog = null;
  #retryTimer = null;
  #retries = 0;
  #attempt = null; // 진행 중인 연결 시도 { resolve, reject, timer }
  status = 'idle';
  clientId;
  name = null;

  constructor({
    PeerClass, peerOptions = DEFAULT_PEER_OPTIONS, timers = realTimers, storage = defaultStorage(),
    connectTimeoutMs = 15000, timeoutMs = 15000, retryMs = 3000, maxRetries = 20, openTimeoutMs = 10000,
  } = {}) {
    super();
    if (!PeerClass) throw new Error('PeerClass가 필요해요.');
    this.#timers = timers;
    this.#opts = { PeerClass, peerOptions, connectTimeoutMs, timeoutMs, retryMs, maxRetries, openTimeoutMs };
    let id = null;
    try { id = storage.getItem(STORAGE_KEY); } catch { /* 저장소 사용 불가 */ }
    if (!isValidClientId(id)) {
      id = makeClientId();
      try { storage.setItem(STORAGE_KEY, id); } catch { /* 저장 못 해도 이번 접속은 진행 */ }
    }
    this.clientId = id;
  }

  #setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.emit('status', s);
  }

  /** 방 참여 → { clientId, name } (이름이 겹치면 교사가 바꾼 이름) */
  async join(code, name) {
    if (!['idle', 'offline', 'closed', 'replaced'].includes(this.status)) throw new Error('이미 참여 중이에요.');
    code = String(code ?? '').trim();
    const clean = normalizeName(name);
    if (!isValidCode(code) || !clean) throw new NetError('bad-input');
    this.#code = code;
    this.#name = clean;
    this.#retries = 0;
    this.#setStatus('connecting');

    try {
      if (!this.#peer || this.#peer.destroyed) await this.#openPeer();
      const welcome = await this.#connect();
      this.#watchdog = this.#timers.setInterval(() => this.#checkAlive(), 1000);
      return welcome;
    } catch (e) {
      this.#cleanup();
      this.#setStatus('idle');
      throw e;
    }
  }

  #openPeer() {
    const { PeerClass, peerOptions, openTimeoutMs } = this.#opts;
    return new Promise((resolve, reject) => {
      const peer = new PeerClass(undefined, peerOptions);
      this.#peer = peer;
      let settled = false;
      const timer = this.#timers.setTimeout(() => {
        if (!settled) { settled = true; reject(new NetError('server')); }
      }, openTimeoutMs);
      peer.on('open', () => {
        if (settled) return;
        settled = true; this.#timers.clearTimeout(timer); resolve();
      });
      peer.on('error', err => {
        if (!settled) { settled = true; this.#timers.clearTimeout(timer); reject(new NetError('server', err?.message)); return; }
        // 연결 시도 중 '방 없음'
        if (err?.type === 'peer-unavailable') this.#failAttempt(new NetError('bad-code'));
      });
      peer.on('disconnected', () => {
        if (this.status !== 'closed' && this.status !== 'replaced' && !peer.destroyed) this.#timers.setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 2000);
      });
    });
  }

  /** 교사 컴퓨터와 연결 + 인사 → welcome 받으면 성공 */
  #connect() {
    return new Promise((resolve, reject) => {
      const conn = this.#peer.connect(PEER_PREFIX + this.#code, { reliable: true });
      this.#conn = conn;
      const timer = this.#timers.setTimeout(() => this.#failAttempt(new NetError('p2p-timeout')), this.#opts.connectTimeoutMs);
      this.#attempt = { resolve, reject, timer, conn };

      conn.on('open', () => {
        if (this.#conn !== conn) return;
        safeSend(conn, { type: C2H.HELLO, clientId: this.clientId, name: this.#name });
      });
      conn.on('data', data => this.#onData(conn, data));
      conn.on('close', () => this.#onConnClosed(conn));
      conn.on('error', () => this.#onConnClosed(conn));
    });
  }

  #failAttempt(err) {
    const a = this.#attempt;
    if (!a) return;
    this.#attempt = null;
    this.#timers.clearTimeout(a.timer);
    if (this.#conn === a.conn) { this.#conn = null; a.conn.close(); }
    a.reject(err);
  }

  #onData(conn, data) {
    if (conn !== this.#conn || !data || typeof data !== 'object') return;
    this.#lastSeen = this.#timers.now();

    switch (data.type) {
      case H2C.WELCOME: {
        const a = this.#attempt;
        if (!a) return;
        this.#attempt = null;
        this.#timers.clearTimeout(a.timer);
        this.name = typeof data.name === 'string' ? data.name : this.#name;
        this.#retries = 0;
        this.#setStatus('online');
        const info = { clientId: this.clientId, name: this.name };
        this.emit('welcome', info);
        a.resolve(info);
        return;
      }
      case H2C.PING:
        safeSend(conn, { type: C2H.PONG, t: data.t });
        return;
      case H2C.CLOSED:
        this.#cleanup();
        this.#setStatus('closed');
        return;
      case H2C.REPLACED:
        this.#cleanup();
        this.#setStatus('replaced');
        return;
      default:
        if (this.status === 'online') this.emit('message', data);
    }
  }

  #onConnClosed(conn) {
    if (conn !== this.#conn) return;
    this.#conn = null;
    if (this.#attempt) { this.#failAttempt(new NetError('p2p-timeout')); return; }
    if (this.status === 'online') this.#scheduleReconnect();
  }

  #checkAlive() {
    if (this.status !== 'online' || !this.#conn) return;
    if (this.#timers.now() - this.#lastSeen > this.#opts.timeoutMs) {
      const conn = this.#conn;
      this.#conn = null;
      conn.close();
      this.#scheduleReconnect();
    }
  }

  #scheduleReconnect() {
    if (this.#retryTimer !== null || this.status === 'closed' || this.status === 'replaced') return;
    if (this.#retries >= this.#opts.maxRetries) {
      this.#cleanup();
      this.#setStatus('offline');
      return;
    }
    this.#setStatus('reconnecting');
    this.#retries++;
    this.#retryTimer = this.#timers.setTimeout(async () => {
      this.#retryTimer = null;
      if (this.status !== 'reconnecting') return;
      try {
        if (!this.#peer || this.#peer.destroyed) await this.#openPeer();
        await this.#connect();
      } catch (e) {
        if (this.status === 'reconnecting') this.#scheduleReconnect();
      }
    }, this.#opts.retryMs);
  }

  /** 교사에게 보내기 → 보냈으면 true */
  send(msg) {
    if (this.status !== 'online' || !this.#conn) return false;
    return safeSend(this.#conn, msg);
  }

  /** 스스로 나가기 */
  leave() {
    this.#cleanup();
    this.#setStatus('idle');
  }

  #cleanup() {
    if (this.#watchdog !== null) { this.#timers.clearInterval(this.#watchdog); this.#watchdog = null; }
    if (this.#retryTimer !== null) { this.#timers.clearTimeout(this.#retryTimer); this.#retryTimer = null; }
    if (this.#attempt) { this.#timers.clearTimeout(this.#attempt.timer); this.#attempt = null; }
    const conn = this.#conn;
    this.#conn = null;
    conn?.close();
    this.#peer?.destroy();
    this.#peer = null;
  }
}
