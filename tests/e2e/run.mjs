// 실제 크롬으로 교사 1명 + 학생 여러 명(서로 다른 기기처럼) 진행해 보는 테스트
// 사용법(이 저장소 폴더에서): node tests/e2e/run.mjs [사진 폴더]
// - 인터넷 없이 돌도록 PeerJS 대신 가짜 연결 도구(fake-peerjs.js)를 끼워 넣음
// - 사진 폴더에 big.jpg, tall.jpg, drawing.png, photo.heic, notes.txt 필요
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { startServer } from './server.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { homography, applyHomography, outputSize } from '../../src/scan.mjs';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require('/opt/npm-tools/node_modules/playwright'); }

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const photos = process.argv[2] ?? '/tmp/e2e';
const shots = join(photos, 'shots');
mkdirSync(shots, { recursive: true });
const PORT = 8765;
const BASE = `http://localhost:${PORT}`;
const fakePeer = readFileSync(join(here, 'fake-peerjs.js'), 'utf8');

const server = await startServer(root, PORT); // vercel.json의 rewrites(짧은 주소)까지 적용

// 가짜 카메라(바로 찍기 #27): 카메라 허락 창 없이 크롬이 만든 테스트 영상을 씀
const browser = await playwright.chromium.launch({
  executablePath: '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const pages = [];          // 모든 페이지(메시지 전달 대상)
const errors = [];         // 페이지 오류 모음
const queues = new Map();  // 페이지별 전달 순서 보장

async function newDevice(label, viewport = { width: 420, height: 860 }) {
  const ctx = await browser.newContext({ viewport });
  await ctx.route('https://unpkg.com/**', route => route.fulfill({ contentType: 'text/javascript', body: fakePeer }));
  await ctx.exposeBinding('__relay', async (_src, raw) => {
    for (const p of pages) {
      if (p.isClosed()) continue;
      const prev = queues.get(p) ?? Promise.resolve();
      const next = prev.then(() => p.evaluate(m => window.__relayRecv && window.__relayRecv(m), raw)).catch(() => {});
      queues.set(p, next);
    }
  });
  ctx.label = label;
  return ctx;
}
async function open(ctx, path, name) {
  const page = await ctx.newPage();
  page.label = name;
  page.on('pageerror', e => errors.push(`[${name}] ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`[${name}] console: ${m.text()}`); });
  pages.push(page);
  await page.goto(BASE + path);
  return page;
}
const text = (page, sel) => page.locator(sel).innerText();
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 10000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { if (await fn()) return; } catch (e) { last = e; }
    await wait(100);
  }
  throw new Error(`시간 초과: ${what}${last ? ' / ' + last.message : ''}`);
}
/** PNG 파일의 가로·세로 */
function pngSize(file) {
  const b = readFileSync(file);
  assert.equal(b.toString('latin1', 1, 4), 'PNG', 'PNG 파일');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}
/** 버튼을 눌러 내려받은 파일 → { name, path } */
async function download(page, sel, saveAs) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.click(sel)]);
  const path = join(shots, saveAs);
  await dl.saveAs(path);
  return { name: dl.suggestedFilename(), path };
}
/** 화면의 QR을 실제로 읽기(OpenCV가 있으면) → 글자 | null(읽을 도구 없음) */
function readQR(png) {
  try {
    return execFileSync('python3', ['-c', 'import cv2,sys; t,_,_=cv2.QRCodeDetector().detectAndDecode(cv2.imread(sys.argv[1])); print(t)', png], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}
let step = 0;
const ok = msg => console.log(`✅ ${++step}. ${msg}`);
/** 사진 고르기 → 네 모서리 맞추기 화면(#28) → 그대로 보내기(plain) / 펴서 보내기(flat) */
async function upload(page, file, how = 'plain') {
  await page.setInputFiles('#inFile', file);
  await until(() => page.locator('#scanView').isVisible(), '네 모서리 맞추기 화면', 20000);
  await page.click(how === 'flat' ? '#scanFlat' : '#scanPlain');
  await until(async () => !(await page.locator('#scanView').isVisible()), '모서리 화면 닫힘');
}
/** 손가락(마우스)으로 끌기 */
async function drag(page, sel, toX, toY) {
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(toX, toY, { steps: 6 });
  await page.mouse.up();
}
const handleAt = async (page, i) => {
  const h = page.locator(`.scan-handle[data-i="${i}"]`);
  return { x: Number(await h.getAttribute('data-x')), y: Number(await h.getAttribute('data-y')) };
};

try {
  // ── 교사 ──
  const tctx = await newDevice('교사', { width: 1280, height: 900 });
  const teacher = await open(tctx, '/', '교사');
  // 수업 시작 전(#29): 들어가자마자 방을 만들지 않음
  await until(() => teacher.locator('#startCard').isVisible(), '수업 시작하기 화면');
  await wait(800); // 혹시 저절로 방을 만들면 이 사이에 만들어짐
  assert.equal(await teacher.evaluate(() => window.__allFakePeers.length), 0, '누르기 전에는 연결 서버에 접속하지 않음');
  assert.equal(await text(teacher, '#code'), '····');
  assert.equal(await teacher.locator('#codeCard').isVisible(), false, '참여 코드·QR 칸은 누른 뒤에');
  assert.equal(await teacher.locator('#qrBox svg').count(), 0);
  assert.equal(await teacher.locator('#settingsCard').isVisible(), true, '진행 설정은 미리 고를 수 있음');
  assert.equal(await teacher.locator('#collectView').isVisible(), false);
  assert.equal(await teacher.isDisabled('#endBtn'), true);
  await teacher.screenshot({ path: join(shots, '0-teacher-start.png'), fullPage: true });
  ok('첫 화면: [수업 시작하기]와 진행 설정만, 방(참여 코드)은 아직 없음');
  await teacher.click('#startBtn');
  await until(async () => /^\d{4}$/.test(await text(teacher, '#code')), '참여 코드 표시');
  assert.equal(await teacher.locator('#startCard').isVisible(), false);
  assert.equal(await teacher.evaluate(() => window.__allFakePeers.length), 1);
  const code = await text(teacher, '#code');
  assert.equal(await teacher.isDisabled('#makeBtn'), true);
  ok(`교사 방 만들기 → 코드 ${code}, 작품이 없으면 "토너먼트 만들기" 비활성`);

  // ── 학생 참여 QR(#21) ──
  const joinLink = `${BASE}/${code}`;
  assert.equal(await teacher.locator('#qrBox').getAttribute('data-url'), joinLink);
  assert.equal(await teacher.locator('#qrBox svg').count(), 1);
  assert.equal(await text(teacher, '#joinUrl'), `QR을 찍거나 주소창에 localhost:${PORT}/${code}`);
  await teacher.locator('#qrBox').screenshot({ path: join(shots, 'qr-small.png') });
  const readSmall = readQR(join(shots, 'qr-small.png'));
  if (readSmall !== null) assert.equal(readSmall, joinLink, '화면의 QR을 찍으면 학생 입장 주소');
  await teacher.click('#qrBigBtn');
  assert.equal(await teacher.locator('#qrOverlay').isVisible(), true);
  assert.equal(await text(teacher, '#qrBigCode'), code);
  assert.equal(await text(teacher, '#qrBigUrl'), `localhost:${PORT}/${code}`);
  await teacher.screenshot({ path: join(shots, '19-teacher-qr-big.png') });
  const readBig = readQR(join(shots, '19-teacher-qr-big.png'));
  if (readBig !== null) assert.equal(readBig, joinLink, '크게 띄운 QR도 같은 주소');
  await teacher.keyboard.press('Escape');
  assert.equal(await teacher.locator('#qrOverlay').isVisible(), false);
  await teacher.screenshot({ path: join(shots, '16-teacher-home.png') });
  ok(`첫 화면 = 선생님 화면: 참여 코드 옆 QR(${readSmall === null ? '읽기 도구 없어 모양만 확인' : '찍으면 ' + readSmall}), QR 크게 보기·Esc로 닫기`);

  // ── 사용법 3줄 ──
  assert.match(await text(teacher, '#guide summary'), /사용법 3줄/);
  assert.equal(await teacher.locator('#guide li').count(), 3);
  assert.equal(await teacher.locator('#guide a[href="test.html"]').count(), 1);
  assert.equal(await text(teacher, '.footer'), 'by.아기강최');
  ok('선생님 화면에 사용법 3줄(펼치기)·연결 테스트 링크·by.아기강최');

  // ── 효과음 켜기/끄기 ──
  assert.equal(await text(teacher, '#soundBtn'), '🔊 효과음');
  await teacher.click('#soundBtn');
  assert.equal(await text(teacher, '#soundBtn'), '🔇 효과음 끔');
  assert.equal(await teacher.evaluate(() => localStorage.getItem('class-wc-sound')), 'off');
  await teacher.click('#soundBtn');
  assert.equal(await text(teacher, '#soundBtn'), '🔊 효과음');
  assert.equal(await teacher.evaluate(() => localStorage.getItem('class-wc-sound')), 'on');
  ok('효과음 켜기/끄기 버튼 → 설정이 저장됨');

  // ── 첫 화면 → 학생 화면(코드 주소) ──
  const s1ctx = await newDevice('학생1');
  const s1 = await open(s1ctx, `/?code=${code}`, '학생1');
  await s1.waitForURL(/student\.html\?code=/);
  assert.equal(await s1.inputValue('#inCode'), code);
  ok('옛 학생 링크(/?code=)로 들어오면 선생님 방을 열지 않고 학생 화면 + 코드 자동 입력');

  // 이름 없이 들어가기 → 안내
  await s1.click('#joinBtn');
  await until(async () => (await text(s1, '#joinMsg')).includes('이름'), '이름 안내');
  await s1.fill('#inName', '김민수');
  await s1.click('#joinBtn');
  await until(async () => await s1.locator('#main').isVisible(), '학생1 참여');
  await until(async () => (await text(s1, '#phaseInfo')).includes('작품 사진을 올려 주세요'), '학생1 제출 안내');
  assert.equal(await text(s1, '#myName'), '김민수');
  await until(async () => (await text(teacher, '#statOnline')) === '1', '교사 접속 수 1');
  ok('학생1 참여 → 교사 화면 접속 1명, "아직 안 낸 학생"에 표시');

  // 큰 사진 → 압축 후 전송
  await upload(s1, join(photos, 'big.jpg'));
  await until(async () => (await text(s1, '#uploadMsg')).includes('도착했어요'), '학생1 사진 도착', 20000);
  await until(async () => (await text(teacher, '#statSubmitted')) === '1', '교사 제출 1');
  const t1 = teacher.locator('.tile img').first();
  await until(async () => (await t1.evaluate(img => img.naturalWidth)) > 0, '교사 썸네일 로드');
  const nat = await t1.evaluate(img => [img.naturalWidth, img.naturalHeight]);
  assert.deepEqual(nat, [1920, 1440]);
  ok(`큰 사진(6.6MB, 4032×3024) → 1920×1440으로 줄여 전송, 교사 화면에 표시`);
  await s1.screenshot({ path: join(shots, '1-student-sent.png'), fullPage: true });

  // ── 학생2: 같은 이름 ──
  const s2ctx = await newDevice('학생2');
  const s2 = await open(s2ctx, `/${code}`, '학생2'); // QR·짧은 주소
  assert.equal(await s2.inputValue('#inCode'), code, '짧은 주소로 들어오면 코드 자동 입력');
  await s2.fill('#inName', '김민수');
  await s2.click('#joinBtn');
  await until(async () => await s2.locator('#main').isVisible(), '학생2 참여');
  assert.equal(await text(s2, '#myName'), '김민수(2)');
  assert.equal(new URL(s2.url()).pathname + new URL(s2.url()).search, `/student.html?code=${code}`, '들어간 뒤 주소는 학생 화면 주소로(새로고침 대비)');
  ok('짧은 주소(/코드)로 입장 → 코드 자동 입력, 같은 이름은 "김민수(2)"로 구분');

  // 사진이 아닌 파일, 아이폰 HEIC
  await s2.setInputFiles('#inFile', join(photos, 'notes.txt'));
  await until(async () => (await text(s2, '#uploadMsg')).includes('사진(이미지) 파일만'), '이미지 아님 안내');
  await s2.setInputFiles('#inFile', join(photos, 'photo.heic'));
  await until(async () => (await text(s2, '#uploadMsg')).includes('HEIC'), 'HEIC 안내');
  assert.equal(await s2.locator('#scanView').isVisible(), false, '열 수 없는 사진은 모서리 화면 없이 안내만');
  assert.equal(await text(teacher, '#statSubmitted'), '1');
  ok('사진이 아닌 파일·아이폰 HEIC → 안내 문구, 교사에게 보내지 않음');

  // 투명 그림
  await upload(s2, join(photos, 'drawing.png'));
  await until(async () => (await text(s2, '#uploadMsg')).includes('도착했어요'), '학생2 사진 도착', 20000);
  await until(async () => (await text(teacher, '#statSubmitted')) === '2', '교사 제출 2');
  ok('투명 배경 그림(PNG) 전송');

  // 학생1 다시 내기 → 교체
  const before = await t1.getAttribute('src');
  await upload(s1, join(photos, 'tall.jpg'));
  await until(async () => (await teacher.locator('.tile img').first().getAttribute('src')) !== before, '교사 썸네일 교체', 20000);
  assert.equal(await text(teacher, '#statSubmitted'), '2');
  const nat2 = await teacher.locator('.tile img').first().evaluate(img => [img.naturalWidth, img.naturalHeight]);
  assert.deepEqual(nat2, [1440, 1920]);
  assert.match(await text(s1, '#pickLabel'), /다른 사진으로 바꾸기/);
  ok('다시 내면 교체(작품 수 그대로 2), 세로 사진 비율 유지(1440×1920), 첫 작품 순서 유지');

  // ── 작품 크게 보기·삭제 ──
  await teacher.locator('.tile').first().click();
  await until(async () => await teacher.locator('#lightbox').isVisible(), '크게 보기 열림');
  assert.equal(await text(teacher, '#lbName'), '김민수');
  assert.equal(await text(teacher, '#lbIndex'), '1 / 2');
  await teacher.keyboard.press('ArrowRight');
  await until(async () => (await text(teacher, '#lbName')) === '김민수(2)', '다음 작품');
  await teacher.screenshot({ path: join(shots, '6-teacher-lightbox.png') });
  teacher.once('dialog', d => d.accept());
  await teacher.click('#lbDelete');
  await until(async () => (await text(teacher, '#statSubmitted')) === '1', '삭제 후 제출 1');
  await until(async () => (await text(teacher, '#lbName')) === '김민수', '삭제 후 남은 작품 보기');
  await until(async () => (await text(s2, '#uploadMsg')).includes('선생님이 작품을 지웠어요'), '학생2 삭제 안내');
  assert.match(await text(s2, '#phaseInfo'), /작품 사진을 올려 주세요/);
  await teacher.keyboard.press('Escape');
  await until(async () => !(await teacher.locator('#lightbox').isVisible()), '크게 보기 닫힘');
  await upload(s2, join(photos, 'drawing.png'));
  await until(async () => (await text(teacher, '#statSubmitted')) === '2', '학생2 다시 제출');
  await until(async () => !(await text(s2, '#uploadMsg')).includes('지웠어요'), '삭제 안내 사라짐');
  ok('작품 크게 보기(←→·Esc) → 삭제하면 학생 화면에 "선생님이 작품을 지웠어요" → 다시 올리면 안내 사라짐');

  // 이름에 HTML
  const s3ctx = await newDevice('학생3');
  const s3 = await open(s3ctx, '/student.html', '학생3'); // QR·주소 없이 코드를 직접 입력
  assert.equal(await s3.inputValue('#inCode'), '');
  await s3.fill('#inCode', code);
  await s3.fill('#inName', '<b>굵게</b>');
  await s3.click('#joinBtn');
  await until(async () => await s3.locator('#main').isVisible(), '학생3 참여');
  await until(async () => (await teacher.locator('#waiting .chip').count()) === 1, '안 낸 학생 1명');
  assert.equal(await teacher.locator('#waiting .chip').innerText(), '<b>굵게</b>');
  assert.equal(await teacher.locator('#waiting b').count(), 0);
  ok('이름에 HTML을 넣어도 글자 그대로 표시(화면이 깨지지 않음)');

  // ── 제출 마감 ──
  await teacher.click('#closeBtn');
  await until(async () => (await text(s3, '#phaseInfo')).includes('제출이 마감됐어요'), '학생3 마감 표시');
  assert.equal(await s3.locator('#pickBtn').isVisible(), false);
  await until(async () => (await text(s1, '#phaseInfo')).includes('잘 제출됐어요'), '학생1 마감+제출됨');
  ok('제출 마감 → 학생 화면에 마감 표시, 사진 고르기 숨김, 낸 학생은 "잘 제출됐어요"');
  await teacher.screenshot({ path: join(shots, '2-teacher-closed.png'), fullPage: true });
  await s3.screenshot({ path: join(shots, '3-student-closed.png'), fullPage: true });
  await teacher.click('#reopenBtn');
  await until(async () => (await text(s3, '#phaseInfo')).includes('작품 사진을 올려 주세요'), '다시 받기');
  ok('제출 다시 받기 → 학생 화면 원래대로');

  // ── 연결 끊김 → 자동 재접속 ──
  await s1.evaluate(() => window.__fakeDropAll());
  await until(async () => (await text(s1, '#connBadge')).includes('다시 연결 중'), '재접속 표시', 5000);
  await until(async () => (await text(s1, '#connBadge')).includes('연결됨'), '재접속 완료', 15000);
  await until(async () => (await text(s1, '#phaseInfo')).includes('작품을 냈어요'), '재접속 후 제출 상태');
  assert.equal(await text(teacher, '#statSubmitted'), '2');
  await until(async () => (await text(teacher, '#statOnline')) === '3', '교사 접속 3');
  ok('와이파이 끊김 → "다시 연결 중" → 자동 재접속, 같은 학생·제출 상태 유지');

  // ── 학생2 새로고침 ──
  await s2.reload();
  assert.equal(await s2.inputValue('#inName'), '김민수');
  await s2.click('#joinBtn');
  await until(async () => (await text(s2, '#phaseInfo')).includes('작품을 냈어요'), '새로고침 후 제출 상태');
  assert.equal(await text(s2, '#myName'), '김민수(2)');
  await until(async () => (await text(teacher, '#statOnline')) === '3', '교사 접속 3(중복 없음)');
  ok('새로고침 → 이름·코드 자동 입력, 다시 들어가면 같은 학생("김민수(2)")·제출 완료');

  // ── 같은 기기 다른 창 ──
  const s1b = await open(s1ctx, `/student.html?code=${code}`, '학생1-다른창');
  await s1b.click('#joinBtn');
  await until(async () => await s1b.locator('#main').isVisible(), '다른 창 참여');
  await until(async () => (await text(s1, '#endedTitle')).includes('다른 창에서 참여 중'), '옛 창 안내');
  await wait(4000);
  assert.ok((await text(s1, '#endedTitle')).includes('다른 창에서 참여 중'), '옛 창이 다시 연결을 빼앗지 않음');
  assert.ok(await s1b.locator('#main').isVisible());
  ok('같은 기기에서 창을 하나 더 열면 옛 창은 안내 후 멈춤(서로 연결을 빼앗지 않음)');

  // ── 진행 설정 ──
  const seg = (key, value) => teacher.locator(`#settingsCard button[data-set="${key}"][data-value="${value}"]`);
  assert.equal(await seg('anonymous', 'false').getAttribute('aria-checked'), 'true');
  assert.equal(await teacher.locator('#voteSecondsRow').isVisible(), false);
  await seg('anonymous', 'true').click();
  await seg('mode', 'vote').click();
  await until(async () => await teacher.locator('#voteSecondsRow').isVisible(), '투표 시간 표시');
  await seg('voteSeconds', '30').click();
  assert.equal(await seg('voteSeconds', '30').getAttribute('aria-checked'), 'true');
  assert.match(await text(teacher, '#settingsHint'), /30초/);
  const saved = JSON.parse(await teacher.evaluate(() => localStorage.getItem('class-wc-settings')));
  assert.deepEqual(saved, { anonymous: true, mode: 'vote', voteSeconds: 30 });
  ok('진행 설정(익명·학생 투표·30초) 선택 → 화면 안내 바뀜, 다음에도 쓰도록 저장');

  // ── 토너먼트 만들기 ──
  await upload(s3, join(photos, 'big.jpg'));
  await until(async () => (await text(teacher, '#statSubmitted')) === '3', '작품 3개');
  await teacher.click('#makeBtn');
  await until(async () => await teacher.locator('#previewView').isVisible(), '대진표 미리보기');
  assert.equal(await teacher.locator('#collectView').isVisible(), false);
  assert.equal(await teacher.locator('#bracket .match:not(.bye)').count(), 1);
  assert.equal(await teacher.locator('#bracket .match.bye').count(), 1);
  const names = await teacher.locator('#bracket .entry-name').allInnerTexts();
  assert.deepEqual([...names].sort(), ['작품 1', '작품 2', '작품 3']);
  assert.match(await text(teacher, '#previewInfo'), /작품 3개 · 1라운드 1경기 \+ 부전승 1 · 전체 2경기/);
  await until(async () => (await text(s1b, '#phaseInfo')).includes('제출이 마감됐어요'), '학생 화면 자동 마감');
  ok('작품 3개로 랜덤 토너먼트 만들기 → 1경기 + 부전승 1, 익명이라 "작품 1·2·3", 제출 자동 마감');
  await teacher.screenshot({ path: join(shots, '7-teacher-preview.png'), fullPage: true });

  await seg('anonymous', 'false').click();
  await until(async () => (await teacher.locator('#bracket .entry-name').allInnerTexts()).some(n => n.startsWith('김민수')), '이름 보이기');
  const before3 = await teacher.locator('#bracket .entry-name').allInnerTexts();
  assert.deepEqual([...before3].sort(), ['<b>굵게</b>', '김민수', '김민수(2)']);
  for (let i = 0; i < 6; i++) await teacher.click('#shuffleBtn');
  assert.deepEqual([...(await teacher.locator('#bracket .entry-name').allInnerTexts())].sort(), [...before3].sort());
  ok('이름 보이기로 바꾸면 미리보기에 이름 표시, 다시 섞어도 같은 작품 3개');

  await teacher.click('#backBtn');
  await until(async () => await teacher.locator('#collectView').isVisible(), '작품 목록으로');
  assert.equal(await text(teacher, '#statPhase'), '마감');
  await teacher.click('#makeBtn');
  await until(async () => await teacher.locator('#previewView').isVisible(), '다시 미리보기');
  teacher.once('dialog', d => d.accept());
  await teacher.click('#reopenBtn');
  await until(async () => await teacher.locator('#collectView').isVisible(), '제출 다시 받기 → 목록');
  await until(async () => (await text(s1b, '#phaseInfo')).includes('작품을 냈어요'), '학생 화면 제출 중');
  ok('"작품 목록으로" → 마감 상태로 돌아감, "제출 다시 받기"는 확인 후 대진표를 없애고 학생 화면도 다시 열림');

  // ── 진행(선생님 클릭) ──
  await teacher.click('#makeBtn');
  await until(async () => await teacher.locator('#previewView').isVisible(), '대진표(진행용)');
  assert.equal(await teacher.isDisabled('#playBtn'), false);
  await seg('mode', 'teacher').click();
  await seg('anonymous', 'true').click();
  await until(async () => (await teacher.locator('#bracket .entry-name').allInnerTexts()).every(n => /^작품 \d$/.test(n)), '익명 대진표');
  ok('대진표 준비 → 선생님 클릭·익명으로 바꿈(진행 방식이 바뀌면 대진표 새로 만듦)');

  await teacher.click('#playBtn');
  await until(async () => await teacher.locator('#playView').isVisible(), '진행 화면');
  assert.equal(await teacher.locator('#setupView').isVisible(), false);
  assert.equal(await teacher.locator('#pBye').isVisible(), true, '작품 3개 → 부전승 안내부터');
  assert.match(await text(teacher, '#byeName'), /^작품 \d$/);
  const kids3 = [s1b, s2, s3];
  for (const k of kids3) await until(async () => await k.locator('#playCard').isVisible(), '학생 진행 카드');
  assert.equal(await s3.locator('#uploadCard').isVisible(), false);
  const byeMine = [];
  for (const k of kids3) byeMine.push((await text(k, '#playMine')).includes('부전승'));
  assert.equal(byeMine.filter(Boolean).length, 1, '부전승 작품 주인 1명에게만 "내 작품이 부전승"');
  ok('시작 → 선생님 화면은 진행 화면만, 부전승 안내 먼저(익명 "작품 n"), 학생 화면은 진행 카드로 바뀌고 부전승 주인에게 안내');
  await teacher.click('#pQrBtn');
  assert.equal(await teacher.locator('#qrOverlay').isVisible(), true, '진행 중에도 늦게 온 학생용 QR');
  await teacher.click('#qrCloseBtn');
  assert.equal(await teacher.locator('#qrOverlay').isVisible(), false);
  ok('진행 중 "📱 참여 QR" → 늦게 온 학생용 QR 크게 보기 → 닫기');

  await teacher.click('#byeNext');
  await until(async () => await teacher.locator('#pMatch').isVisible(), '1라운드 경기');
  assert.equal(await text(teacher, '#pRound'), '1라운드 · 1 / 1경기');
  assert.equal(await text(teacher, '#pProgress'), '전체 1 / 2경기');
  assert.equal(await teacher.isDisabled('#undoBtn'), true);
  const sideA1 = await text(teacher, '#sideA .side-name');
  await teacher.screenshot({ path: join(shots, '8-teacher-match.png') });
  await teacher.setViewportSize({ width: 820, height: 1180 });
  await teacher.screenshot({ path: join(shots, '9-teacher-match-portrait.png') });
  await teacher.setViewportSize({ width: 1280, height: 900 });
  const inMatch = [];
  for (const k of kids3) if ((await text(k, '#playMine')).includes('지금 내 작품의 경기')) inMatch.push(k);
  assert.equal(inMatch.length, 2, '경기에 나온 두 학생에게 "지금 내 작품의 경기"');
  for (const k of kids3) {
    await until(async () => (await k.locator('#thumbA').evaluate(img => img.naturalWidth)) > 0, '학생 화면 작은 사진');
    const sides = [];
    for (const id of ['#thumbA', '#thumbB']) {
      await until(async () => (await k.locator(id).evaluate(img => img.naturalWidth)) > 0, '학생 화면 사진');
      sides.push(await k.locator(id).evaluate(img => Math.max(img.naturalWidth, img.naturalHeight)));
    }
    // drawing.png는 원본이 800px라 늘리지 않고 그대로, 나머지는 1080px
    assert.ok(sides.every(n => n === 1080 || n === 800), `학생 화면 사진은 긴 변 1080px(#35): ${sides}`);
    assert.ok(await k.locator('#voteA.noclick').count(), '선생님 클릭 방식이면 학생은 누를 수 없음');
  }
  // ── 학생 화면 작품 크게 보기(#25) ──
  const zk = s3;
  assert.equal(await zk.locator('#zoomA').isVisible(), true, '사진마다 🔍 버튼');
  assert.equal(await zk.locator('#zoomB').isVisible(), true);
  const narrowH = await zk.locator('#thumbA').evaluate(img => img.getBoundingClientRect().height);
  await zk.setViewportSize({ width: 1366, height: 768 }); // 크롬북 화면
  const wideH = await zk.locator('#thumbA').evaluate(img => img.getBoundingClientRect().height);
  assert.ok(wideH >= 340, `크롬북 화면에서는 작품 칸이 커짐(${Math.round(narrowH)}px → ${Math.round(wideH)}px)`);
  await zk.screenshot({ path: join(shots, '20-student-wide.png') });
  await zk.click('#zoomB');
  assert.equal(await zk.locator('#zoomView').isVisible(), true);
  assert.equal(await zk.locator('#zoomImg').getAttribute('src'), await zk.locator('#thumbB').getAttribute('src'));
  assert.equal(await text(zk, '#zoomLabel'), await text(zk, '#playB'));
  const zoomBox = await zk.locator('#zoomImg').evaluate(img => img.getBoundingClientRect().height);
  assert.ok(zoomBox >= 600, `크게 보기는 화면 가득(${Math.round(zoomBox)}px)`);
  await zk.screenshot({ path: join(shots, '21-student-zoom.png') });
  await zk.keyboard.press('Escape');
  assert.equal(await zk.locator('#zoomView').isVisible(), false, 'Esc로 닫힘');
  await zk.click('#zoomA');
  await zk.click('#zoomClose');
  assert.equal(await zk.locator('#zoomView').isVisible(), false, '닫기 버튼으로 닫힘');
  await zk.setViewportSize({ width: 420, height: 860 });
  ok(`학생 화면 사진 긴 변 1080px, 🔍로 화면 가득 크게 보기(${Math.round(zoomBox)}px)·Esc/닫기, 크롬북 화면에선 작품 칸 ${Math.round(narrowH)}→${Math.round(wideH)}px`);
  await teacher.click('#sideA');
  await until(async () => (await teacher.locator('#sideA.win').count()) === 1, '고른 쪽 강조');
  await until(async () => (await text(teacher, '#pRound')) === '결승 · 1 / 1경기', '결승');
  assert.equal(await teacher.isDisabled('#undoBtn'), false);
  assert.equal(await teacher.locator('#pFinal').isVisible(), true, '결승 안내 띠');
  assert.equal(await teacher.locator('#finalIntro').isVisible(), true, '결승 시작 연출');
  await teacher.screenshot({ path: join(shots, '17-teacher-final-intro.png') });
  await until(async () => !(await teacher.locator('#finalIntro').isVisible()), '연출 끝', 4000);
  assert.equal(await teacher.locator('#pFinal').isVisible(), true);
  ok('경기 화면(1라운드 1/1, 전체 1/2) → 왼쪽을 누르면 강조 효과 후 결승으로, 경기 중인 두 학생에게 안내');

  await teacher.click('#undoBtn');
  await until(async () => (await text(teacher, '#pRound')) === '1라운드 · 1 / 1경기', '되돌리기');
  assert.equal(await text(teacher, '#sideA .side-name'), sideA1);
  assert.equal(await teacher.isDisabled('#undoBtn'), true, '되돌리기는 한 번만');
  await teacher.click('#sideB');
  await until(async () => (await text(teacher, '#pRound')) === '결승 · 1 / 1경기', '다시 결승');
  ok('되돌리기 → 직전 경기로 돌아감(한 번만), 이번엔 오른쪽을 골라 결승으로');

  const outCount = async () => { let n = 0; for (const k of kids3) if ((await text(k, '#playMine')).includes('탈락')) n++; return n; };
  await until(async () => (await outCount()) === 1, '1라운드 패자에게 탈락 안내');
  await teacher.click('#sideA');
  await until(async () => await teacher.locator('#pChamp').isVisible(), '우승 화면');
  assert.match(await text(teacher, '#champName'), /^작품 \d$/);
  assert.ok((await teacher.locator('#confetti span').count()) > 0, '축하 효과');
  assert.equal(await teacher.locator('#revealBtn').isVisible(), true);
  assert.equal(await teacher.locator('#pFinal').isVisible(), false);

  // 우승 사진 저장(익명·공개 전 → 이름 없이)
  const champFile = await download(teacher, '#saveChampBtn', 'saved-champion-anonymous.png');
  assert.match(champFile.name, /^class-worldcup-champion-\d{4}-\d{2}-\d{2}\.png$/);
  assert.deepEqual(pngSize(champFile.path), [1080, 1350]);
  await until(async () => (await text(teacher, '#saveMsg')).includes('익명이라 이름은 넣지 않았어요'), '저장 안내');
  assert.equal(await teacher.isEnabled('#saveChampBtn'), true);
  ok(`우승 사진 저장 → ${champFile.name} (1080×1350, 익명이라 이름 없이)`);
  await until(async () => (await outCount()) === 2, '탈락 2명');
  let champKid = null;
  for (const k of kids3) if ((await text(k, '#playMine')).includes('우승했어요')) champKid = k;
  assert.ok(champKid, '우승 학생 화면에 "내 작품이 우승했어요"');
  const champName = await text(champKid, '#myName');
  await teacher.click('#revealBtn');
  await until(async () => (await text(teacher, '#champName')) === champName, '우승자 공개');
  assert.equal(await teacher.locator('#revealBtn').isVisible(), false);
  for (const k of kids3) await until(async () => (await text(k, '#playTitle')) === `🏆 우승: ${champName}`, '학생 화면 우승 공개');
  await teacher.screenshot({ path: join(shots, '10-teacher-champion.png') });
  const champNamed = await download(teacher, '#saveChampBtn', 'saved-champion.png');
  assert.deepEqual(pngSize(champNamed.path), [1080, 1350]);
  await until(async () => (await text(teacher, '#saveMsg')).startsWith('✅ 저장했어요'), '저장 안내(이름 포함)');
  assert.ok(!(await text(teacher, '#saveMsg')).includes('이름은 넣지'), '공개 뒤에는 이름을 넣음');
  const bracketFile = await download(teacher, '#saveBracketBtn', 'saved-bracket.png');
  assert.match(bracketFile.name, /^class-worldcup-bracket-\d{4}-\d{2}-\d{2}\.png$/);
  const [bw, bh] = pngSize(bracketFile.path);
  assert.ok(bw > 900 && bh > 500, `대진표 크기 ${bw}×${bh}`);
  ok(`공개 뒤 우승 사진(이름 포함)·전체 대진표(${bw}×${bh}) 저장`);
  await champKid.screenshot({ path: join(shots, '11-student-champion.png'), fullPage: true });
  ok(`결승 → 우승 화면(축하 효과, 익명 "작품 n") → 공개하면 "${champName}", 학생 화면: 우승·탈락 안내`);

  teacher.once('dialog', d => d.accept());
  await teacher.click('#againBtn');
  await until(async () => await teacher.locator('#previewView').isVisible(), '다시 하기 → 미리보기');
  for (const k of kids3) await until(async () => !(await k.locator('#playCard').isVisible()), '학생 진행 카드 닫힘');
  await teacher.click('#playBtn');
  await until(async () => await teacher.locator('#playView').isVisible(), '다시 진행');
  teacher.once('dialog', d => d.accept());
  await teacher.click('#stopBtn');
  await until(async () => await teacher.locator('#collectView').isVisible(), '그만하기 → 작품 목록');
  assert.equal(await text(teacher, '#statSubmitted'), '3');
  ok('"같은 작품으로 다시 하기" → 새 대진표, 진행 중 "그만하기" → 작품 목록(작품 3개 그대로)');

  // ── 학생 투표 ──
  await seg('mode', 'vote').click();
  await seg('voteSeconds', '30').click(); // 이름 5초 보기(#26)까지 확인할 만큼 넉넉히
  await seg('anonymous', 'false').click();
  await teacher.click('#makeBtn');
  await until(async () => await teacher.locator('#previewView').isVisible(), '투표용 대진표');
  await teacher.click('#playBtn');
  await until(async () => await teacher.locator('#pBye').isVisible(), '부전승 안내');
  await teacher.click('#byeNext');
  await until(async () => (await text(teacher, '#vTime')).includes('초'), '투표 시작');
  assert.equal(await text(teacher, '#vCount'), '🗳 투표 0 / 3');
  assert.equal(await text(teacher, '#vTeacher'), '', '학생 3명(홀수) → 선생님은 투표 안 함');
  for (const k of kids3) {
    await until(async () => (await text(k, '#pvMsg')).includes('눌러 투표하세요'), '학생 투표 안내');
    await until(async () => (await k.locator('#thumbA').evaluate(img => img.naturalWidth)) > 0, '투표 화면 작은 사진');
  }
  await teacher.click('#sideA');
  await wait(300);
  assert.equal(await text(teacher, '#vCount'), '🗳 투표 0 / 3', '홀수면 선생님이 눌러도 투표 안 됨');
  ok('학생 투표 시작(30초) → 선생님 화면에 남은 시간·투표 수, 학생 화면에 작은 사진과 투표 버튼');

  // ── 투표 안 한 학생(#26): 평소엔 숫자만, [누구?]를 누르면 5초 동안 이름 ──
  assert.equal(await text(teacher, '#vLeft'), '학생 3명 남음');
  assert.equal(await teacher.locator('#vWhoBtn').isVisible(), true);
  assert.equal(await teacher.locator('#vWho').isVisible(), false, '평소에는 이름을 숨김(TV에 띄워져 있으니)');
  await teacher.click('#vWhoBtn');
  assert.equal(await teacher.locator('#vWho').isVisible(), true);
  assert.deepEqual((await teacher.locator('#vWho .chip').allInnerTexts()).sort(), ['<b>굵게</b>', '김민수', '김민수(2)'].sort());
  assert.equal(await teacher.locator('#vWho b b').count(), 0, '이름은 글자 그대로(HTML로 바뀌지 않음)');
  await teacher.screenshot({ path: join(shots, '22-teacher-who.png') });
  const whoShownAt = Date.now();
  await kids3[1].click('#voteA');
  await until(async () => (await teacher.locator('#vWho .chip').count()) === 2, '투표하면 이름이 빠짐');
  assert.equal(await text(teacher, '#vLeft'), '학생 2명 남음');
  for (const k of kids3) {
    const body = await k.locator('body').innerText();
    assert.ok(!body.includes('아직 안 한 학생') && !body.includes('명 남음'), '학생 화면에는 안 한 학생 명단·수 없음');
  }
  await until(async () => !(await teacher.locator('#vWho').isVisible()), '5초 뒤 이름 숨김', 8000);
  const shownMs = Date.now() - whoShownAt;
  assert.ok(shownMs >= 4500, `이름은 약 5초 동안 보임(${shownMs}ms)`);
  assert.equal(await text(teacher, '#vLeft'), '학생 2명 남음', '숫자는 계속 보임');
  ok(`투표 안 한 학생: 평소엔 "학생 n명 남음"만, [🙋 누구?] → 이름 ${Math.round(shownMs / 1000)}초 동안(투표하면 빠짐), 학생 화면엔 없음`);

  const [v1, v2, v3] = kids3;
  await v1.click('#zoomA');
  assert.equal(await v1.locator('#zoomView').isVisible(), true);
  await v1.click('#zoomClose');
  await v1.click('#voteA');
  await v2.click('#voteB');
  await until(async () => (await text(teacher, '#vCount')) === '🗳 투표 2 / 3', '2명 투표');
  assert.equal(await teacher.locator('#sideA .side-votes').innerText(), '', '마감 전에는 득표 숨김');
  assert.equal(await teacher.locator('#sideB .side-votes').innerText(), '');
  assert.match(await text(v1, '#pvMsg'), /투표했어요/);
  assert.equal(await v1.locator('#voteA.chosen').count(), 1);
  assert.equal(await v1.locator('#votesA').innerText(), '', '학생 화면도 득표 숨김');
  await v1.click('#voteB');
  await until(async () => (await v1.locator('#voteB.chosen').count()) === 1, '표 바꾸기');
  await wait(300);
  assert.equal(await text(teacher, '#vCount'), '🗳 투표 2 / 3', '바꿔도 한 사람은 한 표');
  await v1.screenshot({ path: join(shots, '12-student-vote.png'), fullPage: true });
  await teacher.screenshot({ path: join(shots, '13-teacher-vote.png') });
  ok('투표·표 바꾸기 → 투표 수만 보이고 어느 쪽이 몇 표인지는 마감 전까지 숨김');

  await v3.click('#voteB');
  await until(async () => (await text(teacher, '#vTime')) === '투표 마감', '모두 투표 → 바로 마감');
  assert.equal(await teacher.locator('#sideA .side-votes').innerText(), '0표 · 0%');
  assert.equal(await teacher.locator('#sideB .side-votes').innerText(), '3표 · 100%');
  assert.equal(await teacher.locator('#sideB.win').count(), 1);
  assert.equal(await teacher.locator('#vNextBtn').isVisible(), true);
  for (const k of kids3) await until(async () => (await k.locator('#votesB').innerText()) === '3표 · 100%', '학생 화면 결과 공개');
  await teacher.screenshot({ path: join(shots, '14-teacher-vote-result.png') });
  ok('모두 투표하면 시간 전에 바로 마감 → 선생님·학생 화면에 결과(0표 : 3표) 공개');

  await v3.click('#zoomA'); // 크게 보는 중에 다음 경기로 바뀌면 닫혀야 함(옛 작품을 계속 보지 않게)
  assert.equal(await v3.locator('#zoomView').isVisible(), true);
  await teacher.click('#vNextBtn');
  await until(async () => (await text(teacher, '#pRound')) === '결승 · 1 / 1경기', '결승');
  await until(async () => !(await v3.locator('#zoomView').isVisible()), '경기가 바뀌면 크게 보기 닫힘');
  ok('투표 중 🔍로 크게 보고 닫은 뒤 바로 투표, 크게 보는 중에 다음 경기로 바뀌면 저절로 닫힘');
  await until(async () => (await text(teacher, '#vCount')) === '🗳 투표 0 / 3', '결승 투표 시작');
  for (const k of kids3) await until(async () => (await text(k, '#pvMsg')).includes('눌러 투표하세요'), '결승 투표 안내');

  // ── 선생님 화면 새로고침(투표 중) → 이어서 하기 ──
  await v1.click('#voteA');
  await until(async () => (await text(teacher, '#vCount')) === '🗳 투표 1 / 3', '1명 투표');
  await wait(800); // 저장(잠깐 모았다가 한 번에)
  const acceptAll = d => d.accept().catch(() => {});
  teacher.on('dialog', acceptAll); // "페이지를 나갈까요?" 확인
  await teacher.reload();
  teacher.off('dialog', acceptAll);
  await until(async () => await teacher.locator('#resumeCard').isVisible(), '이어서 하기 안내');
  const resumeInfo = await text(teacher, '#resumeInfo');
  assert.match(resumeInfo, new RegExp(`참여 코드 ${code} · 학생 3명 · 작품 3개 · 진행 중`));
  assert.equal(await teacher.locator('#codeCard').isVisible(), false);
  assert.equal(await teacher.locator('#settingsCard').isVisible(), false, '고를 때까지 다른 카드는 숨김');
  await teacher.screenshot({ path: join(shots, '15-teacher-resume.png') });
  ok(`투표 중 선생님 화면 새로고침 → "하던 월드컵이 있어요"(${resumeInfo})`);

  await teacher.click('#resumeBtn');
  await until(async () => await teacher.locator('#playView').isVisible(), '이어서 진행 화면');
  assert.equal(await text(teacher, '#pRound'), '결승 · 1 / 1경기');
  await until(async () => (await text(teacher, '#vTime')) === '⏸ 투표 멈춤', '투표 멈춤 표시');
  assert.match(await text(teacher, '#pTip'), /새로고침으로 투표가 멈췄어요/);
  assert.equal(await text(teacher, '#pCode'), `참여 코드 ${code}`, '같은 참여 코드로 다시 열림');
  for (const k of kids3) await until(async () => (await text(k, '#pvMsg')).includes('다시 열어 줄 거예요'), '학생 자동 재연결', 40000);
  for (const k of kids3) assert.equal(await k.locator('#connBadge').innerText(), '연결됨');
  await until(async () => (await text(teacher, '#vTeacher')) === '👥 다시 연결된 학생 3 / 3명', '돌아온 학생 수');
  ok('이어서 하기 → 같은 코드로 결승 화면 그대로(투표는 멈춤), 학생 3명 모두 저절로 다시 연결');

  await teacher.click('#vRevoteBtn');
  await until(async () => (await text(teacher, '#vCount')) === '🗳 투표 0 / 3', '다시 투표');
  for (const k of kids3) await until(async () => (await text(k, '#pvMsg')).includes('눌러 투표하세요'), '다시 투표 안내');
  ok('"다시 투표" → 돌아온 학생 3명으로 새 투표');

  await v1.click('#voteA');
  await v2.click('#voteB');
  await until(async () => (await text(teacher, '#vCount')) === '🗳 투표 2 / 3', '결승 2명 투표');
  await teacher.click('#vCloseBtn');
  await until(async () => (await text(teacher, '#pTip')).includes('동점'), '동점');
  assert.equal(await teacher.locator('#vNextBtn').isVisible(), false);
  for (const k of kids3) await until(async () => (await text(k, '#pvMsg')).includes('동점'), '학생 화면 동점 안내');
  const champPick = await text(teacher, '#sideB .side-name');
  await teacher.click('#sideB');
  await until(async () => await teacher.locator('#pChamp').isVisible(), '동점 결정 → 우승');
  assert.equal(await text(teacher, '#champName'), champPick);
  for (const k of kids3) {
    await until(async () => (await text(k, '#playTitle')) === `🏆 우승: ${champPick}`, '학생 우승 화면');
    await until(async () => (await k.locator('#playThumb').evaluate(img => img.naturalWidth)) > 0, '우승작 작은 사진');
  }
  ok(`결승: "지금 마감"으로 1:1 동점 → 선생님이 골라 우승("${champPick}"), 학생 화면에도 우승작 사진`);
  await teacher.click('#listBtn');
  await until(async () => await teacher.locator('#collectView').isVisible(), '작품 목록');

  // ── 방 닫기 ──
  teacher.once('dialog', d => d.accept());
  await teacher.click('#endBtn');
  await until(async () => (await text(s2, '#endedTitle')).includes('방을 닫았어요'), '학생 방 종료 표시');
  assert.equal(await s2.locator('#rejoinBtn').isVisible(), false);
  for (const k of kids3) {
    await until(async () => (await text(k, '#endedTitle')).includes('방을 닫았어요'), '모든 학생 방 종료');
    assert.equal(await k.evaluate(() => ['#preview', '#thumbA', '#thumbB', '#playThumb'].filter(id => document.querySelector(id)?.getAttribute('src')).length), 0, '학생 화면의 사진을 모두 비움');
  }
  assert.equal(await teacher.locator('#grid img').count(), 0);
  assert.equal(await teacher.locator('#qrBox svg').count(), 0, '방을 닫으면 QR도 지움');
  assert.equal(await teacher.isDisabled('#qrBigBtn'), true);
  ok('방 닫기 → 학생 화면 "선생님이 방을 닫았어요"');
  await s2.screenshot({ path: join(shots, '4-student-ended.png'), fullPage: true });
  await wait(300);
  await teacher.reload();
  await until(() => teacher.locator('#startCard').isVisible(), '닫은 뒤 새로고침 → 수업 시작하기 화면');
  assert.equal(await teacher.locator('#resumeCard').isVisible(), false, '닫은 방은 이어서 하기 안내가 없음');
  assert.equal(await text(teacher, '#code'), '····');
  await teacher.click('#startBtn');
  await until(async () => /^\d{4}$/.test(await text(teacher, '#code')), '새 방');
  ok('방을 닫은 뒤 새로고침하면 기록이 지워져 [수업 시작하기] → 누르면 새 방');

  // ── 연결 서버 장애 ──
  const s4ctx = await newDevice('학생4');
  await s4ctx.addInitScript(() => { window.addEventListener('DOMContentLoaded', () => { if (window.__fakeNet) window.__fakeNet.serverDown = true; }); });
  const s4 = await open(s4ctx, `/student.html?code=${code}`, '학생4');
  await s4.fill('#inName', '나');
  await s4.click('#joinBtn');
  await until(async () => (await text(s4, '#joinMsg')).includes('연결 서버에 접속할 수 없어요'), '서버 장애 안내', 15000);
  assert.equal(await s4.isEnabled('#joinBtn'), true);
  ok('연결 서버 장애 → 안내, 다시 누를 수 있음');

  // 없는 방
  const s5 = await open(await newDevice('학생5'), '/student.html?code=0000', '학생5');
  await s5.fill('#inName', '다');
  await s5.click('#joinBtn');
  await until(async () => (await text(s5, '#joinMsg')).includes('방을 찾을 수 없어요'), '없는 방 안내');
  ok('없는 코드 → "방을 찾을 수 없어요"');

  await teacher.screenshot({ path: join(shots, '5-teacher-final.png'), fullPage: true });

  // 옛 선생님 주소(teacher.html) → 첫 화면
  const oldT = await open(await newDevice('옛 선생님 주소', { width: 1024, height: 800 }), '/teacher.html', '옛선생님주소');
  await oldT.waitForURL(`${BASE}/`);
  await until(() => oldT.locator('#startCard').isVisible(), '옛 주소로도 첫 화면');
  await oldT.close();
  ok('옛 선생님 주소(teacher.html)로 들어와도 첫 화면(선생님 화면)으로');

  // ── "하던 월드컵이 있어요"에서 바로 방 닫기(#23) ──
  const t2 = await open(await newDevice('선생님2', { width: 1024, height: 800 }), '/', '선생님2');
  await until(() => t2.locator('#startCard').isVisible(), '선생님2 시작 화면');
  await t2.click('#startBtn');
  await until(async () => /^\d{4}$/.test(await text(t2, '#code')), '선생님2 방');
  const code2 = await text(t2, '#code');
  const s7 = await open(await newDevice('학생7'), `/${code2}`, '학생7');
  await s7.fill('#inName', '마');
  await s7.click('#joinBtn');
  await until(async () => (await text(t2, '#statOnline')) === '1', '선생님2 학생 1명');
  await wait(800); // 저장
  const accept2 = d => d.accept().catch(() => {});
  t2.on('dialog', accept2); // "페이지를 나갈까요?"·"방을 닫을까요?" 확인
  await t2.reload();
  await until(async () => await t2.locator('#resumeCard').isVisible(), '선생님2 이어서 하기 안내');
  assert.equal(await t2.isEnabled('#endBtn'), true, '고르기 전에도 방 닫기를 누를 수 있음');
  await t2.click('#endBtn');
  await until(async () => (await text(t2, '#joinUrl')).includes('방을 닫았어요'), '고르기 전 방 닫기');
  assert.equal(await t2.locator('#resumeCard').isVisible(), false);
  assert.equal(await text(t2, '#code'), '····');
  assert.equal(await t2.isDisabled('#endBtn'), true);
  assert.equal(await t2.locator('#qrBigBtn').evaluate(b => getComputedStyle(b).opacity), '0.6', '꺼진 회색 버튼은 흐리게');
  await t2.reload();
  await until(() => t2.locator('#startCard').isVisible(), '선생님2 시작 화면(닫은 뒤)');
  assert.equal(await t2.locator('#resumeCard').isVisible(), false, '닫았으니 이어서 하기 안내 없음');
  t2.off('dialog', accept2);
  ok('"하던 월드컵이 있어요"에서 바로 방 닫기 → 저장 기록 지움, 새로고침하면 [수업 시작하기] / 꺼진 버튼은 흐리게');

  // ── 시작 전에 고른 설정이 방에 그대로(#29) ──
  const checked = (pg, key, value) => pg.locator(`#settingsCard [data-set="${key}"][data-value="${value}"]`).getAttribute('aria-checked');
  await t2.click('#settingsCard [data-set="anonymous"][data-value="true"]');
  await t2.click('#settingsCard [data-set="mode"][data-value="vote"]');
  await t2.click('#settingsCard [data-set="voteSeconds"][data-value="60"]');
  assert.equal(await checked(t2, 'anonymous', 'true'), 'true');
  assert.equal(await checked(t2, 'mode', 'vote'), 'true');
  assert.equal(await t2.evaluate(() => window.__allFakePeers.length), 0, '설정을 바꿔도 방은 안 만들어짐');
  await t2.click('#startBtn');
  await until(async () => /^\d{4}$/.test(await text(t2, '#code')), '선생님2 새 방');
  assert.equal(await checked(t2, 'anonymous', 'true'), 'true');
  assert.equal(await checked(t2, 'mode', 'vote'), 'true');
  assert.equal(await checked(t2, 'voteSeconds', '60'), 'true');
  assert.match(await text(t2, '#settingsHint'), /60초/);
  ok('시작 전에 고른 설정(익명·학생 투표·60초)이 방을 만든 뒤에도 그대로, 고르는 동안 방은 안 만들어짐');

  // ── 바로 찍기 / 사진첩에서 고르기(#27) ──
  const code3 = await text(t2, '#code');
  const cam = await open(await newDevice('카메라 학생'), `/${code3}`, '카메라학생');
  await cam.fill('#inName', '사진');
  await cam.click('#joinBtn');
  await until(async () => (await text(cam, '#phaseInfo')).includes('작품 사진을 올려 주세요'), '카메라 학생 참여');
  assert.equal(await text(cam, '#camBtn'), '📸 바로 찍기');
  assert.equal(await text(cam, '#pickLabel'), '🖼 사진첩에서 고르기');
  assert.equal(await cam.locator('#inFile').getAttribute('capture'), null, '사진첩 버튼은 지금처럼 파일 고르기');
  await cam.screenshot({ path: join(shots, '23-student-two-buttons.png'), fullPage: true });
  const camTracks = () => cam.evaluate(() => (window.__camTracks = document.getElementById('camVideo').srcObject?.getTracks() ?? []).length);
  const camEnded = () => cam.evaluate(() => window.__camTracks.every(t => t.readyState === 'ended'));
  const videoReady = () => cam.locator('#camVideo').evaluate(v => v.videoWidth > 0);
  await cam.click('#camBtn');
  await until(() => cam.locator('#camView').isVisible(), '카메라 화면');
  await until(videoReady, '카메라 영상');
  assert.equal(await cam.locator('#camView').getAttribute('data-facing'), 'environment', '처음엔 뒤쪽 카메라를 원함');
  assert.ok(await camTracks() > 0);
  await cam.keyboard.press('Escape');
  assert.equal(await cam.locator('#camView').isVisible(), false, 'Esc로 닫힘');
  assert.equal(await camEnded(), true, '닫으면 카메라도 꺼짐');
  await cam.click('#camBtn');
  await until(videoReady, '다시 켠 카메라 영상');
  await cam.click('#camSwitch');
  await until(async () => (await cam.locator('#camView').getAttribute('data-facing')) === 'user' && await videoReady(), '카메라 바꾸기 → 앞쪽');
  await cam.screenshot({ path: join(shots, '24-student-camera.png') });
  await cam.click('#camShot');
  await until(() => cam.locator('#camShotImg').isVisible(), '찍은 사진 미리보기');
  assert.equal(await cam.locator('#camUse').isVisible(), true);
  assert.equal(await cam.locator('#camShot').isVisible(), false, '찍은 뒤에는 다시 찍기/보내기만');
  await cam.click('#camRetake');
  assert.equal(await cam.locator('#camVideo').isVisible(), true, '다시 찍기 → 카메라 화면으로');
  await cam.click('#camShot');
  await until(() => cam.locator('#camUse').isVisible(), '다시 찍음');
  const shot = await cam.locator('#camShotImg').evaluate(img => [img.naturalWidth, img.naturalHeight]);
  assert.ok(shot[0] > 0 && shot[1] > 0);
  await camTracks();
  assert.equal(await text(cam, '#camUse'), '✅ 이 사진 쓰기');
  await cam.click('#camUse');
  assert.equal(await cam.locator('#camView').isVisible(), false);
  assert.equal(await camEnded(), true, '사진을 고른 뒤 카메라 꺼짐');
  await until(() => cam.locator('#scanView').isVisible(), '찍은 사진도 네 모서리 맞추기 화면으로(#28)');
  await cam.click('#scanPlain');
  await until(async () => (await text(cam, '#uploadMsg')).includes('도착했어요'), '찍은 사진 도착', 20000);
  await until(async () => (await text(t2, '#statSubmitted')) === '1', '선생님 화면에 찍은 사진');
  const camTile = t2.locator('.tile img').first();
  await until(async () => (await camTile.evaluate(img => img.naturalWidth)) > 0, '선생님 화면 사진 로드');
  const scale = Math.min(1, 1920 / Math.max(...shot));
  assert.deepEqual(await camTile.evaluate(img => [img.naturalWidth, img.naturalHeight]), shot.map(n => Math.round(n * scale)),
    '찍은 사진도 사진첩 사진처럼 긴 변 1920px로 줄여서 보냄(비율 그대로)');
  assert.equal(await text(cam, '#camBtn'), '📸 다시 찍기');
  assert.equal(await text(cam, '#pickLabel'), '🖼 다른 사진으로 바꾸기');
  ok(`바로 찍기: 카메라(뒤→앞 바꾸기) → 찍기 → 다시 찍기 → 보내기(${shot.join('×')} → 긴 변 1920px) → 선생님 화면에 도착, 닫거나 보내면 카메라 꺼짐`);

  // 카메라를 허락하지 않은 기기 → 안내 + 사진첩에서 고르기는 그대로
  const denyCtx = await newDevice('카메라 거절');
  await denyCtx.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('denied'), { name: 'NotAllowedError' }));
  });
  const deny = await open(denyCtx, `/${code3}`, '카메라거절');
  await deny.fill('#inName', '거절');
  await deny.click('#joinBtn');
  await until(async () => (await text(deny, '#phaseInfo')).includes('작품 사진을 올려 주세요'), '거절 학생 참여');
  await deny.click('#camBtn');
  await until(async () => (await text(deny, '#uploadMsg')).includes('허락되지 않았어요'), '카메라 거절 안내');
  assert.equal(await deny.locator('#camView').isVisible(), false);
  assert.match(await text(deny, '#uploadMsg'), /사진첩/);
  await deny.screenshot({ path: join(shots, '25-student-camera-denied.png'), fullPage: true });
  await upload(deny, join(photos, 'drawing.png'));
  await until(async () => (await text(t2, '#statSubmitted')) === '2', '사진첩으로는 그대로 제출');
  ok('카메라를 허락하지 않으면 "허락되지 않았어요…사진첩에서 골라 주세요" 안내, 사진첩에서 고르기는 그대로 됨');

  // ── 네 모서리 맞춰 펴기(#28) ──
  // 책상(어두운 색) 위에 비스듬히 놓인 종이 사진을 브라우저에서 그려 만듦(왼쪽 위 빨간 점, 오른쪽 아래 파란 점)
  const PAPER = [{ x: 330, y: 210 }, { x: 1290, y: 260 }, { x: 1380, y: 1010 }, { x: 250, y: 960 }];
  const RED = { x: 470, y: 340 }, BLUE = { x: 1230, y: 880 };
  const paperB64 = await t2.evaluate(({ PAPER, RED, BLUE }) => {
    const c = document.createElement('canvas');
    c.width = 1600; c.height = 1200;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 1600, 1200);
    grad.addColorStop(0, '#5b4636'); grad.addColorStop(1, '#3d2f25');
    g.fillStyle = grad; g.fillRect(0, 0, 1600, 1200);
    g.beginPath(); PAPER.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath();
    g.fillStyle = '#f4f2ea'; g.fill();
    g.strokeStyle = '#222'; g.lineWidth = 9;
    for (let k = 0; k < 6; k++) { g.beginPath(); g.moveTo(520, 420 + k * 85); g.lineTo(1120, 445 + k * 85); g.stroke(); }
    g.fillStyle = '#e01010'; g.beginPath(); g.arc(RED.x, RED.y, 45, 0, 7); g.fill();
    g.fillStyle = '#1030e0'; g.beginPath(); g.arc(BLUE.x, BLUE.y, 45, 0, 7); g.fill();
    return c.toDataURL('image/jpeg', 0.92).split(',')[1];
  }, { PAPER, RED, BLUE });
  const paperFile = { name: 'paper.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(paperB64, 'base64') };
  const sc = await open(await newDevice('스캔 학생'), `/${code3}`, '스캔학생');
  await sc.fill('#inName', '스캔');
  await sc.click('#joinBtn');
  await until(async () => (await text(sc, '#phaseInfo')).includes('작품 사진을 올려 주세요'), '스캔 학생 참여');
  await sc.setInputFiles('#inFile', paperFile);
  await until(() => sc.locator('#scanView').isVisible(), '네 모서리 맞추기 화면');
  assert.equal(await sc.locator('#scanView').getAttribute('data-found'), 'true');
  assert.match(await text(sc, '#scanHint'), /종이 귀퉁이를 찾아/);
  const auto = [];
  for (let i = 0; i < 4; i++) {
    const p = await handleAt(sc, i);
    auto.push(p);
    assert.ok(Math.hypot(p.x - PAPER[i].x, p.y - PAPER[i].y) < 32, `자동으로 찾은 귀퉁이 ${i}: (${p.x},${p.y}) ≈ (${PAPER[i].x},${PAPER[i].y})`);
  }
  assert.equal(await sc.isEnabled('#scanFlat'), true);
  await sc.screenshot({ path: join(shots, '26-student-scan.png') });
  ok(`사진을 고르면 네 모서리 화면: 종이 귀퉁이를 자동으로 찾아 점 4개(오차 ${Math.round(Math.max(...auto.map((p, i) => Math.hypot(p.x - PAPER[i].x, p.y - PAPER[i].y))))}px 이내)`);

  // 끌기: 끄는 동안 확대 보기, 놓으면 사라짐 / 되돌려 놓기
  const h0 = sc.locator('.scan-handle[data-i="0"]');
  const hb = await h0.boundingBox();
  const cx = hb.x + hb.width / 2, cy = hb.y + hb.height / 2;
  await sc.mouse.move(cx, cy);
  await sc.mouse.down();
  await sc.mouse.move(cx + 50, cy + 40, { steps: 6 });
  assert.equal(await sc.locator('#scanLoupe').isVisible(), true, '끄는 동안 귀퉁이 확대 보기');
  const moved = await handleAt(sc, 0);
  assert.ok(moved.x > auto[0].x + 50 && moved.y > auto[0].y + 40, '점이 손가락을 따라 움직임');
  await sc.screenshot({ path: join(shots, '27-student-scan-drag.png') });
  await sc.mouse.move(cx, cy, { steps: 6 });
  await sc.mouse.up();
  assert.equal(await sc.locator('#scanLoupe').isVisible(), false);
  const back = await handleAt(sc, 0);
  assert.ok(Math.hypot(back.x - auto[0].x, back.y - auto[0].y) < 2, '제자리로 되돌림');
  // 키보드(화살표)로도 옮김
  await sc.focus('.scan-handle[data-i="1"]');
  await sc.keyboard.press('ArrowRight');
  const k1 = await handleAt(sc, 1);
  assert.ok(Math.abs(k1.x - auto[1].x - 12) < 1.5, `화살표 키로 1%씩(${k1.x - auto[1].x})`);
  await sc.keyboard.press('ArrowLeft');
  ok('점 끌기(끄는 동안 귀퉁이 확대 보기)·화살표 키로 옮기기');

  // 한 점을 안쪽으로 넣어 움푹한 모양 → 펴서 보내기 막힘 + 안내
  const stage = await sc.locator('#scanStage').boundingBox();
  await drag(sc, '.scan-handle[data-i="2"]', stage.x + stage.width * 0.45, stage.y + stage.height * 0.45);
  await until(async () => (await text(sc, '#scanHint')).includes('네모 모양'), '움푹한 모양 안내');
  assert.equal(await sc.isDisabled('#scanFlat'), true);
  assert.equal(await sc.isEnabled('#scanPlain'), true, '그대로 보내기는 됨');
  await sc.click('#scanCancel');
  assert.equal(await sc.locator('#scanView').isVisible(), false, '취소하면 닫힘');
  await wait(300);
  assert.equal(await text(t2, '#statSubmitted'), '2', '취소하면 보내지 않음');
  ok('점을 움푹하게 놓으면 "네모 모양이 되게" 안내·펴서 보내기 막힘, 취소하면 아무것도 안 보냄');

  // 다시 골라서 펴서 보내기 → 선생님 화면에 반듯한 종이(책상 없이, 빨간 점은 왼쪽 위·파란 점은 오른쪽 아래)
  await sc.setInputFiles('#inFile', paperFile);
  await until(() => sc.locator('#scanView').isVisible(), '다시 모서리 화면');
  const corners = [];
  for (let i = 0; i < 4; i++) corners.push(await handleAt(sc, i));
  await sc.click('#scanFlat');
  await until(async () => (await text(sc, '#uploadMsg')).includes('도착했어요'), '편 사진 도착', 20000);
  await until(async () => (await text(t2, '#statSubmitted')) === '3', '선생님 화면에 편 사진');
  const flatTile = t2.locator('.tile img').nth(2);
  await until(async () => (await flatTile.evaluate(img => img.naturalWidth)) > 0, '편 사진 로드');
  const want = outputSize(corners);
  const got = await flatTile.evaluate(img => [img.naturalWidth, img.naturalHeight]);
  assert.deepEqual(got, [want.width, want.height], '펼친 크기(마주 보는 변 중 긴 쪽)');
  const toFlat = homography(corners, [{ x: 0, y: 0 }, { x: got[0], y: 0 }, { x: got[0], y: got[1] }, { x: 0, y: got[1] }]);
  const spots = {
    tl: { x: got[0] * 0.03, y: got[1] * 0.03 }, tr: { x: got[0] * 0.97, y: got[1] * 0.03 },
    br: { x: got[0] * 0.97, y: got[1] * 0.97 }, bl: { x: got[0] * 0.03, y: got[1] * 0.97 },
    red: applyHomography(toFlat, RED.x, RED.y), blue: applyHomography(toFlat, BLUE.x, BLUE.y),
  };
  const colors = await flatTile.evaluate((img, spots) => {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const out = {};
    for (const [k, p] of Object.entries(spots)) out[k] = [...g.getImageData(Math.round(p.x), Math.round(p.y), 1, 1).data.slice(0, 3)];
    return out;
  }, spots);
  for (const k of ['tl', 'tr', 'br', 'bl']) assert.ok(colors[k].every(v => v > 190), `귀퉁이(${k})까지 종이(책상 아님): ${colors[k]}`);
  assert.ok(colors.red[0] > 150 && colors.red[1] < 90 && colors.red[2] < 90, `빨간 점이 제자리(왼쪽 위): ${colors.red}`);
  assert.ok(colors.blue[2] > 150 && colors.blue[0] < 90, `파란 점이 제자리(오른쪽 아래): ${colors.blue}`);
  assert.ok(spots.red.x < got[0] / 2 && spots.red.y < got[1] / 2 && spots.blue.x > got[0] / 2 && spots.blue.y > got[1] / 2, '좌우·위아래가 뒤집히지 않음');
  await t2.screenshot({ path: join(shots, '28-teacher-scan-result.png'), fullPage: true });
  ok(`펴서 보내기 → 선생님 화면에 반듯한 종이 ${got.join('×')}(네 귀퉁이까지 종이, 책상 없음, 빨간 점·파란 점 제자리)`);

  // 종이를 못 찾는 사진(밋밋한 벽 사진) → 점을 가장자리에 두고 안내
  const plainB64 = await t2.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 800; c.height = 600;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 800, 600);
    grad.addColorStop(0, '#c9c4bb'); grad.addColorStop(1, '#b3aea5');
    g.fillStyle = grad; g.fillRect(0, 0, 800, 600);
    return c.toDataURL('image/jpeg', 0.9).split(',')[1];
  });
  await sc.setInputFiles('#inFile', { name: 'wall.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(plainB64, 'base64') });
  await until(() => sc.locator('#scanView').isVisible(), '모서리 화면(못 찾음)');
  assert.equal(await sc.locator('#scanView').getAttribute('data-found'), 'false');
  assert.match(await text(sc, '#scanHint'), /종이를 찾지 못했어요/);
  await sc.screenshot({ path: join(shots, '29-student-scan-missing.png') });
  assert.deepEqual(await handleAt(sc, 0), { x: 32, y: 24 }, '점은 가장자리에서 4% 안쪽');
  await sc.keyboard.press('Escape');
  assert.equal(await sc.locator('#scanView').isVisible(), false, 'Esc로 취소');
  ok('종이를 못 찾으면 "네 점을 끌어서 맞춰 주세요" 안내(점은 가장자리 근처), Esc로 취소');

  // 연결 도구를 못 불러온 경우(학교에서 unpkg 차단 등)
  const s6ctx = await browser.newContext();
  await s6ctx.route('https://unpkg.com/**', r => r.abort());
  const s6 = await s6ctx.newPage();
  await s6.goto(`${BASE}/student.html?code=1234`);
  await s6.fill('#inName', '라');
  await s6.click('#joinBtn');
  await until(async () => (await text(s6, '#joinMsg')).includes('연결 도구를 불러오지 못했어요'), '도구 없음 안내');
  ok('연결 도구(PeerJS)를 못 불러오면 안내');

  const realErrors = errors.filter(e => !/Failed to load resource/.test(e));
  assert.deepEqual(realErrors, [], '페이지 오류 없음');
  ok('모든 창에서 스크립트 오류 없음');
  console.log(`\n브라우저 테스트 ${step}개 통과`);
} catch (e) {
  console.error('\n❌ 실패:', e.message);
  if (errors.length) console.error('페이지 오류:', errors);
  for (const p of pages) { if (!p.isClosed()) await p.screenshot({ path: join(shots, `fail-${p.label}.png`), fullPage: true }).catch(() => {}); }
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
