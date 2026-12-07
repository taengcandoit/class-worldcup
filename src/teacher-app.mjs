// 우리 반 월드컵 — 선생님 화면
import { Host, ERROR_MESSAGES } from './net.mjs';
import { TeacherSession } from './teacher-session.mjs';
import { PHASES } from './protocol.mjs';
import { $, h, show, getPeerClass, NO_PEER_MESSAGE } from './ui.mjs';

let session = null;
const thumbs = new Map(); // clientId → { version, url } (사진이 바뀔 때만 새로 만듦)

async function start() {
  show($('#startMsg'), false);
  show($('#retryStart'), false);
  $('#joinUrl').textContent = '방을 만드는 중…';
  const PeerClass = getPeerClass();
  if (!PeerClass) return startFailed(NO_PEER_MESSAGE);

  session = new TeacherSession({ host: new Host({ PeerClass }) });
  session.on('change', render);
  try {
    const code = await session.start();
    $('#code').textContent = code;
    const url = new URL('student.html', location.href);
    url.search = `?code=${code}`;
    $('#joinUrl').textContent = `학생 주소: ${url.host}${url.pathname} → 코드 ${code} 입력`;
    $('#closeBtn').disabled = false;
    $('#endBtn').disabled = false;
    render();
  } catch (e) {
    session = null;
    startFailed(ERROR_MESSAGES[e.code] ?? '방을 만들지 못했어요.');
  }
}

function startFailed(text) {
  $('#joinUrl').textContent = '';
  const m = $('#startMsg');
  m.textContent = text;
  show(m, true);
  show($('#retryStart'), true);
}

$('#retryStart').addEventListener('click', start);
$('#closeBtn').addEventListener('click', () => session?.closeSubmissions());
$('#reopenBtn').addEventListener('click', () => session?.reopenSubmissions());
$('#endBtn').addEventListener('click', () => {
  if (!session) return;
  if (!confirm('방을 닫을까요? 학생들의 연결이 끊기고, 받은 작품도 사라져요.')) return;
  session.end();
  session = null;
  for (const t of thumbs.values()) URL.revokeObjectURL(t.url);
  thumbs.clear();
  $('#code').textContent = '····';
  $('#joinUrl').textContent = '방을 닫았어요. 새로고침하면 새 방을 만들 수 있어요.';
  $('#closeBtn').disabled = true;
  $('#endBtn').disabled = true;
  show($('#reopenBtn'), false);
});

// 학생이 있는데 창을 닫거나 새로고침하려 하면 확인
window.addEventListener('beforeunload', e => {
  if (session && session.students.length > 0) { e.preventDefault(); e.returnValue = ''; }
});

function thumbUrl(item) {
  const cached = thumbs.get(item.clientId);
  if (cached && cached.version === item.version) return cached.url;
  if (cached) URL.revokeObjectURL(cached.url);
  const url = URL.createObjectURL(new Blob([item.data], { type: item.mime }));
  thumbs.set(item.clientId, { version: item.version, url });
  return url;
}

function render() {
  if (!session) return;
  const students = session.students;
  const online = new Map(students.map(s => [s.clientId, s.online]));
  const items = session.submissions.list();
  const closed = session.phase === PHASES.CLOSED;

  $('#statOnline').textContent = students.filter(s => s.online).length;
  $('#statSubmitted').textContent = items.length;
  $('#statPhase').textContent = closed ? '마감' : '제출 중';
  show($('#closeBtn'), !closed);
  show($('#reopenBtn'), closed);

  // 지워진 작품의 사진 정리
  const ids = new Set(items.map(i => i.clientId));
  for (const [id, t] of thumbs) if (!ids.has(id)) { URL.revokeObjectURL(t.url); thumbs.delete(id); }

  $('#grid').replaceChildren(...items.map(item =>
    h('div', { class: 'tile' },
      h('img', { src: thumbUrl(item), alt: `${session.nameOf(item.clientId) || item.name} 작품`, loading: 'lazy' }),
      h('div', { class: 'name' },
        h('i', { class: `dot ${online.get(item.clientId) ? 'on' : ''}` }),
        h('span', {}, session.nameOf(item.clientId) || item.name)))));
  show($('#emptyGrid'), items.length === 0);

  const waiting = students.filter(s => !ids.has(s.clientId));
  $('#waiting').replaceChildren(...waiting.map(s =>
    h('span', { class: 'chip' }, h('i', { class: `dot ${s.online ? 'on' : ''}` }), s.name)));
  show($('#emptyWaiting'), waiting.length === 0);
}

start();
