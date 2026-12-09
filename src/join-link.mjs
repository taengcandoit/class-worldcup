// 우리 반 월드컵 — 학생 입장 주소(#21)
//
// QR과 짧은 주소는 같은 주소를 씀: https://(사이트)/1234
// 이 주소는 vercel.json의 rewrites로 학생 화면(student.html)이 열리고, 학생 화면이 주소에서 코드를 읽음.

const CODE_RE = /^\d{4}$/;

/** 학생 입장 주소(QR에 담는 주소) — base는 선생님 화면 주소 */
export function joinUrl(code, base) {
  if (!CODE_RE.test(String(code))) throw new RangeError('참여 코드는 4자리 숫자예요.');
  return new URL(String(code), base).href;
}

/** 주소창에 직접 칠 짧은 주소(https:// 없이): class-worldcup.vercel.app/1234 */
export function shortAddress(code, base) {
  const u = new URL(joinUrl(code, base));
  return `${u.host}${u.pathname}`;
}

/**
 * 주소에서 참여 코드 읽기: ?code=1234 또는 /1234(짧은 주소) → '1234' | null
 * @param {string} href
 */
export function codeFromLocation(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  const q = u.searchParams.get('code');
  if (q !== null) return CODE_RE.test(q) ? q : null;
  const m = u.pathname.match(/\/(\d{4})\/?$/);
  return m ? m[1] : null;
}
