// 우리 반 월드컵 — 학생 화면
import { Client, ERROR_MESSAGES } from './net.mjs';
import { StudentSession } from './student-session.mjs';
import { compressImage, ImageError, IMAGE_MESSAGES } from './image.mjs';
import { PHASES } from './protocol.mjs';
import { $, show, kb, getPeerClass, NO_PEER_MESSAGE, store } from './ui.mjs';

const NAME_KEY = 'class-wc-name';

let session = null;
let joined = null;        // { code, name } 마지막으로 참여한 정보
let previewUrl = null;
let compressing = false;
let localError = null;    // 사진 고르기 단계의 오류(이 기기 안에서 생긴 것)
let lastInfo = null;      // 압축 결과 안내

// ── 시작 ──
const params = new URLSearchParams(location.search);
const codeFromUrl = params.get('code');
if (codeFromUrl && /^\d{4}$/.test(codeFromUrl)) $('#inCode').value = codeFromUrl;
$('#inName').value = store.get(NAME_KEY) ?? '';
($('#inCode').value ? $('#inName') : $('#inCode')).focus();

$('#inCode').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });

$('#joinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const code = $('#inCode').value.trim();
  const name = $('#inName').value.trim();
  if (!/^\d{4}$/.test(code)) return joinError('참여 코드 4자리를 입력해 주세요.');
  if (!name) return joinError('이름을 적어 주세요.');
  await doJoin(code, name);
});

$('#rejoinBtn').addEventListener('click', async () => {
  if (!joined) return location.reload();
  $('#rejoinBtn').disabled = true;
  const r = await doJoin(joined.code, joined.name);
  $('#rejoinBtn').disabled = false;
  if (!r) { $('#endedText').textContent = '다시 참여하지 못했어요. 잠시 후 다시 눌러 주세요.'; }
});

$('#inFile').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  e.target.value = ''; // 같은 사진을 다시 골라도 동작하게
  if (!file || !session) return;
  await pickPhoto(file);
});

$('#retryBtn').addEventListener('click', () => {
  localError = null;
  session?.retry();
  render();
});

function joinError(text) {
  const m = $('#joinMsg');
  m.textContent = text;
  show(m, Boolean(text));
}

async function doJoin(code, name) {
  const PeerClass = getPeerClass();
  if (!PeerClass) { joinError(NO_PEER_MESSAGE); return false; }
  if (!session) {
    session = new StudentSession({ client: new Client({ PeerClass }) });
    session.on('change', render);
  }
  joinError('');
  const btn = $('#joinBtn');
  btn.disabled = true;
  btn.textContent = '들어가는 중…';
  const r = await session.join(code, name);
  btn.disabled = false;
  btn.textContent = '들어가기';
  if (!r.ok) { joinError(r.message); return false; }
  joined = { code, name };
  store.set(NAME_KEY, name);
  history.replaceState(null, '', `?code=${code}`);
  render();
  return true;
}

async function pickPhoto(file) {
  localError = null;
  compressing = true;
  render();
  try {
    const result = await compressImage(file);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(result.blob);
    lastInfo = `${kb(result.originalSize)} → ${kb(result.blob.size)}`;
    const data = await result.blob.arrayBuffer();
    compressing = false;
    session.sendPhoto({ mime: result.mime, data });
  } catch (err) {
    localError = err instanceof ImageError ? err.message : IMAGE_MESSAGES.decode;
  } finally {
    compressing = false;
    render();
  }
}

// ── 그리기 ──
const CONN = {
  connecting: ['wait', '연결 중'],
  online: ['on', '연결됨'],
  reconnecting: ['wait', '다시 연결 중'],
  offline: ['', '연결 끊김'],
  closed: ['', '방 종료'],
  replaced: ['', '다른 창에서 참여 중'],
  idle: ['', '참여 전'],
};

const ENDED = {
  closed: ['선생님이 방을 닫았어요 👋', '오늘 월드컵은 끝났어요. 수고했어요!', false],
  offline: ['연결이 끊겼어요', ERROR_MESSAGES.offline, true],
  replaced: ['다른 창에서 참여 중이에요', '이 기기의 다른 창에서 참여해서 이 창은 연결을 끊었어요. 이 창에서 계속하려면 아래 버튼을 눌러 주세요.', true],
};

function render() {
  if (!session || !joined) return;
  const st = session.state;

  const ended = ENDED[st.connection];
  show($('#joinForm'), false);
  show($('#main'), !ended);
  show($('#ended'), Boolean(ended));
  if (ended) {
    $('#endedTitle').textContent = ended[0];
    $('#endedText').textContent = ended[1];
    show($('#rejoinBtn'), ended[2]);
    $('#rejoinBtn').textContent = st.connection === 'replaced' ? '이 창에서 다시 참여하기' : '다시 참여하기';
    return;
  }

  $('#myName').textContent = st.name ?? joined.name;
  const [dot, label] = CONN[st.connection] ?? CONN.idle;
  const badge = $('#connBadge');
  badge.querySelector('.dot').className = `dot ${dot}`;
  badge.querySelector('span:last-child').textContent = label;
  const connMsg = $('#connMsg');
  connMsg.textContent = st.connection === 'reconnecting' ? '연결이 잠깐 끊겼어요. 다시 연결하는 중이에요…' : '';
  show(connMsg, st.connection === 'reconnecting');

  // 단계 안내
  const info = $('#phaseInfo');
  info.replaceChildren();
  const title = document.createElement('div');
  title.className = 'status-big';
  const text = document.createElement('p');
  text.className = 'sub';
  text.style.margin = '6px 0 0';
  if (st.phase === null) {
    title.textContent = '선생님 화면을 기다리는 중…';
  } else if (st.phase === PHASES.CLOSED) {
    title.textContent = '제출이 마감됐어요';
    text.textContent = st.submitted ? '✅ 내 작품은 잘 제출됐어요. 선생님 화면을 봐 주세요!' : '이번에는 작품을 내지 못했어요. 선생님 화면을 봐 주세요.';
  } else if (st.submitted) {
    title.textContent = '✅ 작품을 냈어요!';
    text.textContent = '다른 사진으로 바꾸고 싶으면 다시 고르면 돼요. 한 사람에 한 작품만 들어가요.';
  } else {
    title.textContent = '작품 사진을 올려 주세요';
    text.textContent = '한 사람에 한 작품만 낼 수 있어요. 큰 사진도 자동으로 줄여서 보내요.';
  }
  info.append(title, text);

  // 미리보기
  const img = $('#preview');
  if (previewUrl && img.src !== previewUrl) img.src = previewUrl;
  show(img, Boolean(previewUrl));

  // 고르기 버튼
  const canPick = st.connection === 'online' && st.phase === PHASES.SUBMIT && st.upload !== 'sending' && !compressing;
  const pick = $('#pickBtn');
  pick.classList.toggle('disabled', !canPick);
  $('#inFile').disabled = !canPick;
  show(pick, st.phase !== PHASES.CLOSED);
  $('#pickLabel').textContent = compressing ? '⏳ 사진 줄이는 중…'
    : st.upload === 'sending' ? '⏳ 보내는 중…'
    : st.submitted ? '📷 다른 사진으로 바꾸기' : '📷 작품 사진 고르기';

  // 결과 안내
  const m = $('#uploadMsg');
  let cls = '', msg = '';
  if (localError) { cls = 'bad'; msg = localError; }
  else if (st.upload === 'error') { cls = 'bad'; msg = st.uploadError; }
  else if (st.notice) { cls = 'warn'; msg = st.notice; }
  else if (st.upload === 'sending') { cls = 'info'; msg = `선생님 컴퓨터로 보내는 중이에요… (${lastInfo ?? ''})`; }
  else if (st.upload === 'sent' && st.submitted) { cls = 'ok'; msg = '선생님 컴퓨터에 도착했어요! 🎉'; }
  m.className = `msg ${cls}`;
  m.textContent = msg;
  show(m, Boolean(msg));

  show($('#retryBtn'), !localError && st.upload === 'error' && session.hasPhotoToRetry
    && st.connection === 'online' && st.phase === PHASES.SUBMIT);
}
