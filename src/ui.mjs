// 우리 반 월드컵 — 화면 공통 도구

export const $ = (sel, root = document) => root.querySelector(sel);

/** 요소 만들기: h('div', { class: 'x', onclick }, '글자', 자식요소…)
 *  글자는 항상 textContent로 들어가서 학생 이름 등에 HTML이 섞여도 안전 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function show(el, visible) { el.classList.toggle('hidden', !visible); }

export function kb(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

/** PeerJS가 불러와졌는지 확인 */
export function getPeerClass() {
  return typeof window.Peer === 'function' ? window.Peer : null;
}

export const NO_PEER_MESSAGE = '연결 도구를 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.';

/** 브라우저 저장소(막혀 있어도 오류 없이) */
export const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* 무시 */ } },
};
