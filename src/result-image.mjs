// 우리 반 월드컵 — 결과 이미지 저장(우승작 사진, 전체 대진표)
//
// 위치·크기 계산(champLayout, bracketLayout, champCaption, resultFileName)은 화면과 분리된 순수 코드라
// node 테스트로 확인하고, 그리기(drawChampion, drawBracket)는 브라우저 canvas로 합니다.
// 사진은 선생님 브라우저 안에서만 그려지고 어디에도 올라가지 않아요.

export const FOOTER_TEXT = 'by.아기강최';
const FONT = '-apple-system, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Noto Sans CJK KR", sans-serif';
const C = { bg: '#f6f4ef', card: '#ffffff', ink: '#222222', sub: '#6b6b6b', line: '#e7e3da', main: '#4b5bdc', gold: '#ffd23f', goldInk: '#8a6400', win: '#fff6d6', lose: '#f1f0ec' };

/** 우승 이미지에 쓸 이름: 익명이고 아직 공개 전이면 생략(null) */
export function champCaption({ label, anonymous, revealed }) {
  if (anonymous && !revealed) return null;
  const s = typeof label === 'string' ? label.trim() : '';
  return s || null;
}

/** 저장 파일 이름: class-worldcup-champion-2026-12-08.png
 *  (한글 파일 이름은 일부 브라우저에서 "download"로 바뀌어 저장돼서 영문으로) */
export function resultFileName(kind, date = new Date()) {
  const p = n => String(n).padStart(2, '0');
  const d = `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
  return `class-worldcup-${kind === 'bracket' ? 'bracket' : 'champion'}-${d}.png`;
}

/** 날짜 표시: 2026년 12월 8일 */
export function dateText(date = new Date()) {
  return `${date.getFullYear()}년 ${date.getMonth() + 1}월 ${date.getDate()}일`;
}

/** 우승 이미지(세로 4:5) 칸 위치 */
export function champLayout({ hasName }) {
  const W = 1080, H = 1350, M = 60;
  const photo = { x: M + 20, y: 250, w: W - 2 * (M + 20), h: hasName ? 820 : 900 };
  return {
    width: W, height: H,
    frame: { x: M / 2, y: M / 2, w: W - M, h: H - M },
    title: { x: W / 2, y: 130 },
    subtitle: { x: W / 2, y: 200 },
    photo,
    name: hasName ? { x: W / 2, y: photo.y + photo.h + 95, maxWidth: W - 2 * M - 40 } : null,
    info: { x: W / 2, y: H - 120 },
    footer: { x: W / 2, y: H - 62 },
  };
}

/**
 * 전체 대진표 위치 계산
 * 라운드마다 한 줄(열)로 놓고, 열 안의 경기 칸은 세로로 고르게 펼침. 마지막 열은 우승.
 * @param {{ rounds: Array<{ name, matches: Array<{a,b,winner,votes}>, bye }>, champion }} t
 */
export function bracketLayout(t, { colW = 320, gapX = 56, rowH = 64, pad = 10, gapY = 18, margin = 40, header = 150, colHeader = 46, footer = 70 } = {}) {
  const rounds = Array.isArray(t?.rounds) ? t.rounds : [];
  const matchH = pad * 2 + rowH * 2 + 6;
  const byeH = pad * 2 + rowH;
  const champH = pad * 2 + rowH * 2 + 40;
  const heightOf = list => list.reduce((s, b) => s + b.h, 0) + gapY * Math.max(0, list.length - 1);

  const colsRaw = rounds.map(r => {
    const boxes = r.matches.map(m => ({ kind: 'match', a: m.a, b: m.b, winner: m.winner ?? null, votes: m.votes ?? null, h: matchH }));
    if (r.bye !== null && r.bye !== undefined) boxes.push({ kind: 'bye', a: r.bye, h: byeH });
    return { title: r.name, boxes };
  });
  if (t?.champion) colsRaw.push({ title: '우승', boxes: [{ kind: 'champion', a: t.champion, h: champH }] });

  const bodyH = Math.max(champH, ...colsRaw.map(c => heightOf(c.boxes)));
  const top = margin + header + colHeader;
  const width = margin * 2 + colsRaw.length * colW + Math.max(0, colsRaw.length - 1) * gapX;
  const height = top + bodyH + footer + margin;

  const columns = colsRaw.map((c, i) => {
    const x = margin + i * (colW + gapX);
    const used = heightOf(c.boxes);
    // 남는 세로 공간은 칸 사이에 고르게 나눔(한 칸이면 가운데)
    const extra = bodyH - used;
    const n = c.boxes.length;
    let y = top + (n === 1 ? extra / 2 : 0);
    const step = n > 1 ? extra / (n - 1) : 0;
    const boxes = c.boxes.map(b => {
      const box = { ...b, x, y, w: colW };
      y += b.h + gapY + step;
      return box;
    });
    return { title: c.title, x, w: colW, headerY: top - colHeader / 2, boxes };
  });
  return { width, height, margin, top, bodyH, rowH, pad, title: { x: width / 2, y: margin + 62 }, subtitle: { x: width / 2, y: margin + 112 }, footer: { x: width / 2, y: height - margin - 20 }, columns };
}

// ───────────── 그리기(브라우저) ─────────────

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function star(ctx, cx, cy, r, color) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    ctx.lineTo(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

/** 글자가 넘치면 …으로 줄임 */
export function fitText(ctx, text, maxWidth) {
  const s = String(text ?? '');
  if (ctx.measureText(s).width <= maxWidth) return s;
  let lo = 0, hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(s.slice(0, mid) + '…').width <= maxWidth) lo = mid; else hi = mid - 1;
  }
  return s.slice(0, lo) + '…';
}

/** 사진을 칸 안에 그리기(cover: 꽉 채워 자르기, contain: 다 보이게) */
function drawPhoto(ctx, img, x, y, w, h, { fit = 'cover', radius = 12, bg = '#f0eee9' } = {}) {
  ctx.save();
  roundRect(ctx, x, y, w, h, radius);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.clip();
  if (img) {
    const iw = img.width, ih = img.height;
    const s = fit === 'cover' ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih);
    const dw = iw * s, dh = ih * s;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }
  ctx.restore();
}

function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

/** 작품 사진 불러오기(못 읽으면 null — 회색 칸으로 그림) */
export async function loadPhoto(item) {
  if (!item?.data) return null;
  try { return await createImageBitmap(new Blob([item.data], { type: item.mime })); } catch { return null; }
}

/**
 * 우승작 이미지
 * @param {{ photo: ImageBitmap|null, name: string|null, entryCount: number, date?: Date }} o
 */
export function drawChampion({ photo, name, entryCount, date = new Date() }) {
  const L = champLayout({ hasName: Boolean(name) });
  const canvas = makeCanvas(L.width, L.height);
  const ctx = canvas.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 0, L.height);
  g.addColorStop(0, '#fff3c4');
  g.addColorStop(0.45, '#fffaf0');
  g.addColorStop(1, '#ffffff');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, L.width, L.height);
  ctx.lineWidth = 10;
  ctx.strokeStyle = C.gold;
  roundRect(ctx, L.frame.x, L.frame.y, L.frame.w, L.frame.h, 36);
  ctx.stroke();

  for (const [x, y, r] of [[130, 120, 26], [950, 120, 26], [200, 190, 14], [880, 190, 14], [90, 1240, 18], [990, 1240, 18]]) star(ctx, x, y, r, C.gold);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = C.ink;
  ctx.font = `900 92px ${FONT}`;
  ctx.fillText('우승', L.title.x, L.title.y);
  ctx.fillStyle = C.goldInk;
  ctx.font = `800 34px ${FONT}`;
  ctx.fillText('우리 반 월드컵', L.subtitle.x, L.subtitle.y);

  drawPhoto(ctx, photo, L.photo.x, L.photo.y, L.photo.w, L.photo.h, { fit: 'contain', radius: 24, bg: '#f3efe4' });
  ctx.lineWidth = 6;
  ctx.strokeStyle = C.gold;
  roundRect(ctx, L.photo.x, L.photo.y, L.photo.w, L.photo.h, 24);
  ctx.stroke();

  if (L.name) {
    ctx.fillStyle = C.ink;
    ctx.font = `900 64px ${FONT}`;
    ctx.fillText(fitText(ctx, name, L.name.maxWidth), L.name.x, L.name.y);
  }
  ctx.fillStyle = C.sub;
  ctx.font = `600 30px ${FONT}`;
  ctx.fillText(`${dateText(date)} · 참가 작품 ${entryCount}개`, L.info.x, L.info.y);
  ctx.fillStyle = '#aaaaaa';
  ctx.font = `500 24px ${FONT}`;
  ctx.fillText(FOOTER_TEXT, L.footer.x, L.footer.y);
  return canvas;
}

/**
 * 전체 대진표 이미지
 * @param {{ tournament, labelOf: (id)=>string, photos: Map<string, ImageBitmap|null>, date?: Date }} o
 */
export function drawBracket({ tournament, labelOf, photos, date = new Date() }) {
  const L = bracketLayout(tournament);
  const canvas = makeCanvas(L.width, L.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, L.width, L.height);
  ctx.textBaseline = 'middle';

  ctx.textAlign = 'center';
  ctx.fillStyle = C.ink;
  ctx.font = `900 52px ${FONT}`;
  ctx.fillText('우리 반 월드컵 대진표', L.title.x, L.title.y);
  ctx.fillStyle = C.sub;
  ctx.font = `600 26px ${FONT}`;
  const vote = tournament.mode === 'vote';
  ctx.fillText(`${dateText(date)} · 작품 ${tournament.entries.length}개 · ${vote ? '학생 투표' : '선생님이 고름'}`, L.subtitle.x, L.subtitle.y);

  const { rowH, pad } = L;
  const imgS = rowH - 8;
  const row = (box, id, y, state, votes) => {
    const x = box.x + pad;
    const w = box.w - pad * 2;
    if (state === 'win') {
      roundRect(ctx, x - 4, y, w + 8, rowH, 10);
      ctx.fillStyle = C.win;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = C.gold;
      ctx.stroke();
    }
    ctx.globalAlpha = state === 'lose' ? 0.45 : 1;
    drawPhoto(ctx, photos.get(id) ?? null, x + 4, y + 4, imgS, imgS, { radius: 8 });
    const tx = x + imgS + 16;
    const votesText = votes === null || votes === undefined ? '' : `${votes}표`;
    ctx.font = `800 22px ${FONT}`;
    const vw = votesText ? ctx.measureText(votesText).width + 12 : 0;
    ctx.textAlign = 'left';
    ctx.fillStyle = C.ink;
    ctx.font = `${state === 'win' ? 800 : 600} 24px ${FONT}`;
    ctx.fillText(fitText(ctx, labelOf(id), w - (tx - x) - vw - 6), tx, y + rowH / 2);
    if (votesText) {
      ctx.textAlign = 'right';
      ctx.fillStyle = C.main;
      ctx.font = `800 22px ${FONT}`;
      ctx.fillText(votesText, x + w - 4, y + rowH / 2);
    }
    ctx.globalAlpha = 1;
  };

  for (const col of L.columns) {
    ctx.textAlign = 'center';
    ctx.fillStyle = col.title === '우승' ? C.goldInk : C.ink;
    ctx.font = `900 28px ${FONT}`;
    ctx.fillText(col.title, col.x + col.w / 2, col.headerY);
    for (const box of col.boxes) {
      roundRect(ctx, box.x, box.y, box.w, box.h, 14);
      ctx.fillStyle = box.kind === 'bye' ? '#fff4dc' : box.kind === 'champion' ? '#fff3c4' : C.card;
      ctx.fill();
      ctx.lineWidth = box.kind === 'champion' ? 5 : 2;
      ctx.strokeStyle = box.kind === 'champion' ? C.gold : C.line;
      ctx.stroke();
      if (box.kind === 'match') {
        const st = side => box.winner === null ? 'none' : box.winner === box[side] ? 'win' : 'lose';
        row(box, box.a, box.y + pad, st('a'), box.votes?.a);
        row(box, box.b, box.y + pad + rowH + 6, st('b'), box.votes?.b);
      } else if (box.kind === 'bye') {
        row(box, box.a, box.y + pad, 'none', null);
        ctx.textAlign = 'right';
        ctx.fillStyle = C.goldInk;
        ctx.font = `800 20px ${FONT}`;
        ctx.fillText('부전승', box.x + box.w - pad - 4, box.y + pad + rowH / 2);
      } else {
        const s = rowH * 2;
        drawPhoto(ctx, photos.get(box.a) ?? null, box.x + (box.w - s) / 2, box.y + pad, s, s, { fit: 'contain', radius: 10 });
        ctx.textAlign = 'center';
        ctx.fillStyle = C.ink;
        ctx.font = `900 26px ${FONT}`;
        ctx.fillText(fitText(ctx, labelOf(box.a), box.w - 24), box.x + box.w / 2, box.y + pad + s + 22);
      }
    }
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = '#aaaaaa';
  ctx.font = `500 20px ${FONT}`;
  ctx.fillText(FOOTER_TEXT, L.footer.x, L.footer.y);
  return canvas;
}

/** canvas → PNG 파일 내려받기 */
export function downloadCanvas(canvas, fileName) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) { reject(new Error('이미지를 만들지 못했어요.')); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      resolve(blob.size);
    }, 'image/png');
  });
}
