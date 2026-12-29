// 우리 반 월드컵 — 교사(방장) ↔ 학생 사이 메시지 규약
//
// 학생 기기에서 오는 메시지는 믿을 수 없으므로, 교사 쪽은 반드시
// validateClientMessage()를 통과한 메시지만 사용합니다.

export const PEER_PREFIX = 'class-wc-';
export const NAME_MAX = 10;
export const PHOTO_MAX_BYTES = 3 * 1024 * 1024; // 압축 후 사진은 보통 100~900KB
export const PHOTO_MIMES = Object.freeze(['image/webp', 'image/jpeg', 'image/png']);

/** 학생 → 교사 */
export const C2H = Object.freeze({
  HELLO: 'hello',   // { clientId, name }       참여·재접속 인사
  PONG: 'pong',     // { t }                    연결 확인 응답
  PHOTO: 'photo',   // { mime, data }           작품 사진 (#5)
  VOTE: 'vote',     // { matchKey, choice }     투표 (#8)
});

/** 교사 → 학생 */
export const H2C = Object.freeze({
  WELCOME: 'welcome', // { clientId, name }     참여 확인(이름이 겹치면 바뀐 이름)
  PING: 'ping',       // { t }                  연결 확인
  CLOSED: 'closed',   // {}                     방 종료
  REPLACED: 'replaced', // {}                   같은 학생이 다른 창에서 들어와 이 창은 연결 해제
  SYNC: 'sync',       // { phase, submitted }   현재 단계와 내 작품 제출 여부(접속·변경 때마다)
  PHOTO_RESULT: 'photo-result', // { ok, reason? }  사진 받음/거절
  PLAY: 'play',       // { view }               토너먼트 진행 화면(학생별: 내 작품 여부·투표 상태 포함)
  THUMB: 'thumb',     // { key, mime, data }    학생 화면용 작은 사진(학생마다 작품당 한 번만 보냄)
});

/** 학생 화면용 작은 사진 크기 제한 */
export const THUMB_MAX_BYTES = 600 * 1024; // 학생 화면용 사진(긴 변 1080px, 보통 50~280KB) 상한(#35)
export const THUMB_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** 진행 단계 */
export const PHASES = Object.freeze({
  SUBMIT: 'submit',   // 작품 제출 받는 중
  CLOSED: 'closed',   // 제출 마감(토너먼트 준비)
  PLAY: 'play',       // 토너먼트 진행 중
  DONE: 'done',       // 우승 결정
});

/** 사진이 거절된 이유 */
export const PHOTO_REJECT = Object.freeze({
  CLOSED: 'closed',   // 제출 마감됨
  INVALID: 'invalid', // 형식·크기 문제
});

/** 사진 검사에서 나오는 거절 이유들 */
export const PHOTO_INVALID_REASONS = Object.freeze(['bad-mime', 'no-data', 'too-big']);

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// 제어문자·보이지 않는 문자(줄바꿈 포함) — 이름에 섞이면 화면이 깨질 수 있음
// (문자 코드 숫자로 범위를 만들어, 파일을 옮기는 과정에서 표기가 바뀌지 않게 함)
const INVISIBLE_RANGES = [[0x00, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff]];
const INVISIBLE_RE = new RegExp(
  '[' + INVISIBLE_RANGES.map(([a, b]) => String.fromCharCode(a) + '-' + String.fromCharCode(b)).join('') + ']', 'g');

/** 이름 정리: 제어문자 제거, 공백 하나로, 앞뒤 공백 제거, 10자 제한 */
export function normalizeName(raw) {
  if (typeof raw !== 'string') return '';
  // 줄바꿈·탭 등 공백류는 먼저 띄어쓰기 하나로 바꾸고, 남은 보이지 않는 문자는 지움
  return [...raw.normalize('NFC').replace(/\s+/g, ' ').replace(INVISIBLE_RE, '').trim()]
    .slice(0, NAME_MAX).join('').trim();
}

export function isValidCode(code) {
  return typeof code === 'string' && /^\d{4}$/.test(code);
}

export function isValidClientId(id) {
  return typeof id === 'string' && CLIENT_ID_RE.test(id);
}

/** 겹치지 않는 이름 만들기: 김민수 → 김민수(2) → 김민수(3) … */
export function uniqueName(base, takenNames) {
  if (!takenNames.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}(${n})`;
    if (!takenNames.has(candidate)) return candidate;
  }
}

function toArrayBuffer(data) {
  if (data instanceof ArrayBuffer) return data;
  if (ArrayBuffer.isView(data)) return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  return null;
}

const fail = reason => ({ ok: false, reason });

/**
 * 학생이 보낸 메시지 검사. 통과하면 정리된 새 객체를 돌려줌.
 * @returns {{ ok: true, msg: object } | { ok: false, reason: string }}
 */
export function validateClientMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return fail('not-object');

  switch (msg.type) {
    case C2H.HELLO: {
      if (!isValidClientId(msg.clientId)) return fail('bad-client-id');
      const name = normalizeName(msg.name);
      if (!name) return fail('bad-name');
      return { ok: true, msg: { type: C2H.HELLO, clientId: msg.clientId, name } };
    }
    case C2H.PONG: {
      if (!Number.isFinite(msg.t)) return fail('bad-time');
      return { ok: true, msg: { type: C2H.PONG, t: msg.t } };
    }
    case C2H.PHOTO: {
      if (!PHOTO_MIMES.includes(msg.mime)) return fail('bad-mime');
      const data = toArrayBuffer(msg.data);
      if (!data || data.byteLength === 0) return fail('no-data');
      if (data.byteLength > PHOTO_MAX_BYTES) return fail('too-big');
      return { ok: true, msg: { type: C2H.PHOTO, mime: msg.mime, data } };
    }
    case C2H.VOTE: {
      if (typeof msg.matchKey !== 'string' || msg.matchKey.length === 0 || msg.matchKey.length > 64) return fail('bad-match');
      if (msg.choice !== 'a' && msg.choice !== 'b') return fail('bad-choice');
      return { ok: true, msg: { type: C2H.VOTE, matchKey: msg.matchKey, choice: msg.choice } };
    }
    default:
      return fail('unknown-type');
  }
}

/** 학생 기기 고유 ID 만들기 */
export function makeClientId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID().replace(/-/g, '');
  let id = '';
  while (id.length < 24) id += Math.random().toString(36).slice(2);
  return id.slice(0, 24);
}
