// 우리 반 월드컵 — 선생님 화면
import { Host, ERROR_MESSAGES } from './net.mjs';
import { TeacherSession, VOTE_SECONDS, STAGES, cleanSettings } from './teacher-session.mjs';
import { PHASES } from './protocol.mjs';
import { totalMatches } from './tournament.mjs';
import { $, h, show, getPeerClass, NO_PEER_MESSAGE, store } from './ui.mjs';

const SETTINGS_KEY = 'class-wc-settings';

let session = null;
const thumbs = new Map(); // clientId → { version, url } (사진이 바뀔 때만 새로 만듦)
let lightboxId = null;    // 크게 보고 있는 작품

function loadSettings() {
  try { return cleanSettings(JSON.parse(store.get(SETTINGS_KEY) ?? '{}')); } catch { return cleanSettings(); }
}

async function start() {
  show($('#startMsg'), false);
  show($('#retryStart'), false);
  $('#joinUrl').textContent = '방을 만드는 중…';
  const PeerClass = getPeerClass();
  if (!PeerClass) return startFailed(NO_PEER_MESSAGE);

  session = new TeacherSession({ host: new Host({ PeerClass }), settings: loadSettings() });
  session.on('change', render);
  try {
    const code = await session.start();
    $('#code').textContent = code;
    const url = new URL('student.html', location.href);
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

// ── 버튼 ──
$('#retryStart').addEventListener('click', start);
$('#closeBtn').addEventListener('click', () => session?.closeSubmissions());
$('#reopenBtn').addEventListener('click', () => {
  if (!session) return;
  if (session.stage === STAGES.PREVIEW && !confirm('제출을 다시 받으면 만들어 둔 대진표는 없어져요. 계속할까요?')) return;
  session.reopenSubmissions();
});
$('#makeBtn').addEventListener('click', () => session?.createTournament());
$('#shuffleBtn').addEventListener('click', () => session?.reshuffle());
$('#backBtn').addEventListener('click', () => session?.cancelTournament());
$('#endBtn').addEventListener('click', () => {
  if (!session) return;
  if (!confirm('방을 닫을까요? 학생들의 연결이 끊기고, 받은 작품도 사라져요.')) return;
  closeLightbox();
  session.end();
  session = null;
  for (const t of thumbs.values()) URL.revokeObjectURL(t.url);
  thumbs.clear();
  $('#code').textContent = '····';
  $('#joinUrl').textContent = '방을 닫았어요. 새로고침하면 새 방을 만들 수 있어요.';
  for (const id of ['#closeBtn', '#endBtn', '#makeBtn']) $(id).disabled = true;
  show($('#reopenBtn'), false);
  show($('#previewView'), false);
  show($('#collectView'), true);
  $('#grid').replaceChildren();
  $('#waiting').replaceChildren();
});

// 설정 버튼(보이기/익명, 선생님 클릭/학생 투표, 투표 시간)
$('#voteSecondsSeg').replaceChildren(...VOTE_SECONDS.map(sec =>
  h('button', { type: 'button', dataset: { set: 'voteSeconds', value: String(sec) } }, `${sec}초`)));
$('#settingsCard').addEventListener('click', e => {
  const btn = e.target.closest('button[data-set]');
  if (!btn || !session || btn.disabled) return;
  const key = btn.dataset.set;
  const raw = btn.dataset.value;
  const value = key === 'anonymous' ? raw === 'true' : key === 'voteSeconds' ? Number(raw) : raw;
  const next = session.updateSettings({ [key]: value });
  store.set(SETTINGS_KEY, JSON.stringify(next));
});

// 학생이 있는데 창을 닫거나 새로고침하려 하면 확인
window.addEventListener('beforeunload', e => {
  if (session && session.students.length > 0) { e.preventDefault(); e.returnValue = ''; }
});

// ── 작품 크게 보기 ──
function openLightbox(clientId) {
  lightboxId = clientId;
  show($('#lightbox'), true);
  renderLightbox();
  $('#lbClose').focus();
}
function closeLightbox() {
  lightboxId = null;
  show($('#lightbox'), false);
}
function stepLightbox(dir) {
  const items = session?.submissions.list() ?? [];
  const i = items.findIndex(x => x.clientId === lightboxId);
  if (i === -1 || items.length === 0) return closeLightbox();
  lightboxId = items[(i + dir + items.length) % items.length].clientId;
  renderLightbox();
}
function renderLightbox() {
  if (lightboxId === null || !session) return;
  const items = session.submissions.list();
  const i = items.findIndex(x => x.clientId === lightboxId);
  if (i === -1) return closeLightbox(); // 지워졌거나 방이 닫힘
  const item = items[i];
  const name = session.nameOf(item.clientId) || item.name;
  $('#lbImg').src = thumbUrl(item);
  $('#lbImg').alt = `${name} 작품`;
  $('#lbName').textContent = name;
  $('#lbIndex').textContent = `${i + 1} / ${items.length}`;
  $('#lbDelete').disabled = session.stage !== STAGES.COLLECT;
  $('#lbPrev').disabled = $('#lbNext').disabled = items.length < 2;
}
$('#lbClose').addEventListener('click', closeLightbox);
$('#lbPrev').addEventListener('click', () => stepLightbox(-1));
$('#lbNext').addEventListener('click', () => stepLightbox(1));
$('#lightbox').addEventListener('click', e => { if (e.target.id === 'lightbox') closeLightbox(); });
$('#lbDelete').addEventListener('click', () => {
  if (!session || lightboxId === null) return;
  const name = session.nameOf(lightboxId) || session.submissions.get(lightboxId)?.name || '';
  if (!confirm(`${name}의 작품을 지울까요? 학생 화면에 다시 올려 달라는 안내가 가요.`)) return;
  const items = session.submissions.list();
  const i = items.findIndex(x => x.clientId === lightboxId);
  const nextItem = items[i + 1] ?? items[i - 1] ?? null;
  // 지우면 바로 화면이 다시 그려지므로, 다음에 볼 작품을 먼저 정해 둠
  const target = lightboxId;
  lightboxId = nextItem ? nextItem.clientId : null;
  if (!session.removeSubmission(target)) { lightboxId = target; return; }
  if (lightboxId === null) closeLightbox();
});
document.addEventListener('keydown', e => {
  if (lightboxId === null) return;
  if (e.key === 'Escape') closeLightbox();
  else if (e.key === 'ArrowLeft') stepLightbox(-1);
  else if (e.key === 'ArrowRight') stepLightbox(1);
});

// ── 그리기 ──
function thumbUrl(item) {
  const cached = thumbs.get(item.clientId);
  if (cached && cached.version === item.version) return cached.url;
  if (cached) URL.revokeObjectURL(cached.url);
  const url = URL.createObjectURL(new Blob([item.data], { type: item.mime }));
  thumbs.set(item.clientId, { version: item.version, url });
  return url;
}

function renderSettings() {
  const st = session.settings;
  const locked = false; // 진행이 시작되면(#7) 잠금
  for (const btn of document.querySelectorAll('#settingsCard button[data-set]')) {
    const cur = String(st[btn.dataset.set]);
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', String(cur === btn.dataset.value));
    btn.disabled = locked;
  }
  show($('#voteSecondsRow'), st.mode === 'vote');
  $('#settingsHint').textContent = st.mode === 'vote'
    ? `경기마다 ${st.voteSeconds}초 동안 학생들이 투표해요. 모두 투표하면 바로 넘어가고, 결과는 시간이 끝난 뒤 공개돼요. 투표하는 학생 수가 짝수면 선생님도 함께 투표해요.`
    : '선생님이 화면에서 더 마음에 드는 작품을 눌러 고르면 다음 라운드로 올라가요.';
}

function entryEl(clientId, anonymous, index) {
  const item = session.submissions.get(clientId);
  const label = anonymous ? `작품 ${index}` : (session.nameOf(clientId) || item?.name || '');
  return h('div', { class: 'entry' },
    h('img', { src: item ? thumbUrl(item) : '', alt: label }),
    h('div', { class: 'entry-name' }, label));
}

function renderPreview() {
  const t = session.tournament;
  const r1 = t.rounds[0];
  const anon = session.settings.anonymous;
  // 익명일 때 쓰는 번호: 대진표 순서대로 1, 2, 3…
  const order = [...r1.matches.flatMap(m => [m.a, m.b]), ...(r1.bye ? [r1.bye] : [])];
  const num = id => order.indexOf(id) + 1;

  $('#previewInfo').textContent = `작품 ${t.entries.length}개 · ${r1.name} ${r1.matches.length}경기`
    + (r1.bye ? ' + 부전승 1' : '') + ` · 전체 ${totalMatches(t.entries.length)}경기`;
  const cards = r1.matches.map((m, i) =>
    h('div', { class: 'match' },
      h('div', { class: 'match-no' }, `${i + 1}경기`),
      h('div', { class: 'match-row' }, entryEl(m.a, anon, num(m.a)), h('span', { class: 'vs' }, 'VS'), entryEl(m.b, anon, num(m.b)))));
  if (r1.bye) {
    cards.push(h('div', { class: 'match bye' },
      h('div', { class: 'match-no' }, '부전승 — 다음 라운드로 바로 올라가요'),
      h('div', { class: 'match-row' }, entryEl(r1.bye, anon, num(r1.bye)))));
  }
  $('#bracket').replaceChildren(...cards);
}

function render() {
  if (!session) return;
  const students = session.students;
  const online = new Map(students.map(s => [s.clientId, s.online]));
  const items = session.submissions.list();
  const closed = session.phase === PHASES.CLOSED;
  const preview = session.stage === STAGES.PREVIEW;

  $('#statOnline').textContent = students.filter(s => s.online).length;
  $('#statSubmitted').textContent = items.length;
  $('#statPhase').textContent = preview ? '대진 준비' : closed ? '마감' : '제출 중';
  show($('#closeBtn'), !closed);
  show($('#reopenBtn'), closed);
  $('#makeBtn').disabled = !session.canCreateTournament || preview;
  show($('#makeBtn'), !preview);
  $('#makeHint').textContent = preview ? '대진표를 확인하고, 마음에 안 들면 다시 섞을 수 있어요.'
    : session.canCreateTournament ? `작품 ${items.length}개로 토너먼트를 만들 수 있어요. 만들면 제출이 자동으로 마감돼요.`
    : '작품이 2개 이상 모이면 토너먼트를 만들 수 있어요.';
  renderSettings();

  // 지워진 작품의 사진 정리
  const ids = new Set(items.map(i => i.clientId));
  for (const [id, t] of thumbs) if (!ids.has(id)) { URL.revokeObjectURL(t.url); thumbs.delete(id); }

  show($('#collectView'), !preview);
  show($('#previewView'), preview);
  if (preview) { closeLightbox(); renderPreview(); return; }

  $('#grid').replaceChildren(...items.map(item => {
    const name = session.nameOf(item.clientId) || item.name;
    return h('button', { type: 'button', class: 'tile', title: `${name} 작품 크게 보기`, onclick: () => openLightbox(item.clientId) },
      h('img', { src: thumbUrl(item), alt: `${name} 작품`, loading: 'lazy' }),
      h('div', { class: 'name' },
        h('i', { class: `dot ${online.get(item.clientId) ? 'on' : ''}` }),
        h('span', {}, name)));
  }));
  show($('#emptyGrid'), items.length === 0);

  const waiting = students.filter(s => !ids.has(s.clientId));
  $('#waiting').replaceChildren(...waiting.map(s =>
    h('span', { class: 'chip' }, h('i', { class: `dot ${s.online ? 'on' : ''}` }), s.name)));
  show($('#emptyWaiting'), waiting.length === 0);

  renderLightbox();
}

start();
