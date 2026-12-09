// 브라우저 테스트용 정적 서버 — Vercel처럼 vercel.json의 rewrites를 적용(#21)
// 짧은 주소(/1234 → student.html)를 배포 설정 그대로 확인하려고 씀
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
};

/** vercel.json의 "/:name(정규식)" 형태를 정규식으로 */
export function rewriteRules(root) {
  const cfg = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
  return (cfg.rewrites ?? []).map(r => ({
    re: new RegExp('^' + r.source.replace(/:\w+\(([^)]+)\)/g, '($1)') + '$'),
    destination: r.destination,
  }));
}

export function startServer(root, port) {
  const rules = rewriteRules(root);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let path = decodeURIComponent(url.pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = join(root, normalize(path).replace(/^(\.\.[/\\])+/, ''));
    let target = file;
    // Vercel과 같이: 실제 파일이 있으면 그 파일, 없으면 rewrites
    const exists = await stat(file).then(s => s.isFile(), () => false);
    if (!exists) {
      const rule = rules.find(r => r.re.test(url.pathname));
      if (rule) target = join(root, rule.destination);
    }
    try {
      const body = await readFile(target);
      res.writeHead(200, { 'Content-Type': TYPES[extname(target)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
    }
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve(server)));
}
