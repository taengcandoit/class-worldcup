// #21 QR 만들기·학생 입장 주소
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  makeQR, qrSvg, chooseVersion, dataCapacity, encodeData, addEcc, rsRemainder, formatBits, versionBits, maskFn, penalty, utf8, MAX_VERSION,
} from '../src/qr.mjs';
import { joinUrl, shortAddress, codeFromLocation } from '../src/join-link.mjs';

// ───────────── 작은 QR 읽기 도구(테스트용): 만든 QR을 다시 읽어 원래 글자가 나오는지 ─────────────
const BLOCKS = { 1: [[1, 26, 16]], 2: [[1, 44, 28]], 3: [[1, 70, 44]], 4: [[2, 50, 32]], 5: [[2, 67, 43]], 6: [[4, 43, 27]], 7: [[4, 49, 31]], 8: [[2, 60, 38], [2, 61, 39]], 9: [[3, 58, 36], [2, 59, 37]], 10: [[4, 69, 43], [1, 70, 44]] };

function readQR({ size, modules, functionModules }) {
  const version = (size - 17) / 4;
  // 형식 정보(왼쪽 위 사본) → 오류 정정 단계·마스크
  let raw = 0;
  const at = (x, y) => (modules[y][x] ? 1 : 0);
  const fmtPos = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  fmtPos.forEach(([x, y], i) => { raw |= at(x, y) << i; });
  const fmt = raw ^ 0x5412;
  const ecBits = fmt >>> 13, mask = (fmt >>> 10) & 7;
  assert.equal(formatBits(mask), raw, '형식 정보 BCH가 맞음');
  // 오른쪽 아래·오른쪽 위 사본도 같음
  let raw2 = 0;
  for (let i = 0; i < 8; i++) raw2 |= at(size - 1 - i, 8) << i;
  for (let i = 8; i < 15; i++) raw2 |= at(8, size - 15 + i) << i;
  assert.equal(raw2, raw, '형식 정보 두 사본이 같음');
  // 마스크 풀고 코드워드 읽기(배치 순서)
  const f = maskFn(mask);
  const bits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j;
      const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
      if (functionModules[y][x]) continue;
      bits.push(modules[y][x] !== f(x, y) ? 1 : 0);
    }
  }
  const cw = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) cw.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  // 블록 나누기(인터리브 풀기) + 오류 정정 확인
  const blocks = [];
  for (const [n, total, d] of BLOCKS[version]) for (let i = 0; i < n; i++) blocks.push({ d, e: total - d, data: [], ecc: [] });
  let k = 0;
  const maxD = Math.max(...blocks.map(b => b.d));
  for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.d) b.data.push(cw[k++]);
  for (let i = 0; i < blocks[0].e; i++) for (const b of blocks) b.ecc.push(cw[k++]);
  for (const b of blocks) assert.deepEqual(rsRemainder(b.data, b.e), b.ecc, '오류 정정 코드가 맞음');
  const data = blocks.flatMap(b => b.data);
  // 바이트 모드 풀기
  let p = 0;
  const take = n => { let v = 0; for (let i = 0; i < n; i++) { v = (v << 1) | ((data[p >>> 3] >>> (7 - (p & 7))) & 1); p++; } return v; };
  assert.equal(take(4), 0b0100, '바이트 모드');
  const len = take(version <= 9 ? 8 : 16);
  const out = [];
  for (let i = 0; i < len; i++) out.push(take(8));
  return { ecBits, mask, version, text: new TextDecoder().decode(new Uint8Array(out)) };
}

const hash = q => createHash('sha256').update(q.modules.map(r => r.map(b => (b ? 1 : 0)).join('')).join('\n')).digest('hex').slice(0, 16);

test('만든 QR을 다시 읽으면 원래 글자(버전 1~10, 한글·이모지 포함, 마스크 8가지)', () => {
  const texts = ['A', 'https://class-worldcup.vercel.app/1234', '우리 반 월드컵 🏆', 'x'.repeat(100), 'y'.repeat(150), 'z'.repeat(200), '가'.repeat(71)];
  const seen = new Set();
  for (const t of texts) {
    for (const mask of [null, 0, 1, 2, 3, 4, 5, 6, 7]) {
      const q = makeQR(t, { mask });
      const r = readQR(q);
      assert.equal(r.text, t);
      assert.equal(r.ecBits, 0, '오류 정정 M');
      assert.equal(r.mask, q.mask);
      assert.equal(q.size, q.version * 4 + 17);
      seen.add(q.version);
    }
  }
  for (let len = 1; len <= 213; len += 7) assert.equal(readQR(makeQR('q'.repeat(len))).text, 'q'.repeat(len));
  for (let v = 1; v <= 10; v++) seen.add(chooseVersion(dataCapacity(v) - (v <= 9 ? 2 : 3)));
  assert.deepEqual([...seen].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('표준 QR 라이브러리와 한 칸까지 같음(미리 확인해 둔 결과)', () => {
  // 같은 글자·같은 마스크로 npm에 들어 있는 QR 라이브러리(qrcode-terminal)가 만든 것과 비교해 확인한 값
  const a = makeQR('https://class-worldcup.vercel.app/1234');
  assert.deepEqual([a.version, a.mask, hash(a)], [3, 3, '0ce4a73956a8edd9']);
  const b = makeQR('http://localhost:8765/6471');
  assert.deepEqual([b.version, b.mask, hash(b)], [2, 6, '9aa6fff72cd54bc0']);
  const c = makeQR('x'.repeat(180));
  assert.deepEqual([c.version, c.mask, hash(c)], [9, 0, '21e02ceea8d235cf']);
  const d = makeQR('v'.repeat(120));
  assert.deepEqual([d.version, d.mask, hash(d)], [7, 2, '4d729e4648166576']);
  const e = makeQR('w'.repeat(210));
  assert.deepEqual([e.version, e.mask, hash(e)], [10, 4, 'a8b8c897ad8fb961']);
});

test('정렬 패턴(표준 표의 위치, 버전 2~10)', () => {
  const table = { 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
  for (let v = 2; v <= 10; v++) {
    const q = makeQR('a'.repeat(dataCapacity(v) - (v <= 9 ? 2 : 3)));
    assert.equal(q.version, v);
    const pos = table[v], last = pos.length - 1;
    for (let i = 0; i <= last; i++) for (let j = 0; j <= last; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        assert.equal(q.modules[pos[j] + dy][pos[i] + dx], Math.max(Math.abs(dx), Math.abs(dy)) !== 1, `버전 ${v} 정렬 패턴 (${pos[i]}, ${pos[j]})`);
      }
    }
  }
});

test('찾기 패턴·타이밍 패턴·항상 검은 칸', () => {
  const { size, modules: m } = makeQR('https://class-worldcup.vercel.app/1234');
  for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
      assert.equal(m[oy + y][ox + x], ring !== 2, '찾기 패턴');
    }
  }
  for (let i = 8; i < size - 8; i++) { assert.equal(m[6][i], i % 2 === 0); assert.equal(m[i][6], i % 2 === 0); }
  assert.equal(m[size - 8][8], true);
});

test('버전·형식 정보 BCH(표준 표의 값)', () => {
  assert.equal(versionBits(7), 0x07c94);
  assert.equal(versionBits(10), 0x0a4d3);
  assert.equal(formatBits(0), 0x5412);  // M, 마스크 0
  assert.equal(formatBits(5), 0x40ce);  // M, 마스크 5
  const q = makeQR('v'.repeat(120)); // 버전 7 이상 → 버전 정보 칸
  assert.ok(q.version >= 7);
  const bits = versionBits(q.version);
  for (let i = 0; i < 18; i++) {
    const d = ((bits >>> i) & 1) === 1;
    assert.equal(q.modules[Math.floor(i / 3)][q.size - 11 + (i % 3)], d);
    assert.equal(q.modules[q.size - 11 + (i % 3)][Math.floor(i / 3)], d);
  }
});

test('데이터 채움(0xEC, 0x11 번갈아)·용량·너무 긴 글자', () => {
  const d = encodeData(utf8('AB'), 1);
  assert.equal(d.length, 16);
  assert.deepEqual(d.slice(0, 4), [0x40, 0x24, 0x14, 0x20]);
  assert.deepEqual(d.slice(4, 8), [0xec, 0x11, 0xec, 0x11]);
  assert.equal(addEcc(d, 1).length, 26);
  assert.equal(dataCapacity(10), 216);
  assert.equal(MAX_VERSION, 10);
  assert.throws(() => makeQR('x'.repeat(214)), /너무 길어요/);
  assert.equal(makeQR('x'.repeat(213)).version, 10);
});

test('마스크는 점수가 가장 낮은 것', () => {
  const t = 'https://class-worldcup.vercel.app/1234';
  const auto = makeQR(t);
  const scores = [0, 1, 2, 3, 4, 5, 6, 7].map(k => penalty(makeQR(t, { mask: k }).modules));
  assert.equal(scores[auto.mask], Math.min(...scores));
});

test('SVG: 둘레 4칸 여백, 이름표 글자는 안전하게', () => {
  const svg = qrSvg('http://localhost:8765/6471', { label: '참여 "QR" <b>' });
  assert.match(svg, /^<svg [^>]*viewBox="0 0 33 33"/); // 버전 2(25칸) + 여백 8
  assert.match(svg, /aria-label="참여 &quot;QR&quot; &lt;b&gt;"/);
  assert.ok(!svg.includes('<b>'));
  assert.match(svg, /<path d="M4 4h7v1h-7z/); // 왼쪽 위 찾기 패턴 첫 줄
});

// ───────────── 학생 입장 주소 ─────────────

test('입장 주소·짧은 주소: 선생님 화면 주소 기준(하위 폴더에 올려도)', () => {
  assert.equal(joinUrl('1234', 'https://class-worldcup.vercel.app/'), 'https://class-worldcup.vercel.app/1234');
  assert.equal(joinUrl('1234', 'https://class-worldcup.vercel.app/?x=1#y'), 'https://class-worldcup.vercel.app/1234');
  assert.equal(joinUrl('0007', 'http://localhost:8765/index.html'), 'http://localhost:8765/0007');
  assert.equal(joinUrl('1234', 'https://x.github.io/app/'), 'https://x.github.io/app/1234');
  assert.equal(shortAddress('1234', 'https://class-worldcup.vercel.app/'), 'class-worldcup.vercel.app/1234');
  assert.equal(shortAddress('5678', 'http://localhost:8765/'), 'localhost:8765/5678');
  for (const bad of ['123', '12345', 'abcd', '', null]) assert.throws(() => joinUrl(bad, 'https://a.b/'), /4자리/);
});

test('주소에서 참여 코드 읽기: ?code= 또는 /1234', () => {
  assert.equal(codeFromLocation('https://a.app/1234'), '1234');
  assert.equal(codeFromLocation('https://a.app/1234/'), '1234');
  assert.equal(codeFromLocation('https://a.app/sub/0042'), '0042');
  assert.equal(codeFromLocation('https://a.app/student.html?code=5678'), '5678');
  assert.equal(codeFromLocation('https://a.app/1234?code=5678'), '5678', '?code=가 있으면 그것을 따름');
  assert.equal(codeFromLocation('https://a.app/1234?code=12'), null, '?code=가 틀리면 추측하지 않음');
  assert.equal(codeFromLocation('https://a.app/student.html?code=12'), null);
  assert.equal(codeFromLocation('https://a.app/student.html'), null);
  assert.equal(codeFromLocation('https://a.app/12345'), null);
  assert.equal(codeFromLocation('https://a.app/'), null);
  assert.equal(codeFromLocation('not a url'), null);
});

test('vercel.json: 짧은 주소(/1234)만 학생 화면으로, 다른 주소는 그대로', async () => {
  const { rewriteRules } = await import('./e2e/server.mjs');
  const rules = rewriteRules(new URL('..', import.meta.url).pathname);
  const route = p => rules.find(r => r.re.test(p))?.destination ?? null;
  assert.equal(route('/1234'), '/student.html');
  assert.equal(route('/0000'), '/student.html');
  for (const p of ['/', '/123', '/12345', '/student.html', '/test.html', '/src/qr.mjs', '/1234/x']) assert.equal(route(p), null, p);
});
