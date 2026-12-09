// 우리 반 월드컵 — QR 코드 만들기(#21)
//
// 인터넷 없이 브라우저 안에서 QR을 만듦(외부 서비스·라이브러리 없음).
// 학생 입장 주소처럼 짧은 글자만 쓰므로 필요한 만큼만 구현:
//   바이트 모드, 오류 정정 M(약 15% 가려져도 읽힘), 버전 1~10(최대 213바이트)
// 표준(ISO/IEC 18004) 순서대로: 데이터 → 오류 정정(리드-솔로몬) → 배치 → 마스크 8가지 중 가장 읽기 좋은 것

// 버전별 블록 구성(오류 정정 M): [블록 수, 블록당 전체 코드워드, 블록당 데이터 코드워드]
const BLOCKS_M = [
  null,
  [[1, 26, 16]],
  [[1, 44, 28]],
  [[1, 70, 44]],
  [[2, 50, 32]],
  [[2, 67, 43]],
  [[4, 43, 27]],
  [[4, 49, 31]],
  [[2, 60, 38], [2, 61, 39]],
  [[3, 58, 36], [2, 59, 37]],
  [[4, 69, 43], [1, 70, 44]],
];
// 버전별 정렬 패턴 중심 좌표
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
export const MAX_VERSION = 10;
const EC_M_BITS = 0; // 형식 정보에서 M = 00

/** 버전별 데이터 코드워드 수 */
export function dataCapacity(version) {
  return BLOCKS_M[version].reduce((s, [n, , d]) => s + n * d, 0);
}

// ── 리드-솔로몬(GF(256), 원시 다항식 0x11D) ──
function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}
function rsDivisor(degree) {
  const r = new Array(degree).fill(0);
  r[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      r[j] = gfMul(r[j], root);
      if (j + 1 < degree) r[j] ^= r[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return r;
}
export function rsRemainder(data, degree) {
  const div = rsDivisor(degree);
  const r = new Array(degree).fill(0);
  for (const b of data) {
    const f = b ^ r.shift();
    r.push(0);
    for (let i = 0; i < degree; i++) r[i] ^= gfMul(div[i], f);
  }
  return r;
}

/** 글자 → UTF-8 바이트 */
export function utf8(text) {
  return Array.from(new TextEncoder().encode(String(text)));
}

/** 데이터 코드워드(모드·길이·내용·채움) */
export function encodeData(bytes, version) {
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const cap = dataCapacity(version) * 8;
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let pad = 0xec; out.length < dataCapacity(version); pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

/** 블록으로 나누고 오류 정정을 붙여 섞기(인터리브) */
export function addEcc(data, version) {
  const blocks = [];
  let k = 0;
  for (const [n, total, d] of BLOCKS_M[version]) {
    for (let i = 0; i < n; i++) {
      const part = data.slice(k, k + d);
      k += d;
      blocks.push({ data: part, ecc: rsRemainder(part, total - d) });
    }
  }
  const out = [];
  const maxD = Math.max(...blocks.map(b => b.data.length));
  for (let i = 0; i < maxD; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
  const eccLen = blocks[0].ecc.length;
  for (let i = 0; i < eccLen; i++) for (const b of blocks) out.push(b.ecc[i]);
  return out;
}

/** 담을 수 있는 가장 작은 버전 */
export function chooseVersion(byteLength) {
  for (let v = 1; v <= MAX_VERSION; v++) {
    const header = 4 + (v <= 9 ? 8 : 16);
    if (header + byteLength * 8 <= dataCapacity(v) * 8) return v;
  }
  throw new RangeError('QR에 담기에는 글자가 너무 길어요.');
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];
export const maskFn = m => MASKS[m];

/** 형식 정보 15비트(오류 정정 M + 마스크) */
export function formatBits(mask) {
  const data = (EC_M_BITS << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}
/** 버전 정보 18비트(버전 7 이상) */
export function versionBits(version) {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

class Matrix {
  constructor(version) {
    this.version = version;
    this.size = version * 4 + 17;
    this.dark = Array.from({ length: this.size }, () => new Array(this.size).fill(false));
    this.fn = Array.from({ length: this.size }, () => new Array(this.size).fill(false));
  }
  setFn(x, y, d) { this.dark[y][x] = d; this.fn[y][x] = true; }

  drawFunctionPatterns() {
    const n = this.size;
    for (let i = 0; i < n; i++) { this.setFn(6, i, i % 2 === 0); this.setFn(i, 6, i % 2 === 0); }
    for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        this.setFn(x, y, d !== 2 && d !== 4);
      }
    }
    const pos = ALIGN[this.version];
    const last = pos.length - 1;
    for (let i = 0; i <= last; i++) for (let j = 0; j <= last; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        this.setFn(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
    this.drawFormat(0); // 자리만 잡아 둠(나중에 실제 마스크로 다시 씀)
    if (this.version >= 7) {
      const bits = versionBits(this.version);
      for (let i = 0; i < 18; i++) {
        const d = ((bits >>> i) & 1) === 1;
        const a = n - 11 + (i % 3), b = Math.floor(i / 3);
        this.setFn(a, b, d);
        this.setFn(b, a, d);
      }
    }
  }

  drawFormat(mask) {
    const n = this.size;
    const bits = formatBits(mask);
    const bit = i => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) this.setFn(8, i, bit(i));
    this.setFn(8, 7, bit(6));
    this.setFn(8, 8, bit(7));
    this.setFn(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.setFn(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) this.setFn(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.setFn(8, n - 15 + i, bit(i));
    this.setFn(8, n - 8, true); // 항상 검은 칸
  }

  drawCodewords(codewords) {
    const n = this.size;
    let i = 0;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < n; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? n - 1 - vert : vert;
          if (this.fn[y][x]) continue;
          if (i < codewords.length * 8) this.dark[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
          i++;
        }
      }
    }
  }

  applyMask(mask) {
    const f = MASKS[mask];
    for (let y = 0; y < this.size; y++) for (let x = 0; x < this.size; x++) {
      if (!this.fn[y][x] && f(x, y)) this.dark[y][x] = !this.dark[y][x];
    }
  }
}

/** 읽기 어려운 모양일수록 큰 점수(표준의 4가지 규칙) */
export function penalty(dark) {
  const n = dark.length;
  let score = 0;
  const line = get => {
    let s = 0, run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && get(i) === get(i - 1)) { run++; continue; }
      if (run >= 5) s += 3 + (run - 5);
      run = 1;
    }
    // 1:1:3:1:1 찾기 패턴과 비슷한 모양(앞이나 뒤에 밝은 칸 4개)
    const p = [true, false, true, true, true, false, true];
    for (let i = 0; i + 7 <= n; i++) {
      if (!p.every((v, k) => get(i + k) === v)) continue;
      const lightBefore = [1, 2, 3, 4].every(k => i - k < 0 || !get(i - k));
      const lightAfter = [0, 1, 2, 3].every(k => i + 7 + k >= n || !get(i + 7 + k));
      if (lightBefore || lightAfter) s += 40;
    }
    return s;
  };
  for (let y = 0; y < n; y++) score += line(x => dark[y][x]);
  for (let x = 0; x < n; x++) score += line(y => dark[y][x]);
  for (let y = 0; y + 1 < n; y++) for (let x = 0; x + 1 < n; x++) {
    const c = dark[y][x];
    if (c === dark[y][x + 1] && c === dark[y + 1][x] && c === dark[y + 1][x + 1]) score += 3;
  }
  const total = n * n;
  const black = dark.reduce((s, row) => s + row.filter(Boolean).length, 0);
  score += Math.floor(Math.abs(black * 20 - total * 10) / total) * 10;
  return score;
}

/**
 * QR 만들기
 * @param {string} text
 * @param {{ mask?: number }} [opts] mask를 주면 그 마스크로 고정(테스트용)
 * @returns {{ version: number, size: number, mask: number, modules: boolean[][] }}
 */
export function makeQR(text, { mask: fixed = null } = {}) {
  const bytes = utf8(text);
  const version = chooseVersion(bytes.length);
  const codewords = addEcc(encodeData(bytes, version), version);
  const m = new Matrix(version);
  m.drawFunctionPatterns();
  m.drawCodewords(codewords);
  let best = fixed;
  if (best === null) {
    let bestScore = Infinity;
    for (let k = 0; k < 8; k++) {
      m.applyMask(k);
      m.drawFormat(k);
      const s = penalty(m.dark);
      if (s < bestScore) { bestScore = s; best = k; }
      m.applyMask(k); // 되돌림
    }
  }
  m.applyMask(best);
  m.drawFormat(best);
  return { version, size: m.size, mask: best, modules: m.dark.map(r => r.slice()), functionModules: m.fn };
}

/**
 * SVG 글자(둘레에 4칸 여백 포함). 화면·TV 어디서나 선명하게 커짐
 * @returns {string}
 */
export function qrSvg(text, { label = 'QR 코드' } = {}) {
  const { size, modules } = makeQR(text);
  const q = 4, w = size + q * 2;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!modules[y][x]) continue;
      let run = 1;
      while (x + run < size && modules[y][x + run]) run++;
      d += `M${x + q} ${y + q}h${run}v1h-${run}z`;
      x += run - 1;
    }
  }
  const safe = String(label).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${w}" shape-rendering="crispEdges" role="img" aria-label="${safe}"><rect width="${w}" height="${w}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
