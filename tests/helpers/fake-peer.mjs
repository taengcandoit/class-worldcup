// 테스트용 가짜 PeerJS 네트워크와 가짜 시계
// 실제 인터넷 없이 접속·끊김·조용한 끊김(와이파이 끊김)·서버 장애·P2P 차단을 재현합니다.

const tick = () => new Promise(r => setImmediate(r));

export class FakeClock {
  #now = 0;
  #seq = 0;
  #timers = new Map(); // id → { at, fn, every }

  now = () => this.#now;
  setTimeout = (fn, ms) => this.#add(fn, ms, null);
  setInterval = (fn, ms) => this.#add(fn, ms, ms);
  clearTimeout = id => { this.#timers.delete(id); };
  clearInterval = id => { this.#timers.delete(id); };

  #add(fn, ms, every) {
    const id = ++this.#seq;
    this.#timers.set(id, { at: this.#now + Math.max(0, ms), fn, every });
    return id;
  }

  /** 대기 중인 비동기 작업(메시지 전달 등)을 모두 처리 */
  async flush() { for (let i = 0; i < 10; i++) await tick(); }

  /** 시간을 ms만큼 흘려보내며 그 사이의 타이머를 순서대로 실행 */
  async advance(ms) {
    const end = this.#now + ms;
    await this.flush();
    for (;;) {
      let next = null;
      for (const [id, t] of this.#timers) if (t.at <= end && (!next || t.at < next[1].at || (t.at === next[1].at && id < next[0]))) next = [id, t];
      if (!next) break;
      const [id, t] = next;
      this.#now = t.at;
      if (t.every !== null) t.at += t.every; else this.#timers.delete(id);
      t.fn();
      await this.flush();
    }
    this.#now = end;
    await this.flush();
  }

  get pending() { return this.#timers.size; }
}

class Events {
  #h = new Map();
  on(e, fn) { (this.#h.get(e) ?? this.#h.set(e, []).get(e)).push(fn); }
  _emit(e, ...a) { for (const fn of this.#h.get(e) ?? []) fn(...a); }
}

const later = fn => setImmediate(fn);

export class FakeConn extends Events {
  open = false;
  partner = null;
  silent = false;   // true면 메시지가 사라짐(와이파이 끊김 흉내)
  sent = [];
  constructor(peer, remoteId) { super(); this.peerObj = peer; this.peer = remoteId; }

  send(data) {
    if (!this.open) throw new Error('연결이 열려 있지 않음');
    this.sent.push(data);
    if (this.silent) return;
    const partner = this.partner;
    const copy = structuredClone(data);
    later(() => { if (partner.open && !partner.silent) partner._emit('data', copy); });
  }

  close() {
    if (this.closedOnce) return;
    this.closedOnce = true;
    this.open = false;
    later(() => this._emit('close'));
    // 조용히 끊긴 연결이면 상대는 닫힌 걸 모름
    const p = this.partner;
    if (p && !p.closedOnce && !this.silent) {
      p.closedOnce = true; p.open = false;
      later(() => p._emit('close'));
    }
  }
}

export class FakeNetwork {
  peers = new Map();
  serverDown = false;   // 연결 서버 접속 불가
  blockP2P = false;     // 연결 서버는 되지만 기기끼리 직접 연결 불가
  #seq = 0;

  get PeerClass() {
    const net = this;
    return class FakePeer extends Events {
      destroyed = false;
      open = false;
      conns = [];
      constructor(id, options) {
        super();
        this.options = options;
        this.id = id ?? `peer-${++net.#seq}`;
        later(() => {
          if (net.serverDown) return this._emit('error', { type: 'network', message: '서버 접속 불가' });
          if (net.peers.has(this.id)) return this._emit('error', { type: 'unavailable-id', message: '이미 사용 중' });
          net.peers.set(this.id, this);
          this.open = true;
          this._emit('open', this.id);
        });
      }
      connect(targetId, opts) {
        const local = new FakeConn(this, targetId);
        local.metadata = opts?.metadata;
        this.conns.push(local);
        later(() => {
          const target = net.peers.get(targetId);
          if (!target || target.destroyed) return this._emit('error', { type: 'peer-unavailable', message: '없는 방' });
          const remote = new FakeConn(target, this.id);
          remote.metadata = opts?.metadata;
          local.partner = remote; remote.partner = local;
          target.conns.push(remote);
          target._emit('connection', remote);
          if (net.blockP2P) return;
          later(() => {
            if (this.destroyed || target.destroyed) return;
            local.open = true; remote.open = true;
            remote._emit('open'); local._emit('open');
          });
        });
        return local;
      }
      reconnect() { this.reconnected = (this.reconnected ?? 0) + 1; }
      destroy() {
        if (this.destroyed) return;
        this.destroyed = true; this.open = false;
        for (const c of this.conns) c.close();
        if (net.peers.get(this.id) === this) net.peers.delete(this.id);
      }
    };
  }

  /** 학생 기기의 와이파이가 조용히 끊긴 상황: 양쪽 모두 close 이벤트 없이 메시지만 사라짐 */
  silence(conn) { conn.silent = true; if (conn.partner) conn.partner.silent = true; }
}
