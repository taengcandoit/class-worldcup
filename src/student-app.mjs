// 우리 반 월드컵 — 학생 화면
import { Client, ERROR_MESSAGES } from './net.mjs';
import { StudentSession } from './student-session.mjs';
import { compressImage, openImage, fitSize, MAX_SIDE, ImageError, IMAGE_MESSAGES } from './image.mjs';
import {
  DETECT_SIDE, WARP_SOURCE_SIDE, detectPaper, toGray, scaleCorners, orderCorners, isConvex,
  clampPoint, outputSize, warpQuad,
} from './scan.mjs';
import { FACING, cameraConstraints, nextFacing, cameraError, shotSize, drawFrame, stopStream } from './camera.mjs';
import { PHASES } from './protocol.mjs';
import { $, show, kb, getPeerClass, NO_PEER_MESSAGE, store } from './ui.mjs';
import { codeFromLocation } from './join-link.mjs';

const NAME_KEY = 'class-wc-name';

let session = null;
let joined = null;        // { code, name } 마지막으로 참여한 정보
let previewUrl = null;
let compressing = false;
let localError = null;    // 사진 고르기 단계의 오류(이 기기 안에서 생긴 것)
let lastInfo = null;      // 압축 결과 안내

// ── 시작 ──
// QR·짧은 주소(/1234) 또는 ?code=1234 로 들어오면 코드를 미리 채움
const codeFromUrl = codeFromLocation(location.href);
if (codeFromUrl) $('#inCode').value = codeFromUrl;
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
  await openScan(file); // 네 모서리 맞추기 화면을 거쳐서 보냄(#28)
});

for (const btn of [$('#voteA'), $('#voteB')]) {
  btn.addEventListener('click', () => {
    if (session?.vote(btn.dataset.choice)) render();
  });
}

// 투표 남은 시간(0.2초마다)
setInterval(() => {
  const vote = session?.state.play?.vote;
  if (!vote || $('#playVote').classList.contains('hidden')) return;
  if (vote.state !== 'open') { $('#pvTime').textContent = vote.interrupted ? '⏸ 투표 멈춤' : '투표 마감'; $('#pvFill').style.width = '0%'; return; }
  const left = Math.max(0, vote.deadline - Date.now());
  $('#pvTime').textContent = `⏱ ${Math.ceil(left / 1000)}초`;
  $('#pvFill').style.width = `${Math.min(100, (left / ((vote.seconds || 20) * 1000)) * 100)}%`;
}, 200);

// 받은 작은 사진 → 화면에 쓸 주소(한 번 만든 것은 다시 씀)
const thumbUrls = new Map();
function thumbUrl(key) {
  if (!key || !session) return null;
  let url = thumbUrls.get(key);
  if (url) return url;
  const t = session.getThumb(key);
  if (!t) return null;
  url = URL.createObjectURL(new Blob([t.data], { type: t.mime }));
  thumbUrls.set(key, url);
  return url;
}
/** 방이 닫히면 화면에 쓰던 사진 주소를 모두 풀어 메모리 정리 */
function releaseImages() {
  for (const url of thumbUrls.values()) URL.revokeObjectURL(url);
  thumbUrls.clear();
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
  closeZoom();
  for (const id of ['#preview', '#thumbA', '#thumbB', '#playThumb', '#zoomImg']) $(id)?.removeAttribute('src');
}
const ZOOM_BTN = { thumbA: '#zoomA', thumbB: '#zoomB', playThumb: '#zoomPlay' };
function setThumb(img, entry) {
  const url = thumbUrl(entry?.thumb);
  if (url && img.getAttribute('src') !== url) {
    if (zoomFrom === img.id) closeZoom(); // 크게 보던 작품이 바뀌면 닫음
    img.src = url;
  }
  img.alt = entry ? `${entry.label} 작품` : '';
  img.dataset.label = entry?.label ?? '';
  show(img, Boolean(url));
  show($(ZOOM_BTN[img.id]), Boolean(url));
}

// ── 작품 크게 보기(#25): 🔍 → 화면 가득, 닫으면 바로 투표할 수 있음 ──
let zoomFrom = null; // 크게 보고 있는 사진 칸(thumbA·thumbB·playThumb)
function openZoom(imgId) {
  const img = document.getElementById(imgId);
  const src = img?.getAttribute('src');
  if (!src) return;
  zoomFrom = imgId;
  $('#zoomImg').src = src;
  $('#zoomImg').alt = img.alt;
  $('#zoomLabel').textContent = img.dataset.label || '';
  show($('#zoomView'), true);
  $('#zoomClose').focus();
}
function closeZoom() {
  if (zoomFrom === null) return;
  zoomFrom = null;
  show($('#zoomView'), false);
}
for (const btn of document.querySelectorAll('.zoom-btn')) btn.addEventListener('click', () => openZoom(btn.dataset.zoom));
$('#zoomClose').addEventListener('click', closeZoom);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeZoom(); });

// ── 바로 찍기(#27): 화면 안 카메라 → 찍기 → 다시 찍기 / 이 사진 보내기 ──
let camStream = null;          // 켜져 있는 카메라
let camFacing = FACING.BACK;   // 처음엔 뒤쪽 카메라(없으면 있는 카메라)
let camShot = null;            // 찍은 사진 { blob, url }
let camOpen = false;
let camTry = 0;                // 카메라를 켜는 도중 닫거나 바꾸면 늦게 온 결과는 버림

function camAvailable() {
  return window.isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function';
}
async function openCamera() {
  if (!session || camOpen || $('#camBtn').disabled) return;
  if (!camAvailable()) {
    localError = cameraError(null, { secure: window.isSecureContext, supported: Boolean(navigator.mediaDevices?.getUserMedia) });
    render();
    return;
  }
  localError = null;
  camOpen = true;
  show($('#camView'), true);
  setCamReview(false);
  await startCamera();
}
async function startCamera() {
  const myTry = ++camTry;
  stopStream(camStream);
  camStream = null;
  $('#camShot').disabled = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(cameraConstraints(camFacing));
  } catch (err) {
    if (myTry !== camTry || !camOpen) return;
    closeCamera();
    localError = cameraError(err); // 사진첩에서 고르기 버튼 바로 위에 안내
    render();
    return;
  }
  if (myTry !== camTry || !camOpen) { stopStream(stream); return; }
  camStream = stream;
  const video = $('#camVideo');
  video.srcObject = stream;
  try { await video.play(); } catch { /* 자동 재생이 막혀도 화면은 나옴 */ }
  $('#camView').dataset.facing = camFacing;
  $('#camShot').disabled = false;
  $('#camShot').focus();
}
function setCamReview(review) {
  $('#camView').classList.toggle('review', review);
  show($('#camVideo'), !review);
  show($('#camShotImg'), review);
  show($('#camRetake'), review);
  show($('#camUse'), review);
}
function clearShot() {
  if (camShot) URL.revokeObjectURL(camShot.url);
  camShot = null;
  $('#camShotImg').removeAttribute('src');
}
function closeCamera() {
  if (!camOpen) return;
  camOpen = false;
  camTry++;
  stopStream(camStream);
  camStream = null;
  $('#camVideo').srcObject = null;
  clearShot();
  setCamReview(false);
  show($('#camView'), false);
}
async function takeShot() {
  const video = $('#camVideo');
  if (!camStream || !video.videoWidth) return;
  const { width, height } = shotSize(video.videoWidth, video.videoHeight);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  drawFrame(canvas.getContext('2d'), video, width, height);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
  canvas.width = canvas.height = 0;
  if (!blob || !camOpen) return;
  clearShot();
  camShot = { blob, url: URL.createObjectURL(blob) };
  $('#camShotImg').src = camShot.url;
  setCamReview(true);
  $('#camUse').focus();
}
$('#camBtn').addEventListener('click', openCamera);
$('#camClose').addEventListener('click', closeCamera);
$('#camShot').addEventListener('click', takeShot);
$('#camRetake').addEventListener('click', () => { clearShot(); setCamReview(false); $('#camShot').focus(); });
$('#camSwitch').addEventListener('click', () => { camFacing = nextFacing(camFacing); startCamera(); });
$('#camUse').addEventListener('click', async () => {
  if (!camShot) return;
  const file = new File([camShot.blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' });
  closeCamera();
  await openScan(file); // 사진첩 사진과 똑같이 네 모서리 맞추기 → 줄여서 보냄(#28)
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && camOpen) closeCamera(); });

// ── 네 모서리 맞춰 펴기(#28): 종이를 자동으로 찾아 점 4개 → 끌어서 조정 → 펴서/그대로 보내기 ──
let scan = null; // { file, canvas, w, h, corners, found, busy }
let scanDrag = null; // { i, pointerId, dx, dy }
let scanTry = 0;
const SCAN_HINT = {
  found: '종이 귀퉁이를 찾아 점을 놓았어요. 어긋난 점은 끌어서 맞춰 주세요.',
  missing: '종이를 찾지 못했어요. 네 점을 끌어서 종이 귀퉁이에 맞춰 주세요.',
  bad: '네 점이 네모 모양이 되게 놓아 주세요.',
};

async function openScan(file) {
  if (!session || $('#camBtn').disabled) return;
  const myTry = ++scanTry;
  localError = null;
  let source;
  try {
    source = await openImage(file);
  } catch (err) {
    localError = err instanceof ImageError ? err.message : IMAGE_MESSAGES.decode;
    render();
    return;
  }
  if (myTry !== scanTry || !session) { source.close?.(); return; }
  const srcW = source.width || source.naturalWidth, srcH = source.height || source.naturalHeight;
  // 펼 때 쓸 사진(너무 크면 긴 변 2560px로)
  const { width: w, height: h } = fitSize(srcW, srcH, WARP_SOURCE_SIDE);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, w, h);
  source.close?.();
  // 종이 찾기는 작은 사진으로
  const small = fitSize(w, h, DETECT_SIDE);
  const sc = document.createElement('canvas');
  sc.width = small.width;
  sc.height = small.height;
  const sctx = sc.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(canvas, 0, 0, small.width, small.height);
  const gray = toGray(sctx.getImageData(0, 0, small.width, small.height).data, small.width, small.height);
  sc.width = sc.height = 0;
  const found = detectPaper(gray, small.width, small.height);
  closeScan();
  scan = {
    file, canvas, w, h, found: found.found, busy: false,
    corners: scaleCorners(found.corners, w / small.width, h / small.height),
  };
  canvas.className = 'scan-img';
  $('#scanStage').prepend(canvas);
  $('#scanSvg').setAttribute('viewBox', `0 0 ${w} ${h}`);
  $('#scanView').dataset.found = String(found.found);
  show($('#scanView'), true);
  layoutScan();
  drawScan();
  $('#scanFlat').focus();
}

function closeScan() {
  scanDrag = null;
  if (!scan) return;
  scan.canvas.remove();
  scan.canvas.width = scan.canvas.height = 0;
  scan = null;
  show($('#scanLoupe'), false);
  show($('#scanView'), false);
}

/** 사진이 화면 안에 꽉 차게(비율 유지) */
function layoutScan() {
  if (!scan) return;
  const area = $('#scanArea');
  const cs = getComputedStyle(area);
  const aw = area.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const ah = area.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const k = Math.max(0.01, Math.min(aw / scan.w, ah / scan.h));
  $('#scanStage').style.width = `${Math.floor(scan.w * k)}px`;
  $('#scanStage').style.height = `${Math.floor(scan.h * k)}px`;
}
window.addEventListener('resize', layoutScan);

function drawScan() {
  if (!scan) return;
  const { corners, w, h } = scan;
  $('#scanPoly').setAttribute('points', corners.map(p => `${p.x},${p.y}`).join(' '));
  for (const btn of document.querySelectorAll('.scan-handle')) {
    const p = corners[btn.dataset.i];
    btn.style.left = `${(p.x / w) * 100}%`;
    btn.style.top = `${(p.y / h) * 100}%`;
    btn.dataset.x = p.x.toFixed(1);
    btn.dataset.y = p.y.toFixed(1);
  }
  const ok = isConvex(orderCorners(corners));
  $('#scanView').classList.toggle('bad', !ok);
  const hint = $('#scanHint');
  hint.textContent = !ok ? SCAN_HINT.bad : scan.found ? SCAN_HINT.found : SCAN_HINT.missing;
  hint.classList.toggle('warn', !ok || !scan.found);
  $('#scanFlat').disabled = !ok || scan.busy;
  $('#scanPlain').disabled = scan.busy;
  $('#scanCancel').disabled = scan.busy;
  $('#scanFlat').textContent = scan.busy ? '⏳ 펴는 중…' : '✨ 펴서 보내기';
}

/** 확대 보기: 옮기는 점 주변을 크게(손가락에 가려도 귀퉁이가 보이게) */
function drawLoupe(i) {
  if (!scan) return;
  const p = scan.corners[i];
  const loupe = $('#scanLoupe');
  const ctx = loupe.getContext('2d');
  const stageW = $('#scanStage').clientWidth || scan.w;
  const zoom = 3 * (stageW / scan.w); // 화면에 보이는 크기의 3배
  const half = loupe.width / 2 / zoom;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, loupe.width, loupe.height);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(scan.canvas, p.x - half, p.y - half, half * 2, half * 2, 0, 0, loupe.width, loupe.height);
  ctx.strokeStyle = '#ff4d6d';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(loupe.width / 2, 0); ctx.lineTo(loupe.width / 2, loupe.height);
  ctx.moveTo(0, loupe.height / 2); ctx.lineTo(loupe.width, loupe.height / 2);
  ctx.stroke();
  // 점이 왼쪽 위에 있으면 확대 보기는 오른쪽에(가리지 않게)
  loupe.classList.toggle('right', p.x < scan.w * 0.5 && p.y < scan.h * 0.5);
  show(loupe, true);
}

/** 화면 위치 → 사진 좌표 */
function toImagePoint(clientX, clientY) {
  const r = $('#scanStage').getBoundingClientRect();
  return { x: ((clientX - r.left) / r.width) * scan.w, y: ((clientY - r.top) / r.height) * scan.h };
}

/** 점을 다 옮긴 뒤 순서 정리(꼬인 사각형 방지) */
function settleCorners() {
  if (!scan) return;
  scan.corners = orderCorners(scan.corners);
  drawScan();
}

for (const btn of document.querySelectorAll('.scan-handle')) {
  const i = Number(btn.dataset.i);
  btn.addEventListener('pointerdown', e => {
    if (!scan || scan.busy) return;
    e.preventDefault();
    btn.setPointerCapture?.(e.pointerId);
    const at = toImagePoint(e.clientX, e.clientY);
    const p = scan.corners[i];
    scanDrag = { i, pointerId: e.pointerId, dx: p.x - at.x, dy: p.y - at.y };
    btn.classList.add('active');
    drawLoupe(i);
  });
  btn.addEventListener('pointermove', e => {
    if (!scan || scanDrag?.pointerId !== e.pointerId || scanDrag.i !== i) return;
    const at = toImagePoint(e.clientX, e.clientY);
    scan.corners[i] = clampPoint({ x: at.x + scanDrag.dx, y: at.y + scanDrag.dy }, scan.w, scan.h);
    drawScan();
    drawLoupe(i);
  });
  const end = e => {
    if (scanDrag?.pointerId !== e.pointerId) return;
    scanDrag = null;
    btn.classList.remove('active');
    show($('#scanLoupe'), false);
    settleCorners();
  };
  btn.addEventListener('pointerup', end);
  btn.addEventListener('pointercancel', end);
  // 화살표 키로도 옮김(Shift를 누르면 크게)
  btn.addEventListener('keydown', e => {
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!scan || !move || scan.busy) return;
    e.preventDefault();
    const step = Math.min(scan.w, scan.h) * (e.shiftKey ? 0.05 : 0.01);
    const p = scan.corners[i];
    scan.corners[i] = clampPoint({ x: p.x + move[0] * step, y: p.y + move[1] * step }, scan.w, scan.h);
    drawScan();
    drawLoupe(i);
  });
  btn.addEventListener('keyup', e => { if (e.key.startsWith('Arrow')) show($('#scanLoupe'), false); });
  btn.addEventListener('blur', () => { show($('#scanLoupe'), false); settleCorners(); });
}

$('#scanCancel').addEventListener('click', () => { scanTry++; closeScan(); });
$('#scanPlain').addEventListener('click', async () => {
  if (!scan || scan.busy) return;
  const { file } = scan;
  closeScan();
  await pickPhoto(file); // 지금까지처럼 사진 전체를 줄여서 보냄
});
$('#scanFlat').addEventListener('click', async () => {
  if (!scan || scan.busy) return;
  const corners = orderCorners(scan.corners);
  if (!isConvex(corners)) return;
  scan.busy = true;
  drawScan();
  await new Promise(r => setTimeout(r, 30)); // "펴는 중…"이 먼저 보이게
  const { canvas, w, h } = scan;
  const { width, height } = outputSize(corners, MAX_SIDE);
  const pixels = warpQuad({ data: canvas.getContext('2d').getImageData(0, 0, w, h).data, width: w, height: h }, corners, width, height);
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  out.getContext('2d').putImageData(new ImageData(pixels, width, height), 0, 0);
  const blob = await new Promise(resolve => out.toBlob(resolve, 'image/jpeg', 0.95));
  out.width = out.height = 0;
  closeScan();
  if (!blob) { localError = IMAGE_MESSAGES.decode; render(); return; }
  await pickPhoto(new File([blob], `scan-${Date.now()}.jpg`, { type: 'image/jpeg' }));
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && scan && !scan.busy) { scanTry++; closeScan(); } });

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
    // 선생님 화면이 새로고침되어도 돌아올 때까지 넉넉히(약 3분) 다시 연결을 시도
    session = new StudentSession({ client: new Client({ PeerClass, maxRetries: 60 }) });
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
  // 짧은 주소(/1234)로 들어왔어도 새로고침하면 같은 학생 화면이 열리게
  history.replaceState(null, '', `student.html?code=${code}`);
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
    closeZoom();
    closeCamera();
    closeScan();
    document.body.classList.remove('playing');
    if (st.connection === 'closed') releaseImages();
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

  // 토너먼트 진행 중이면 진행 카드만
  const playing = st.phase === PHASES.PLAY || st.phase === PHASES.DONE;
  document.body.classList.toggle('playing', playing); // 넓은 화면에서 작품 칸을 크게(#25)
  if (!playing) closeZoom();
  else { closeCamera(); closeScan(); }
  show($('#uploadCard'), !playing);
  show($('#playCard'), playing);
  if (playing) { renderPlay(st.play); return; }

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
  $('#camBtn').disabled = !canPick;
  show($('#camBtn'), st.phase !== PHASES.CLOSED);
  if (!canPick) { closeCamera(); if (!scan?.busy) closeScan(); } // 마감·연결 끊김이면 카메라·모서리 화면도 닫음
  $('#pickLabel').textContent = compressing ? '⏳ 사진 줄이는 중…'
    : st.upload === 'sending' ? '⏳ 보내는 중…'
    : st.submitted ? '🖼 다른 사진으로 바꾸기' : '🖼 사진첩에서 고르기';
  $('#camBtn').textContent = st.submitted ? '📸 다시 찍기' : '📸 바로 찍기';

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

const MY_STATUS = {
  alive: '내 작품이 아직 남아 있어요! 💪',
  out: '내 작품은 아쉽게 탈락했어요. 끝까지 응원해 주세요!',
  champion: '🎉 내 작품이 우승했어요! 축하해요!',
  none: '',
};

function renderPlay(p) {
  const round = $('#playRound');
  const title = $('#playTitle');
  const mineMsg = $('#playMine');
  show($('#playVs'), false);
  show($('#playVote'), false);
  show($('#playThumb'), false);
  show($('#zoomPlay'), false);
  show($('#playLook'), true);
  if (!p) {
    round.textContent = '';
    title.textContent = '토너먼트가 시작됐어요!';
    mineMsg.textContent = '';
    show(mineMsg, false);
    return;
  }
  let mine = '';
  if (p.kind === 'match') {
    round.textContent = `${p.roundName} · ${p.matchIndex}/${p.matchCount}경기`;
    title.textContent = p.vote?.state === 'open' ? '🗳 투표해 주세요!' : '지금 경기';
    $('#playA').textContent = p.a?.label ?? '';
    $('#playB').textContent = p.b?.label ?? '';
    $('.pv-a').classList.toggle('mine', Boolean(p.a?.mine));
    $('.pv-b').classList.toggle('mine', Boolean(p.b?.mine));
    setThumb($('#thumbA'), p.a);
    setThumb($('#thumbB'), p.b);
    show($('#playVs'), true);
    renderVote(p);
    if (p.a?.mine || p.b?.mine) mine = `⭐ 지금 내 작품의 경기예요! (${p.a?.mine ? '왼쪽' : '오른쪽'})`;
  } else if (p.kind === 'bye') {
    round.textContent = p.roundName;
    title.textContent = `🎟 부전승: ${p.bye?.label ?? ''}`;
    setThumb($('#playThumb'), p.bye);
    if (p.bye?.mine) mine = '🎟 내 작품이 부전승으로 다음 라운드에 바로 올라가요!';
  } else {
    round.textContent = '결과';
    title.textContent = `🏆 우승: ${p.champion?.label ?? ''}`;
    setThumb($('#playThumb'), p.champion);
    // 내 작품 결과(우승·탈락) + 익명이면 공개 예정 안내를 함께
    const parts = [MY_STATUS[p.myStatus] ?? ''];
    if (!p.revealed && !p.champion?.mine) parts.push('누가 만든 작품인지는 선생님이 곧 공개해요!');
    mine = parts.filter(Boolean).join(' ');
  }
  if (!mine) mine = MY_STATUS[p.myStatus] ?? '';
  mineMsg.textContent = mine;
  mineMsg.className = `msg ${p.myStatus === 'out' ? 'warn' : p.myStatus === 'champion' ? 'ok' : 'info'}`;
  show(mineMsg, Boolean(mine));
}

/** 투표 경기: 누르면 투표, 마감되면 결과 */
function renderVote(p) {
  const vote = p.vote;
  const btns = { a: $('#voteA'), b: $('#voteB') };
  for (const side of ['a', 'b']) {
    btns[side].classList.remove('chosen', 'win', 'lose');
    $(side === 'a' ? '#votesA' : '#votesB').textContent = '';
  }
  if (!vote) {
    for (const b of Object.values(btns)) b.classList.add('noclick');
    return;
  }
  show($('#playVote'), true);
  const choice = session.myChoice;
  const canVote = session.canVote;
  for (const side of ['a', 'b']) {
    btns[side].classList.toggle('noclick', !canVote);
    btns[side].classList.toggle('chosen', choice === side);
    btns[side].setAttribute('aria-pressed', String(choice === side));
  }
  $('#pvCount').textContent = `투표 ${vote.voted} / ${vote.total}`;
  const msg = $('#pvMsg');
  if (vote.state === 'open') {
    show($('#playLook'), !vote.canVote);
    msg.className = 'msg info';
    msg.textContent = !vote.canVote ? '이번 경기는 구경만 해요. 다음 경기부터 투표할 수 있어요.'
      : choice ? '✅ 투표했어요! 마감 전에는 다른 쪽을 눌러 바꿀 수 있어요.'
      : '👆 더 마음에 드는 작품을 눌러 투표하세요!';
  } else {
    const r = vote.result ?? { a: 0, b: 0, winner: null };
    const cast = r.a + r.b;
    for (const side of ['a', 'b']) {
      $(side === 'a' ? '#votesA' : '#votesB').textContent = `${r[side]}표 · ${cast ? Math.round((r[side] / cast) * 100) : 0}%`;
      if (r.winner) btns[side].classList.add(r.winner === side ? 'win' : 'lose');
    }
    msg.className = vote.interrupted ? 'msg warn' : 'msg ok';
    msg.textContent = vote.interrupted ? '선생님 화면이 다시 열렸어요. 선생님이 투표를 다시 열어 줄 거예요.'
      : r.winner ? `투표 끝! ${p[r.winner]?.label ?? ''} 승리 🎉` : '동점이에요! 선생님이 골라요.';
  }
}
