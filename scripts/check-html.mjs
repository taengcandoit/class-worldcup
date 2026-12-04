// HTML 파일 안의 <script> 코드에 문법 오류가 없는지 검사합니다.
// 사용법: node scripts/check-html.mjs [파일들...]  (생략하면 저장소의 모든 .html 검사)
import { readFileSync, readdirSync, statSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

function findHtml(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...findHtml(p));
    else if (name.endsWith('.html')) out.push(p);
  }
  return out;
}

const files = process.argv.length > 2 ? process.argv.slice(2) : findHtml('.');
const tmp = mkdtempSync(join(tmpdir(), 'check-'));
let failed = 0;

for (const file of files) {
  const html = readFileSync(file, 'utf8');
  // src 속성이 없는 인라인 스크립트만 검사
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  scripts.forEach((code, i) => {
    const tmpFile = join(tmp, `script-${i}.js`);
    writeFileSync(tmpFile, code);
    try {
      execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });
      console.log(`✅ ${file} (스크립트 ${i + 1})`);
    } catch (e) {
      failed++;
      console.error(`❌ ${file} (스크립트 ${i + 1})\n${e.stderr?.toString() || e.message}`);
    }
  });
}

// 화면에서 불러오는 모듈 파일(src/*.mjs)도 문법 검사
let modules = 0;
if (process.argv.length <= 2) {
  for (const name of readdirSync('src')) {
    if (!name.endsWith('.mjs')) continue;
    modules++;
    try {
      execFileSync(process.execPath, ['--check', join('src', name)], { stdio: 'pipe' });
    } catch (e) {
      failed++;
      console.error(`❌ src/${name}\n${e.stderr?.toString() || e.message}`);
    }
  }
}

if (failed) { console.error(`\n문법 오류 ${failed}건`); process.exit(1); }
console.log(`\n검사한 HTML ${files.length}개, 모듈 ${modules}개 — 문법 오류 없음`);
