// 우리 반 월드컵 — 선생님 화면
import { Host, ERROR_MESSAGES } from './net.mjs';
import { TeacherSession, VOTE_SECONDS, STAGES, cleanSettings } from './teacher-session.mjs';
import { PHASES } from './protocol.mjs';
import { totalMatches } from './tournament.mjs';
import { makeThumbnail } from './image.mjs';
import { openIdbStore } from './store.mjs';
import { Recovery } from './recovery.mjs';
import { createSound } from './sound.mjs';
import { champCaption, resultFileName, loadPhoto, drawChampion, drawBracket, downloadCanvas } from './result-image.mjs';
import { qrSvg } from './qr.mjs';
import { joinUrl, shortAddress } from './join-link.mjs';
import { $, h, show, getPeerClass, NO_PEER_MESSAGE, store } from './ui.mjs';

const SETTINGS_KEY = 'class-wc-settings';

let session = null;
const thumbs = new Map(); // clientId → { version, url } (사진이 바뀔 때만 새로 만듦)
let lightboxId = null;    // 크게 보고 있는 작품
let animating = false;    // 고른 뒤 효과가 끝날 때까지 다른 클릭 막기
let confettiFor = null;   // 효과를 이미 보여 준 우승 화면
let recovery = null;      // 새로고침 복구용 저장(못 쓰는 브라우저면 null)
let resumeFrom = null;    // 이어서 할 저장 기록
const PICK_ANIMATION_MS = 650;
const FINAL_INTRO_MS = 1600;
const sound = createSound({ storage: store });
let finalFor = null;      // 결승 연출을 이미 보여 준 토너먼트
let lastVote = null;      // { key, state } — 투표 마감 순간 소리용
let lastTick = null;      // 마지막 3초 똑딱 소리를 낸 초
let byeFor = null;        // 소리를 낸 부전승 안내
let savingResult = false; // 결과 이미지 만드는 중
const WHO_MS = 5000;      // 투표 안 한 학생 이름을 보여 주는 시간(#26)
let whoUntil = 0;         // 이 시각까지 이름을 보여 줌
let whoFor = null;        // 이름을 보여 주는 투표(투표가 바뀌면 숨김)

// ── 효과음 켜기/끄기 ──
function renderSound() {
  const on = sound.enabled;
  const btn = $('#soundBtn');
  btn.textContent = on ? '🔊 효과음' : '🔇 효과음 끔';
  btn.setAttribute('aria-pressed', String(on));
  btn.title = on ? '효과음 끄기' : '효과음 켜기';
}
$('#soundBtn').addEventListener('click', () => {
  sound.setEnabled(!sound.enabled);
  renderSound();
  sound.play('pick');
});
renderSound();

function loadSettings() {
  try { return cleanSettings(JSON.parse(store.get(SETTINGS_KEY) ?? '{}')); } catch { return cleanSettings(); }
}

// ── 시작: 저장된 기록이 있으면 이어서 할지 물어봄 ──
async function boot() {
  const db = await openIdbStore();
  recovery = db ? new Recovery({ store: db }) : null;
  const saved = recovery ? await recovery.load() : null;
  const st = saved?.state;
  if (!st || ((st.students?.length ?? 0) === 0 && (st.submissions?.items?.length ?? 0) === 0)) {
    await recovery?.clear();
    recovery?.resume();
    return showStartScreen();
  }
  resumeFrom = saved;
  $('#resumeInfo').textContent = describeSaved(saved);
  show($('#resumeCard'), true);
  document.body.classList.add('choosing'); // 고를 때까지 다른 카드는 숨김
  $('#endBtn').disabled = false; // 고르기 전에도 방 닫기 가능(#23)
  $('#resumeBtn').focus();
}

/** 수업 시작 전 화면(#29): [수업 시작하기]를 누르기 전에는 방을 만들지 않음 */
function showStartScreen() {
  document.body.classList.add('before-start');
  show($('#startCard'), true);
  renderSettings();
  $('#startBtn').focus();
}
$('#startBtn').addEventListener('click', () => {
  if (session) return;
  show($('#startCard'), false);
  document.body.classList.remove('before-start');
  start();
});

function describeSaved({ state, savedAt, photos }) {
  const min = Math.max(0, Math.round((Date.now() - savedAt) / 60000));
  const ago = min < 1 ? '방금' : min < 60 ? `${min}분 전` : `${Math.round(min / 60)}시간 전`;
  const works = (state.submissions?.items ?? []).filter(i => photos.has(i.clientId)).length;
  const t = state.tournament;
  const stage = !t ? (state.submissions?.phase === 'closed' ? '제출 마감' : '제출 받는 중')
    : !state.playing ? '대진표 준비' : t.champion ? '우승 결정' : '진행 중';
  return `${ago} · 참여 코드 ${state.code} · 학생 ${state.students?.length ?? 0}명 · 작품 ${works}개 · ${stage}`;
}

$('#resumeBtn').addEventListener('click', () => {
  show($('#resumeCard'), false);
  document.body.classList.remove('choosing');
  start(resumeFrom);
});
$('#freshBtn').addEventListener('click', async () => {
  if (!confirm('저장된 작품과 진행 기록을 지우고 새로 시작할까요?')) return;
  resumeFrom = null;
  await recovery?.clear();
  recovery?.resume();
  show($('#resumeCard'), false);
  document.body.classList.remove('choosing');
  start();
});

async function start(saved = resumeFrom) {
  show($('#startMsg'), false);
  show($('#retryStart'), false);
  show($('#codeNotice'), false);
  $('#endBtn').disabled = true; // 방이 열릴 때까지
  $('#joinUrl').textContent = saved ? `이전 코드 ${saved.state.code}로 다시 여는 중…` : '방을 만드는 중…';
  const PeerClass = getPeerClass();
  if (!PeerClass) return startFailed(NO_PEER_MESSAGE);

  session = new TeacherSession({
    host: new Host({ PeerClass }),
    settings: loadSettings(),
    // 학생 화면용 작은 사진(작품당 한 번 만들어 학생마다 한 번씩만 보냄)
    makeThumb: item => makeThumbnail(new Blob([item.data], { type: item.mime })),
  });
  let restored = null;
  if (saved) {
    try {
      restored = session.restore(saved.state, saved.photos);
      store.set(SETTINGS_KEY, JSON.stringify(session.settings));
    } catch {
      restored = null; // 기록이 망가졌으면 새 방으로
    }
  }
  session.on('change', () => { render(); recovery?.scheduleSave(session); });
  try {
    const code = await session.start(restored ? { code: saved.state.code } : undefined);
    resumeFrom = null;
    $('#code').textContent = code;
    showJoinQr(code);
    $('#closeBtn').disabled = false;
    $('#endBtn').disabled = false;
    if (saved) {
      const notice = $('#codeNotice');
      if (!restored) {
        notice.className = 'msg warn';
        notice.textContent = '저장된 기록을 읽지 못해서 새 방으로 열었어요.';
      } else if (code !== saved.state.code) {
        notice.className = 'msg warn';
        notice.textContent = `이전 코드 ${saved.state.code}가 아직 사용 중이라 새 코드 ${code}로 열었어요. 학생들에게 새 코드를 알려 주세요(작품과 진행 상황은 그대로예요).`;
      } else {
        notice.className = 'msg ok';
        notice.textContent = `이어서 열었어요(작품 ${restored.works}개). 학생 화면은 잠시 뒤 저절로 다시 연결돼요.`;
      }
      show(notice, true);
    }
    recovery?.saveNow(session);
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

// ── 학생 참여 QR(#21) ──
function showJoinQr(code) {
  const url = joinUrl(code, location.href);
  const short = shortAddress(code, location.href);
  const svg = qrSvg(url, { label: `참여 QR: ${short}` });
  $('#qrBox').innerHTML = svg; // 직접 만든 SVG(숫자와 주소만 들어감)
  $('#qrBox').dataset.url = url;
  $('#qrBig').innerHTML = svg;
  $('#qrBigCode').textContent = code;
  $('#qrBigUrl').textContent = short;
  $('#joinUrl').textContent = `QR을 찍거나 주소창에 ${short}`;
  $('#qrBigBtn').disabled = false;
}
function clearJoinQr() {
  closeQrOverlay();
  for (const id of ['#qrBox', '#qrBig']) $(id).replaceChildren();
  delete $('#qrBox').dataset.url;
  $('#qrBigBtn').disabled = true;
}
function openQrOverlay() {
  if (!session?.code) return;
  closeLightbox();
  show($('#qrOverlay'), true);
  $('#qrCloseBtn').focus();
}
function closeQrOverlay() { show($('#qrOverlay'), false); }
$('#qrBigBtn').addEventListener('click', openQrOverlay);
$('#pQrBtn').addEventListener('click', openQrOverlay);
$('#qrCloseBtn').addEventListener('click', closeQrOverlay);
$('#qrOverlay').addEventListener('click', e => { if (e.target.id === 'qrOverlay') closeQrOverlay(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#qrOverlay').classList.contains('hidden')) closeQrOverlay();
});

// ── 버튼 ──
$('#retryStart').addEventListener('click', () => start());
$('#closeBtn').addEventListener('click', () => session?.closeSubmissions());
$('#reopenBtn').addEventListener('click', () => {
  if (!session) return;
  if (session.stage === STAGES.PREVIEW && !confirm('제출을 다시 받으면 만들어 둔 대진표는 없어져요. 계속할까요?')) return;
  session.reopenSubmissions();
});
$('#makeBtn').addEventListener('click', () => session?.createTournament());
$('#shuffleBtn').addEventListener('click', () => session?.reshuffle());
$('#backBtn').addEventListener('click', () => session?.cancelTournament());
$('#playBtn').addEventListener('click', () => session?.startPlay());

// ── 진행 ──
/** 고른 쪽을 강조한 뒤 done 실행 */
function animatePick(side, done) {
  animating = true;
  sound.play('pick');
  $('#sideA').classList.remove('win', 'lose');
  $('#sideB').classList.remove('win', 'lose');
  $('#sideA').classList.add(side === 'a' ? 'win' : 'lose');
  $('#sideB').classList.add(side === 'b' ? 'win' : 'lose');
  setTimeout(() => {
    animating = false;
    if (session) done();
    render();
  }, PICK_ANIMATION_MS);
}
for (const el of [$('#sideA'), $('#sideB')]) {
  el.addEventListener('click', () => {
    const v = session?.view;
    if (!session || animating || v?.kind !== 'match') return;
    const side = el.dataset.side;
    if (!session.voteMode) return animatePick(side, () => session.pick(side));
    const vote = v.vote;
    // 투표 중: 선생님도 투표하는 경우(짝수)만 한 표 — 화면에는 어느 쪽인지 표시하지 않음
    if (vote?.state === 'open') { if (vote.teacherVotes) session.teacherVote(side); return; }
    // 동점: 선생님이 고름
    if (vote?.state === 'closed' && vote.result.winner === null) animatePick(side, () => session.decideTie(side));
  });
}
$('#vCloseBtn').addEventListener('click', () => session?.closeVoteNow());
// 투표 안 한 학생(#26): TV에 오래 띄우지 않도록 누를 때만 5초 동안
$('#vWhoBtn').addEventListener('click', () => {
  const vote = session?.view?.vote;
  if (!vote) return;
  whoFor = vote.key;
  whoUntil = Date.now() + WHO_MS;
  render();
  clearTimeout(whoTimer);
  whoTimer = setTimeout(render, WHO_MS + 50);
});
let whoTimer = null;
$('#vRevoteBtn').addEventListener('click', () => { if (!animating) session?.revote(); });
$('#vNextBtn').addEventListener('click', () => { if (!animating) session?.next(); });

// 남은 시간 표시(0.2초마다)
function updateVoteTimer() {
  if (!session || $('#pVote').classList.contains('hidden')) return;
  const vote = session.view?.vote;
  if (!vote) return;
  if (vote.state !== 'open') {
    $('#vTime').textContent = vote.interrupted ? '⏸ 투표 멈춤' : '투표 마감';
    $('#vFill').style.width = '0%';
    return;
  }
  const left = Math.max(0, vote.endsAt - Date.now());
  const sec = Math.ceil(left / 1000);
  $('#vTime').textContent = `⏱ ${sec}초`;
  // 마지막 3초는 똑딱
  const tickKey = `${vote.key}:${sec}`;
  if (sec > 0 && sec <= 3 && lastTick !== tickKey) { lastTick = tickKey; sound.play('tick'); }
  $('#vFill').style.width = `${Math.min(100, (left / (vote.seconds * 1000)) * 100)}%`;
}
setInterval(updateVoteTimer, 200);
$('#byeNext').addEventListener('click', () => session?.ackBye());
$('#undoBtn').addEventListener('click', () => { if (!animating) session?.undo(); });
$('#stopBtn').addEventListener('click', () => {
  if (!session) return;
  if (!confirm('진행을 그만할까요? 대진표가 없어지고 작품 목록으로 돌아가요.')) return;
  session.cancelTournament();
});
$('#revealBtn').addEventListener('click', () => session?.revealChampion());
$('#againBtn').addEventListener('click', () => {
  if (!session) return;
  if (!confirm('같은 작품으로 대진을 새로 섞어서 다시 할까요?')) return;
  session.playAgain();
});
$('#listBtn').addEventListener('click', () => session?.cancelTournament());

// ── 결과 이미지 저장(#10) ──
function saveMsg(text, cls = '') {
  const m = $('#saveMsg');
  m.textContent = text;
  m.className = `sub hint ${cls}`;
}
async function saveResult(kind) {
  const s = session;
  const t = s?.tournament;
  if (!t?.champion || savingResult) return;
  savingResult = true;
  for (const id of ['#saveChampBtn', '#saveBracketBtn']) $(id).disabled = true;
  saveMsg('이미지를 만드는 중이에요…');
  const photos = new Map();
  try {
    const date = new Date();
    let canvas;
    let note = '';
    if (kind === 'champion') {
      photos.set(t.champion, await loadPhoto(s.submissions.get(t.champion)));
      const name = champCaption({ label: s.labelOf(t.champion), anonymous: s.settings.anonymous, revealed: s.revealed });
      if (!name) note = ' 익명이라 이름은 넣지 않았어요.';
      canvas = drawChampion({ photo: photos.get(t.champion), name, entryCount: t.entries.length, date });
    } else {
      await Promise.all(t.entries.map(async id => photos.set(id, await loadPhoto(s.submissions.get(id)))));
      if (s.settings.anonymous) note = ' 익명이라 "작품 번호"로 넣었어요.';
      canvas = drawBracket({ tournament: t, labelOf: id => s.labelOf(id), photos, date });
    }
    await downloadCanvas(canvas, resultFileName(kind, date));
    canvas.width = canvas.height = 0; // 메모리 정리
    saveMsg(`✅ 저장했어요. 다운로드 폴더를 확인해 주세요.${note}`, 'ok-text');
  } catch {
    saveMsg('이미지를 만들지 못했어요. 다시 눌러 주세요.', 'bad-text');
  } finally {
    for (const p of photos.values()) p?.close?.();
    savingResult = false;
    for (const id of ['#saveChampBtn', '#saveBracketBtn']) $(id).disabled = false;
  }
}
$('#saveChampBtn').addEventListener('click', () => saveResult('champion'));
$('#saveBracketBtn').addEventListener('click', () => saveResult('bracket'));

// 수업 기록 복사(#11) — 복사가 안 되는 브라우저면 글 상자를 보여 줘서 직접 복사
$('#reportBtn').addEventListener('click', async () => {
  if (!session) return;
  const text = session.lessonReport();
  const box = $('#reportText');
  box.value = text;
  show(box, true);
  try {
    await navigator.clipboard.writeText(text);
    saveMsg('✅ 수업 기록을 복사했어요. GitHub "수업 테스트 기록" 이슈에 붙여 넣고, 학생 의견을 덧붙여 주세요.', 'ok-text');
  } catch {
    box.focus();
    box.select();
    saveMsg('아래 글을 길게 눌러(또는 Ctrl+C) 복사해 주세요.', '');
  }
});

// 결승 시작 연출(잠깐 크게 "결승전!")
function showFinalIntro() {
  const el = $('#finalIntro');
  show(el, true);
  el.classList.remove('go');
  void el.offsetWidth; // 애니메이션 다시 시작
  el.classList.add('go');
  clearTimeout(showFinalIntro.timer);
  showFinalIntro.timer = setTimeout(() => show(el, false), FINAL_INTRO_MS);
}
$('#endBtn').addEventListener('click', async () => {
  if (!session) {
    // "하던 월드컵이 있어요"에서 고르기 전(방이 아직 안 열림): 저장된 기록만 지우고 닫음(#23)
    if (!resumeFrom) return;
    if (!confirm('방을 닫을까요? 저장된 작품과 진행 기록이 지워져요.')) return;
    resumeFrom = null;
    await recovery?.clear();
    show($('#resumeCard'), false);
    document.body.classList.remove('choosing');
    showClosed();
    return;
  }
  if (!confirm('방을 닫을까요? 학생들의 연결이 끊기고, 받은 작품도 사라져요.')) return;
  closeLightbox();
  session.end();
  session = null;
  show($('#finalIntro'), false);
  recovery?.clear(); // 방을 닫으면 저장된 기록도 지움
  for (const t of thumbs.values()) URL.revokeObjectURL(t.url);
  thumbs.clear();
  showClosed();
});

/** 방을 닫은 뒤 화면 */
function showClosed() {
  $('#code').textContent = '····';
  clearJoinQr();
  $('#joinUrl').textContent = '방을 닫았어요. 새로고침하면 [수업 시작하기] 화면이 나와요.';
  for (const id of ['#closeBtn', '#endBtn', '#makeBtn']) $(id).disabled = true;
  show($('#reopenBtn'), false);
  show($('#previewView'), false);
  show($('#playView'), false);
  show($('#setupView'), true);
  show($('#collectView'), true);
  $('#grid').replaceChildren();
  $('#waiting').replaceChildren();
}

// 설정 버튼(보이기/익명, 선생님 클릭/학생 투표, 투표 시간)
$('#voteSecondsSeg').replaceChildren(...VOTE_SECONDS.map(sec =>
  h('button', { type: 'button', dataset: { set: 'voteSeconds', value: String(sec) } }, `${sec}초`)));
$('#settingsCard').addEventListener('click', e => {
  const btn = e.target.closest('button[data-set]');
  if (!btn || btn.disabled) return;
  const key = btn.dataset.set;
  const raw = btn.dataset.value;
  const value = key === 'anonymous' ? raw === 'true' : key === 'voteSeconds' ? Number(raw) : raw;
  if (!session) {
    // 수업 시작 전(#29): 저장만 해 두고 방을 만들 때 그대로 씀
    store.set(SETTINGS_KEY, JSON.stringify(cleanSettings({ ...loadSettings(), [key]: value })));
    renderSettings();
    return;
  }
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
  const st = session?.settings ?? loadSettings(); // 시작 전에는 저장된 설정(#29)
  const locked = session?.stage === STAGES.PLAYING || session?.stage === STAGES.FINISHED;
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

function entryEl(clientId) {
  const item = session.submissions.get(clientId);
  const label = session.labelOf(clientId);
  return h('div', { class: 'entry' },
    h('img', { src: item ? thumbUrl(item) : '', alt: label }),
    h('div', { class: 'entry-name' }, label));
}

function renderPreview() {
  const t = session.tournament;
  const r1 = t.rounds[0];
  $('#previewInfo').textContent = `작품 ${t.entries.length}개 · ${r1.name} ${r1.matches.length}경기`
    + (r1.bye ? ' + 부전승 1' : '') + ` · 전체 ${totalMatches(t.entries.length)}경기`;
  const cards = r1.matches.map((m, i) =>
    h('div', { class: 'match' },
      h('div', { class: 'match-no' }, `${i + 1}경기`),
      h('div', { class: 'match-row' }, entryEl(m.a), h('span', { class: 'vs' }, 'VS'), entryEl(m.b))));
  if (r1.bye) {
    cards.push(h('div', { class: 'match bye' },
      h('div', { class: 'match-no' }, '부전승 — 다음 라운드로 바로 올라가요'),
      h('div', { class: 'match-row' }, entryEl(r1.bye))));
  }
  $('#bracket').replaceChildren(...cards);
}

function setSide(el, clientId) {
  const item = session.submissions.get(clientId);
  const label = session.labelOf(clientId);
  const img = el.querySelector('img');
  if (item) img.src = thumbUrl(item);
  img.alt = `${label} 작품`;
  el.querySelector('.side-name').textContent = label;
  el.setAttribute('aria-label', `${label} 고르기`);
}

function showConfetti() {
  const box = $('#confetti');
  const emojis = ['🎉', '🎊', '⭐', '✨', '🏆', '💛'];
  box.replaceChildren(...Array.from({ length: 40 }, () => {
    const el = h('span', {}, emojis[Math.floor(Math.random() * emojis.length)]);
    el.style.left = `${Math.random() * 100}%`;
    el.style.animationDuration = `${2.5 + Math.random() * 2.5}s`;
    el.style.animationDelay = `${Math.random() * 1.2}s`;
    return el;
  }));
}

function renderPlay() {
  const v = session.view;
  if (!v) return;
  $('#pCode').textContent = `참여 코드 ${session.code}`;
  $('#undoBtn').disabled = !session.canUndo || animating;
  show($('#pMatch'), v.kind === 'match');
  show($('#pTip'), v.kind === 'match');
  show($('#pBye'), v.kind === 'bye');
  show($('#pChamp'), v.kind === 'champion');
  const isFinal = v.kind === 'match' && v.roundName === '결승';
  show($('#pFinal'), isFinal);
  $('#playView').classList.toggle('final', isFinal);
  const tKey = `${session.tournament.entries.join(',')}#${session.tournament.rounds[0]?.matches.map(m => m.a).join(',')}`;
  if (isFinal && finalFor !== tKey) { finalFor = tKey; showFinalIntro(); sound.play('final'); }

  const voting = v.kind === 'match' && Boolean(v.vote);
  show($('#pVote'), voting);
  $('#playView').classList.toggle('voting', voting); // 투표 막대만큼 사진을 조금 낮춤
  $('#pVote').classList.toggle('closed', v.vote?.state === 'closed');
  if (v.kind === 'match') {
    $('#pRound').textContent = `${v.roundName} · ${v.matchIndex} / ${v.matchCount}경기`;
    $('#pProgress').textContent = `전체 ${v.played + 1} / ${v.total}경기`;
    const sides = { a: $('#sideA'), b: $('#sideB') };
    setSide(sides.a, v.a);
    setSide(sides.b, v.b);
    if (!animating) for (const el of Object.values(sides)) el.classList.remove('win', 'lose');
    for (const el of Object.values(sides)) el.querySelector('.side-votes').textContent = '';
    if (v.vote) renderVote(v, sides);
    else {
      for (const el of Object.values(sides)) el.classList.remove('noclick');
      $('#pTip').textContent = '더 마음에 드는 작품을 누르면 다음 라운드로 올라가요.';
    }
  } else if (v.kind === 'bye') {
    const label = session.labelOf(v.bye);
    $('#pRound').textContent = v.roundName;
    $('#pProgress').textContent = '부전승 안내';
    const item = session.submissions.get(v.bye);
    if (item) $('#byeImg').src = thumbUrl(item);
    $('#byeImg').alt = `${label} 작품`;
    $('#byeName').textContent = label;
    $('#byeText').textContent = `${label}은(는) 이번 라운드를 쉬고 다음 라운드로 바로 올라가요.`;
    const byeKey = `${tKey}:${v.roundName}`;
    if (byeFor !== byeKey) { byeFor = byeKey; sound.play('bye'); }
  } else {
    const label = session.labelOf(v.champion);
    $('#pRound').textContent = '결과';
    $('#pProgress').textContent = '모든 경기가 끝났어요';
    const item = session.submissions.get(v.champion);
    if (item) $('#champImg').src = thumbUrl(item);
    $('#champImg').alt = `${label} 작품`;
    $('#champName').textContent = label;
    show($('#revealBtn'), session.settings.anonymous && !session.revealed);
    const key = `${session.tournament.champion}:${session.tournament.rounds.length}`;
    if (confettiFor !== key) { confettiFor = key; showConfetti(); sound.play('fanfare'); saveMsg(''); show($('#reportText'), false); }
  }
}

function renderVote(v, sides) {
  const vote = v.vote;
  const open = vote.state === 'open';
  // 투표가 막 마감되면 결과 공개 소리
  if (lastVote?.key === vote.key && lastVote.state === 'open' && !open && !vote.interrupted) sound.play('reveal');
  lastVote = { key: vote.key, state: vote.state };
  $('#pVote').classList.toggle('paused', Boolean(vote.interrupted));
  const r = vote.result;
  $('#vCount').textContent = `🗳 투표 ${vote.voted} / ${vote.total}`;
  const back = session.students.filter(s => s.online).length;
  $('#vTeacher').textContent = vote.interrupted ? `👥 다시 연결된 학생 ${back} / ${session.students.length}명`
    : !vote.teacherVotes ? ''
    : vote.teacherVoted ? '✅ 선생님도 투표했어요' : '👩‍🏫 학생 수가 짝수라 선생님도 한 표!';
  renderPending(vote, open);
  show($('#vCloseBtn'), open);
  show($('#vRevoteBtn'), !open);
  show($('#vNextBtn'), !open && r.winner !== null);
  const clickable = open ? vote.teacherVotes : r.winner === null;
  for (const el of Object.values(sides)) el.classList.toggle('noclick', !clickable);

  if (open) {
    $('#pTip').textContent = vote.teacherVotes && !vote.teacherVoted
      ? '학생들이 투표하고 있어요. 선생님도 더 마음에 드는 작품을 눌러 투표하세요(어느 쪽인지 화면에 나오지 않아요).'
      : '학생들이 투표하고 있어요. 결과는 투표가 끝나면 공개돼요.';
  } else {
    const cast = r.a + r.b;
    for (const side of ['a', 'b']) {
      const n = r[side];
      sides[side].querySelector('.side-votes').textContent = `${n}표 · ${cast ? Math.round((n / cast) * 100) : 0}%`;
      if (!animating && r.winner) sides[side].classList.add(r.winner === side ? 'win' : 'lose');
    }
    $('#pTip').textContent = vote.interrupted
      ? '새로고침으로 투표가 멈췄어요. 학생 화면은 15초쯤 뒤 저절로 다시 연결돼요. 다 돌아오면 "다시 투표"를 눌러 주세요.'
      : r.winner
        ? `${session.labelOf(v[r.winner])} 승리! "다음 경기"를 눌러 주세요.`
        : '동점이에요! 선생님이 더 마음에 드는 작품을 눌러 주세요.';
  }
  updateVoteTimer();
}

/** 투표 안 한 학생 수(항상)와 이름([누구?]를 누른 뒤 5초만) — #26 */
function renderPending(vote, open) {
  const pending = open && !vote.interrupted ? session.pendingVoters : [];
  $('#vLeft').textContent = pending.length ? `학생 ${pending.length}명 남음` : '';
  show($('#vWhoBtn'), pending.length > 0);
  const showing = pending.length > 0 && whoFor === vote.key && Date.now() < whoUntil;
  const box = $('#vWho');
  show(box, showing);
  if (!showing) { box.replaceChildren(); return; }
  box.replaceChildren(h('b', {}, '🙋 아직 안 한 학생'),
    ...pending.map(p => h('span', { class: `chip ${p.online ? '' : 'off'}` }, p.online ? p.name : `${p.name} (연결 끊김)`)));
}

function render() {
  if (!session) return;
  const playingNow = session.stage === STAGES.PLAYING || session.stage === STAGES.FINISHED;
  if (playingNow && $('#playView').classList.contains('hidden')) window.scrollTo(0, 0); // 진행 화면이 처음 열릴 때
  show($('#setupView'), !playingNow);
  show($('#playView'), playingNow);
  if (playingNow) { closeLightbox(); renderPlay(); return; }
  confettiFor = null;
  finalFor = null;
  byeFor = null;
  show($('#finalIntro'), false);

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

// 옛 학생 링크(?code=)로 들어온 경우에는 방을 열지 않음(첫 화면 위쪽 스크립트가 학생 화면으로 보냄)
if (!window.__toStudent) boot();
