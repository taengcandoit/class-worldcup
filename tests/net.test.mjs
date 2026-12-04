import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Host, Client, NetError } from '../src/net.mjs';
import { PEER_PREFIX } from '../src/protocol.mjs';
import { FakeNetwork, FakeClock } from './helpers/fake-peer.mjs';

const memStorage = () => {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
};

let net, clock;
beforeEach(() => { net = new FakeNetwork(); clock = new FakeClock(); });

function makeHost(opts = {}) {
  return new Host({ PeerClass: net.PeerClass, timers: clock, codeFn: () => '1234', ...opts });
}
function makeClient(storage = memStorage(), opts = {}) {
  return new Client({ PeerClass: net.PeerClass, timers: clock, storage, ...opts });
}
/** 가짜 시계 환경에서 promise 기다리기 */
async function settle(promise, ms = 0) {
  let result, error, done = false;
  promise.then(r => { result = r; done = true; }, e => { error = e; done = true; });
  await clock.advance(ms);
  assert.ok(done, '아직 끝나지 않음');
  if (error) throw error;
  return result;
}
async function openRoom(opts) {
  const host = makeHost(opts);
  const events = [];
  for (const e of ['student-join', 'student-update', 'message', 'invalid']) host.on(e, (...a) => events.push([e, ...a]));
  const code = await settle(host.start());
  return { host, code, events };
}
async function joined(code, name, storage) {
  const c = makeClient(storage);
  const statuses = [];
  c.on('status', s => statuses.push(s));
  const info = await settle(c.join(code, name));
  return { c, info, statuses };
}
// 학생 기기 Peer 찾기: 연결 순서대로 생성되므로 마지막 Peer를 기록해 둠
function lastPeer() { return [...net.peers.values()].at(-1); }

test('방 만들기 → 4자리 코드', async () => {
  const { host, code } = await openRoom();
  assert.equal(code, '1234');
  assert.ok(net.peers.has(PEER_PREFIX + '1234'));
  assert.deepEqual(host.students, []);
});

test('코드가 이미 쓰이면 다른 코드로 다시 만듦', async () => {
  new net.PeerClass(PEER_PREFIX + '1111');            // 다른 반이 1111 사용 중
  await clock.flush();
  const codes = ['1111', '2222'];
  const host = makeHost({ codeFn: () => codes.shift() });
  assert.equal(await settle(host.start()), '2222');
});

test('연결 서버에 접속할 수 없으면 server 오류', async () => {
  net.serverDown = true;
  await assert.rejects(settle(makeHost().start()), e => e instanceof NetError && e.code === 'server');
  await assert.rejects(settle(makeClient().join('1234', '김민수')), e => e.code === 'server');
});

test('학생 참여 → 교사 화면에 학생 추가', async () => {
  const { host, code, events } = await openRoom();
  const { c, info, statuses } = await joined(code, '  김민수 ');
  assert.equal(info.name, '김민수');
  assert.equal(c.status, 'online');
  assert.deepEqual(statuses, ['connecting', 'online']);
  assert.equal(host.students.length, 1);
  assert.equal(host.students[0].online, true);
  assert.equal(events.filter(e => e[0] === 'student-join').length, 1);
});

test('같은 이름은 번호를 붙여 구분, 같은 학생 재접속은 번호 없음', async () => {
  const { host, code } = await openRoom();
  const s1 = memStorage();
  const a = await joined(code, '김민수', s1);
  const b = await joined(code, '김민수');
  const c = await joined(code, '김민수');
  assert.deepEqual([a.info.name, b.info.name, c.info.name], ['김민수', '김민수(2)', '김민수(3)']);

  // 첫 번째 학생이 새로고침(같은 기기 저장소) → 이름 유지, 학생 수 그대로
  a.c.leave();
  await clock.advance(1000);
  const again = await joined(code, '김민수', s1);
  assert.equal(again.info.name, '김민수');
  assert.equal(host.students.length, 3);
});

test('입력이 잘못되면 네트워크에 접속하지 않고 거절', async () => {
  const c = makeClient();
  await assert.rejects(c.join('12a4', '김민수'), e => e.code === 'bad-input');
  await assert.rejects(c.join('1234', '   '), e => e.code === 'bad-input');
  assert.equal(net.peers.size, 0);
  assert.equal(c.status, 'idle');
});

test('없는 방 코드 → bad-code, 다시 시도 가능', async () => {
  const { code } = await openRoom();
  const c = makeClient();
  await assert.rejects(settle(c.join('9999', '김민수')), e => e.code === 'bad-code');
  assert.equal(c.status, 'idle');
  const info = await settle(c.join(code, '김민수'));
  assert.equal(info.name, '김민수');
});

test('학교망이 직접 연결을 막으면 15초 뒤 p2p-timeout, 교사 쪽에도 학생이 남지 않음', async () => {
  const { host, code } = await openRoom();
  net.blockP2P = true;
  await assert.rejects(settle(makeClient().join(code, '김민수'), 16000), e => e.code === 'p2p-timeout');
  assert.equal(host.students.length, 0);
});

test('연결이 끊기면 자동 재접속, 같은 학생으로 인식', async () => {
  const { host, code, events } = await openRoom();
  const { c, statuses } = await joined(code, '김민수');
  const studentPeer = lastPeer();

  studentPeer.conns.find(x => x.open).close();          // 연결 끊김
  await clock.advance(100);
  assert.equal(c.status, 'reconnecting');
  assert.equal(host.students[0].online, false);

  await clock.advance(3500);                             // 3초 뒤 재접속
  assert.equal(c.status, 'online');
  assert.equal(host.students.length, 1);
  assert.equal(host.students[0].online, true);
  assert.equal(host.students[0].name, '김민수');
  assert.deepEqual(statuses, ['connecting', 'online', 'reconnecting', 'online']);
  assert.equal(events.filter(e => e[0] === 'student-join').length, 1);
});

test('와이파이가 조용히 끊겨도(끊김 신호 없음) 학생 쪽이 알아채고 재접속', async () => {
  const { host, code } = await openRoom();
  const { c } = await joined(code, '김민수');
  net.silence(lastPeer().conns.find(x => x.open));

  await clock.advance(17000);                            // 15초 넘게 교사 신호 없음
  assert.equal(c.status, 'reconnecting');

  await clock.advance(5000);
  assert.equal(c.status, 'online');
  assert.equal(host.students.length, 1);
  assert.equal(host.students[0].online, true);
  assert.equal(host.students[0].name, '김민수');
});

test('학생 기기가 신호 없이 사라지면 교사 쪽이 20초 안에 끊김 표시', async () => {
  const { host, code, events } = await openRoom();
  const { c } = await joined(code, '김민수');
  net.silence(lastPeer().conns.find(x => x.open));
  c.leave();                                             // 학생 기기 꺼짐(교사는 모름)

  await clock.advance(14000);
  assert.equal(host.students[0].online, true);
  await clock.advance(7000);
  assert.equal(host.students[0].online, false);
  assert.equal(events.filter(e => e[0] === 'student-update' && e[1].online === false).length, 1);
});

test('같은 기기의 다른 창에서 참여하면 옛 창은 재접속하지 않음(두 창이 연결을 빼앗지 않음)', async () => {
  const { host, code } = await openRoom();
  const storage = memStorage();
  const first = await joined(code, '김민수', storage);
  const second = await joined(code, '김민수', storage);
  await clock.advance(1000);
  assert.equal(first.c.status, 'replaced');
  assert.equal(second.c.status, 'online');

  await clock.advance(30000);                            // 시간이 지나도 서로 빼앗지 않음
  assert.equal(first.c.status, 'replaced');
  assert.equal(second.c.status, 'online');
  assert.equal(host.students.length, 1);
  assert.equal(host.students[0].online, true);
});

test('학생 메시지는 검사 후 전달, 잘못된 메시지는 버림', async () => {
  const { code, events } = await openRoom();
  const { c } = await joined(code, '김민수');
  c.send({ type: 'vote', matchKey: 'r1-m0', choice: 'a', hack: true });
  c.send({ type: 'evil' });
  c.send({ type: 'photo', mime: 'image/webp', data: new ArrayBuffer(4 * 1024 * 1024) });
  c.send({ type: 'hello', clientId: c.clientId, name: '다른이름' });
  await clock.advance(10);

  const msgs = events.filter(e => e[0] === 'message');
  assert.equal(msgs.length, 1);
  assert.deepEqual(msgs[0][2], { type: 'vote', matchKey: 'r1-m0', choice: 'a' });
  assert.equal(msgs[0][1].name, '김민수');
  assert.deepEqual(events.filter(e => e[0] === 'invalid').map(e => e[1]), ['unknown-type', 'too-big', 'duplicate-hello']);
});

test('인사 없이 메시지를 보내거나 아무 말 없는 연결은 정리', async () => {
  const { host, code, events } = await openRoom();
  const raw = new net.PeerClass();
  await clock.flush();
  const conn = raw.connect(PEER_PREFIX + code);
  await clock.flush();
  conn.send({ type: 'photo', mime: 'image/webp', data: new ArrayBuffer(10) });
  await clock.advance(10);
  assert.deepEqual(events.filter(e => e[0] === 'invalid').map(e => e[1]), ['before-hello']);

  await clock.advance(6000);                             // 5초 안에 인사 없음 → 연결 닫음
  assert.equal(conn.open, false);
  assert.equal(host.students.length, 0);
});

test('교사 → 학생 보내기는 연결된 학생에게만', async () => {
  const { host, code } = await openRoom();
  const a = await joined(code, '가');
  const b = await joined(code, '나');
  const got = [];
  a.c.on('message', m => got.push(['가', m]));
  b.c.on('message', m => got.push(['나', m]));
  b.c.leave();
  await clock.advance(100);

  assert.equal(host.broadcast({ type: 'phase', phase: 'submit' }), 1);
  assert.equal(host.send(b.c.clientId, { type: 'x' }), false);
  await clock.advance(10);
  assert.deepEqual(got, [['가', { type: 'phase', phase: 'submit' }]]);
});

test('교사가 방을 닫으면 학생은 closed, 재접속하지 않음', async () => {
  const { host, code } = await openRoom();
  const { c } = await joined(code, '김민수');
  host.close();
  await clock.advance(1000);
  assert.equal(c.status, 'closed');
  await clock.advance(60000);
  assert.equal(c.status, 'closed');
  assert.equal(host.send(c.clientId, { type: 'x' }), false);
  assert.equal(net.peers.has(PEER_PREFIX + code), false);
});

test('교사 창이 갑자기 꺼지면 학생은 여러 번 재접속 후 offline', async () => {
  const { host, code } = await openRoom();
  const { c } = await joined(code, '김민수');
  net.peers.get(PEER_PREFIX + code).destroy();          // 방 종료 알림 없이 사라짐
  await clock.advance(200000);
  assert.equal(c.status, 'offline');
  host.close();                                          // (테스트 정리: 교사 쪽 연결 확인 타이머)
  await clock.advance(1000);
  assert.equal(clock.pending, 0, '학생·교사 모두 남은 타이머 없음');
});

test('교사가 다시 같은 코드로 방을 열면 학생 자동 재접속(재접속 횟수 안에)', async () => {
  const { code } = await openRoom();
  const { c } = await joined(code, '김민수');
  net.peers.get(PEER_PREFIX + code).destroy();
  await clock.advance(10000);
  assert.equal(c.status, 'reconnecting');
  const { host } = await openRoom();                     // 새로고침 복구(#9) 상황
  await clock.advance(5000);
  assert.equal(c.status, 'online');
  assert.equal(host.students[0].name, '김민수');
});

test('연결 서버와만 끊기면 교사 쪽이 다시 접속을 시도', async () => {
  await openRoom();
  const peer = net.peers.get(PEER_PREFIX + '1234');
  peer._emit('disconnected');
  peer._emit('disconnected');                            // 여러 번 와도 한 번만
  await clock.advance(2500);
  assert.equal(peer.reconnected, 1);
});

test('화면 코드에서 오류가 나도 통신은 계속됨', async () => {
  const original = console.error;
  console.error = () => {};
  try {
    const { host, code } = await openRoom();
    host.on('student-join', () => { throw new Error('화면 오류'); });
    const { c } = await joined(code, '김민수');
    assert.equal(c.status, 'online');
  } finally { console.error = original; }
});

test('학생 ID는 같은 기기에서 유지, 저장소를 못 써도 참여 가능', async () => {
  const s = memStorage();
  assert.equal(makeClient(s).clientId, makeClient(s).clientId);
  const broken = { getItem() { throw new Error('막힘'); }, setItem() { throw new Error('막힘'); } };
  const { code } = await openRoom();
  const c = makeClient(broken);
  assert.ok(c.clientId);
  assert.equal((await settle(c.join(code, '김민수'))).name, '김민수');
});
