// 브라우저 테스트용 가짜 PeerJS (window.Peer)
// 실제 PeerJS 대신 Playwright가 페이지들 사이에서 메시지를 전달해 줌(window.__relay).
// 서로 다른 브라우저 창(다른 기기 흉내) 사이에서도 동작.
(function () {
  const peers = new Map();       // 이 페이지에 있는 Peer들: id → peer
  const conns = new Map();       // connId → conn
  let seq = 0;
  const uid = () => Math.random().toString(36).slice(2) + (++seq);

  // ArrayBuffer는 문자열로 바꿔서 전달
  function enc(v) {
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
      const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return { __ab: btoa(s) };
    }
    if (Array.isArray(v)) return v.map(enc);
    if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = enc(v[k]); return o; }
    return v;
  }
  function dec(v) {
    if (v && typeof v === 'object' && typeof v.__ab === 'string') {
      const s = atob(v.__ab); const b = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
      return b.buffer;
    }
    if (Array.isArray(v)) return v.map(dec);
    if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = dec(v[k]); return o; }
    return v;
  }
  const send = msg => window.__relay(JSON.stringify(enc(msg)));

  class Events {
    constructor() { this._h = {}; }
    on(e, f) { (this._h[e] = this._h[e] || []).push(f); return this; }
    _emit(e, ...a) { (this._h[e] || []).slice().forEach(f => { try { f(...a); } catch (err) { setTimeout(() => { throw err; }); } }); }
  }

  class Conn extends Events {
    constructor(peer, remoteId, connId) {
      super(); this.peerObj = peer; this.peer = remoteId; this.connId = connId; this.open = false; this.closed = false;
      conns.set(connId, this);
    }
    send(data) {
      if (!this.open) throw new Error('연결이 열려 있지 않음');
      send({ t: 'data', to: this.peer, connId: this.connId, payload: data });
    }
    close() { this._close(true); }
    _close(notify) {
      if (this.closed) return;
      this.closed = true; this.open = false; conns.delete(this.connId);
      if (notify) send({ t: 'close', to: this.peer, connId: this.connId });
      setTimeout(() => this._emit('close'), 0);
    }
  }

  class Peer extends Events {
    constructor(id, options) {
      super();
      this.options = options; this.destroyed = false; this.open = false; this.conns = new Set();
      this.id = id || ('peer-' + uid());
      this._token = uid();
      const reqId = uid();
      this._pendingClaim = reqId;
      send({ t: 'who', id: this.id, reqId });
      // 같은 ID를 쓰는 Peer가 없으면 열림
      setTimeout(() => {
        if (this.destroyed || this._pendingClaim !== reqId) return;
        this._pendingClaim = null;
        if (window.__fakeNet.serverDown) return this._emit('error', { type: 'network', message: '서버 접속 불가' });
        peers.set(this.id, this); this.open = true; this._emit('open', this.id);
      }, 120);
    }
    connect(targetId, opts) {
      const connId = uid();
      const c = new Conn(this, targetId, connId);
      this.conns.add(c);
      c._waiting = setTimeout(() => {
        if (!c.open && !c.closed && !c._accepted) { conns.delete(connId); this._emit('error', { type: 'peer-unavailable', message: '없는 방' }); }
      }, 400);
      send({ t: 'connect', to: targetId, from: this.id, connId, metadata: opts && opts.metadata });
      return c;
    }
    reconnect() {}
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true; this.open = false;
      for (const c of this.conns) c.close();
      if (peers.get(this.id) === this) peers.delete(this.id);
    }
  }

  window.__fakeNet = { serverDown: false };
  window.__fakeDropAll = () => { for (const c of [...conns.values()]) c.close(); };

  window.__relayRecv = function (raw) {
    const m = dec(JSON.parse(raw));
    if (m.t === 'who') {
      const p = peers.get(m.id);
      if (p && !p.destroyed) send({ t: 'taken', id: m.id, reqId: m.reqId });
      return;
    }
    if (m.t === 'taken') {
      // 내 Peer 중 이 요청을 기다리는 것이 있으면 '이미 사용 중'
      for (const p of window.__allFakePeers) {
        if (p._pendingClaim === m.reqId) { p._pendingClaim = null; p._emit('error', { type: 'unavailable-id', message: '이미 사용 중' }); }
      }
      return;
    }
    if (m.t === 'connect') {
      const target = peers.get(m.to);
      if (!target || target.destroyed) return;
      const c = new Conn(target, m.from, m.connId);
      c.metadata = m.metadata;
      target.conns.add(c);
      target._emit('connection', c);
      send({ t: 'accept', to: m.from, connId: m.connId });
      return;
    }
    const c = conns.get(m.connId);
    if (!c || c.peerObj.id !== m.to) return;
    if (m.t === 'accept') {
      c._accepted = true; clearTimeout(c._waiting);
      c.open = true;
      send({ t: 'opened', to: c.peer, connId: c.connId });
      c._emit('open');
    } else if (m.t === 'opened') {
      c.open = true; c._emit('open');
    } else if (m.t === 'data') {
      if (c.open) c._emit('data', m.payload);
    } else if (m.t === 'close') {
      c._close(false);
    }
  };

  window.__allFakePeers = [];
  window.Peer = function (id, options) { const p = new Peer(id, options); window.__allFakePeers.push(p); return p; };
})();
