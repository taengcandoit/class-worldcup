// 교실 리허설(#11 사전 점검): 선생님 1명 + 학생 13명(홀수 → 부전승)으로
// 이름 보이기/익명 × 선생님 클릭/학생 투표 4가지 조합을 처음부터 우승까지 진행.
// 중간에 학생 와이파이 끊김 → 자동 재접속, 투표 중 선생님 새로고침 → 이어서 하기도 확인.
//
// 사용법(이 저장소 폴더에서): node tests/e2e/classroom.mjs [사진 폴더] [학생 수=13]
// - 인터넷 없이 돌도록 PeerJS 대신 가짜 연결 도구(fake-peerjs.js)를 끼워 넣음
// - 사진 폴더에 tall.jpg, drawing.png 필요
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';
import { startServer } from './server.mjs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require('/opt/npm-tools/node_modules/playwright'); }

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const photos = process.argv[2] ?? '/tmp/e2e';
const COUNT = Number(process.argv[3] ?? 13);
const shots = join(photos, 'shots');
mkdirSync(shots, { recursive: true });
const PORT = 8766;
const BASE = `http://localhost:${PORT}`;
const fakePeer = readFileSync(join(here, 'fake-peerjs.js'), 'utf8');

const server = await startServer(root, PORT); // vercel.json의 rewrites(짧은 주소)까지 적용
const browser = await playwright.chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const pages = [];
const errors = [];
const queues = new Map();

async function newDevice(viewport) {
  const ctx = await browser.newContext({ viewport });
  await ctx.route('https://unpkg.com/**', route => route.fulfill({ contentType: 'text/javascript', body: fakePeer }));
  await ctx.exposeBinding('__relay', async (_src, raw) => {
    for (const p of pages) {
      if (p.isClosed()) continue;
      const next = (queues.get(p) ?? Promise.resolve()).then(() => p.evaluate(m => window.__relayRecv && window.__relayRecv(m), raw)).catch(() => {});
      queues.set(p, next);
    }
  });
  return ctx;
}
async function open(path, name, viewport = { width: 390, height: 800 }) {
  const page = await (await newDevice(viewport)).newPage();
  page.on('pageerror', e => errors.push(`[${name}] ${e.message}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`[${name}] console: ${m.text()}`); });
  pages.push(page);
  await page.goto(BASE + path);
  return page;
}
const text = (page, sel) => page.locator(sel).innerText();
const visible = (page, sel) => page.locator(sel).isVisible();
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 15000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { if (await fn()) return; } catch (e) { last = e; }
    await wait(100);
  }
  throw new Error(`시간 초과: ${what}${last ? ' / ' + last.message : ''}`);
}
let step = 0;
const ok = msg => console.log(`✅ ${++step}. ${msg}`);
const rng = (seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; })(11);

try {
  const t0 = Date.now();
  const teacher = await open('/', '교사', { width: 1280, height: 900 });
  await until(() => teacher.locator('#startCard').isVisible(), '수업 시작하기 화면'); // #29
  await teacher.click('#startBtn');
  await until(async () => /^\d{4}$/.test(await text(teacher, '#code')), '참여 코드');
  const code = await text(teacher, '#code');
  // 효과음은 끔(테스트 기기에서 소리 안 나게) — 버튼이 동작하는지도 함께 확인
  await teacher.click('#soundBtn');
  assert.equal(await text(teacher, '#soundBtn'), '🔇 효과음 끔');

  // ── 학생 입장·제출 ──
  const kids = [];
  const names = Array.from({ length: COUNT }, (_, i) => `학생${String(i + 1).padStart(2, '0')}`);
  for (const [i, name] of names.entries()) {
    // 절반은 QR·짧은 주소(/코드), 나머지는 학생 화면에서 코드를 직접 입력
    const k = await open(i % 2 ? `/${code}` : '/student.html', name);
    if (i % 2 === 0) await k.fill('#inCode', code);
    await k.fill('#inName', name);
    await k.click('#joinBtn');
    await until(async () => (await text(k, '#phaseInfo')).includes('작품 사진을 올려 주세요'), `${name} 참여`);
    await k.setInputFiles('#inFile', join(photos, i % 2 ? 'drawing.png' : 'tall.jpg'));
    // 네 모서리 맞추기 화면(#28): 절반은 그대로, 절반은 펴서 보내기
    await until(() => k.locator('#scanView').isVisible(), `${name} 모서리 화면`, 20000);
    await k.click(i % 4 < 2 ? '#scanPlain' : '#scanFlat');
    kids.push(k);
  }
  await until(async () => (await text(teacher, '#statSubmitted')) === String(COUNT), `작품 ${COUNT}개`, 60000);
  assert.equal(await text(teacher, '#statOnline'), String(COUNT));
  ok(`학생 ${COUNT}명 입장·제출 (${Math.round((Date.now() - t0) / 1000)}초)`);

  const seg = (key, value) => teacher.locator(`#settingsCard button[data-set="${key}"][data-value="${value}"]`);
  const combos = [
    { anonymous: false, mode: 'teacher', label: '이름 보이기 · 선생님 클릭' },
    { anonymous: true, mode: 'teacher', label: '익명 · 선생님 클릭' },
    { anonymous: false, mode: 'vote', label: '이름 보이기 · 학생 투표', drop: true },
    { anonymous: true, mode: 'vote', label: '익명 · 학생 투표', refresh: true },
  ];
  const summary = [];

  for (const combo of combos) {
    const start = Date.now();
    await seg('anonymous', String(combo.anonymous)).click();
    await seg('mode', combo.mode).click();
    if (combo.mode === 'vote') await seg('voteSeconds', '10').click();
    await teacher.click('#makeBtn');
    await until(() => visible(teacher, '#previewView'), '대진표');
    const firstNames = await teacher.locator('#bracket .entry-name').allInnerTexts();
    assert.equal(firstNames.length, COUNT);
    assert.equal(await teacher.locator('#bracket .match.bye').count(), COUNT % 2, '홀수면 1라운드 부전승 1');
    if (combo.anonymous) assert.ok(firstNames.every(n => /^작품 \d+$/.test(n)), '익명이면 작품 번호');
    else assert.deepEqual([...firstNames].sort(), [...names].sort(), '이름 보이기면 이름');
    await teacher.click('#playBtn');
    await until(() => visible(teacher, '#playView'), '진행 화면');

    let matches = 0, byes = 0, dropped = false, refreshed = false;
    for (let guard = 0; guard < 200; guard++) {
      if (await visible(teacher, '#pChamp')) break;
      if (await visible(teacher, '#pBye')) {
        byes++;
        if (combo.anonymous) assert.match(await text(teacher, '#byeName'), /^작품 \d+$/);
        await teacher.click('#byeNext');
        await until(async () => !(await visible(teacher, '#pBye')), '부전승 넘기기');
        continue;
      }
      if (!(await visible(teacher, '#pMatch'))) { await wait(100); continue; }
      const round = await text(teacher, '#pRound');
      if (combo.mode === 'teacher') {
        await teacher.click(rng() < 0.5 ? '#sideA' : '#sideB');
        await until(async () => (await text(teacher, '#pRound')) !== round || await visible(teacher, '#pChamp') || await visible(teacher, '#pBye'), '다음 경기', 5000);
        matches++;
        continue;
      }
      // 학생 투표: 투표가 열린 것을 확인하고 모두 투표
      await until(async () => /^⏱/.test(await text(teacher, '#vTime')), '투표 열림');
      const total = Number((await text(teacher, '#vCount')).match(/\/ (\d+)/)[1]);
      assert.equal(total, COUNT % 2 ? COUNT : COUNT + 1, '접속한 학생 모두 투표자(짝수면 선생님 포함)');
      if (combo.drop && !dropped && matches === 2) {
        // 한 학생의 와이파이가 끊김 → 그 경기는 그 학생을 기다리지 않고, 저절로 다시 들어옴
        dropped = true;
        await kids[3].evaluate(() => window.__fakeDropAll());
        await until(async () => (await text(kids[3], '#connBadge')).includes('연결됨'), '끊긴 학생 자동 재접속', 20000);
      }
      if (combo.refresh && !refreshed && matches === 4) {
        refreshed = true;
        await kids[0].click('#voteA');
        await wait(800);
        const accept = d => d.accept().catch(() => {});
        teacher.on('dialog', accept);
        await teacher.reload();
        teacher.off('dialog', accept);
        await until(() => visible(teacher, '#resumeCard'), '이어서 하기 안내');
        await teacher.click('#resumeBtn');
        await until(async () => (await text(teacher, '#vTime')) === '⏸ 투표 멈춤', '투표 멈춤');
        assert.equal(await text(teacher, '#pCode'), `참여 코드 ${code}`);
        // 학생 화면은 15초쯤 뒤 끊긴 것을 알아채고 다시 연결 → 선생님 화면에 돌아온 학생 수가 보임
        await until(async () => (await text(teacher, '#vTeacher')) === `👥 다시 연결된 학생 ${COUNT} / ${COUNT}명`, '모두 돌아옴', 45000);
        for (const k of kids) await until(async () => (await text(k, '#pvMsg')).includes('다시 열어 줄 거예요'), '학생 화면 투표 멈춤 안내', 10000);
        await teacher.click('#vRevoteBtn');
        await until(async () => /^⏱/.test(await text(teacher, '#vTime')), '다시 투표');
      }
      for (const k of kids) {
        await until(async () => (await k.locator('#voteA.noclick').count()) === 0, '학생 투표 가능', 10000);
        await k.click(rng() < 0.5 ? '#voteA' : '#voteB');
      }
      if ((await text(teacher, '#vTeacher')).includes('선생님도 한 표')) await teacher.click('#sideA');
      await until(async () => (await text(teacher, '#vTime')) === '투표 마감', '모두 투표 → 바로 마감', 10000);
      if (await visible(teacher, '#vNextBtn')) await teacher.click('#vNextBtn');
      else await teacher.click('#sideA'); // 동점이면 선생님이 고름
      await until(async () => (await text(teacher, '#pRound')) !== round || await visible(teacher, '#pChamp') || await visible(teacher, '#pBye'), '다음 경기', 5000);
      matches++;
    }
    await until(() => visible(teacher, '#pChamp'), '우승');
    assert.equal(matches, COUNT - 1, `경기 수 = 작품 수 − 1 (${COUNT - 1})`);
    if (combo.anonymous) {
      assert.match(await text(teacher, '#champName'), /^작품 \d+$/);
      await teacher.click('#revealBtn');
    }
    await until(async () => names.includes(await text(teacher, '#champName')), '우승자 이름');
    const champ = await text(teacher, '#champName');
    for (const k of kids) await until(async () => (await text(k, '#playTitle')) === `🏆 우승: ${champ}`, '학생 화면 우승');
    const secs = Math.round((Date.now() - start) / 1000);
    summary.push(`${combo.label}: 경기 ${matches} · 부전승 ${byes} · ${secs}초${dropped ? ' · 학생 끊김→재접속' : ''}${refreshed ? ' · 선생님 새로고침→이어서' : ''}`);
    ok(`${combo.label} → 경기 ${matches}개·부전승 ${byes}번 → 우승 "${champ}" (${secs}초)`);

    if (combo === combos.at(-1)) {
      await teacher.click('#reportBtn');
      await until(() => visible(teacher, '#reportText'), '수업 기록');
      const report = await teacher.locator('#reportText').inputValue();
      assert.match(report, new RegExp(`- 참여: 학생 ${COUNT}명\\(최대 동시 접속 ${COUNT}명\\) · 작품 ${COUNT}개`));
      assert.match(report, /우승까지 4번 진행/);
      assert.match(report, /끊김 1번\(기기 1대\)/);
      assert.match(report, /선생님 화면 새로고침 1번/);
      assert.ok(!names.some(n => report.includes(n)), '수업 기록에 학생 이름 없음');
      await teacher.screenshot({ path: join(shots, '18-teacher-report.png'), fullPage: true });
      console.log('\n' + report + '\n');
      ok('수업 기록 복사: 걸린 시간·참여 학생·끊긴 기기·새로고침 횟수');
    }
    await teacher.click('#listBtn');
    await until(() => visible(teacher, '#collectView'), '작품 목록');
  }

  const realErrors = errors.filter(e => !/Failed to load resource/.test(e));
  assert.deepEqual(realErrors, [], '페이지 오류 없음');
  ok('모든 창에서 스크립트 오류 없음');
  console.log(`\n교실 리허설 통과 (학생 ${COUNT}명, 전체 ${Math.round((Date.now() - t0) / 1000)}초)\n- ${summary.join('\n- ')}`);
} catch (e) {
  console.error('\n❌ 실패:', e.message);
  if (errors.length) console.error('페이지 오류:', errors);
  if (pages[0] && !pages[0].isClosed()) await pages[0].screenshot({ path: join(shots, 'fail-classroom-teacher.png'), fullPage: true }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
