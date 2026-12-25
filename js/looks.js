// Compare, second half: differences you can see but not read (pictures, lines, colors, letter size and style, words that moved).
import { busy } from './ui.js';

const SCALE = 1.25, CELL = 5;

async function shot(pdf, n) {
  const page = await pdf.getPage(n), vp = page.getViewport({ scale: SCALE }), c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); await page.render({ canvasContext: g, viewport: vp }).promise;
  const font = name => { try { return page.commonObjs.has(name) ? page.commonObjs.get(name)?.name || '' : ''; } catch { return ''; } };
  return { c, g, W: c.width, H: c.height, ptW: vp.width / SCALE, font };
}
/** The color of a word's letters: the average of the dots that stand out most from the paper around them. */
function inkOf(s, w) {
  const x = Math.max(0, Math.floor(w.x * SCALE)), y = Math.max(0, Math.floor(w.y * SCALE)), W = Math.min(s.W - x, Math.ceil(w.w * SCALE)), H = Math.min(s.H - y, Math.ceil(w.h * SCALE)); if (W < 2 || H < 2) return null;
  const d = s.g.getImageData(x, y, W, H).data, tally = new Map(); let paper = 0, most = 0;
  for (let i = 0; i < d.length; i += 4) { const k = (d[i] >> 4 << 8) | (d[i + 1] >> 4 << 4) | (d[i + 2] >> 4), n = (tally.get(k) || 0) + 1; tally.set(k, n); if (n > most) { most = n; paper = k; } }
  const back = [(paper >> 8 << 4) + 8, ((paper >> 4 & 15) << 4) + 8, ((paper & 15) << 4) + 8], dots = [];
  for (let i = 0; i < d.length; i += 4) dots.push([Math.abs(d[i] - back[0]) + Math.abs(d[i + 1] - back[1]) + Math.abs(d[i + 2] - back[2]), i]);
  dots.sort((a, b) => b[0] - a[0]); const top = dots.slice(0, Math.max(3, dots.length >> 5)), avg = j => top.reduce((t, [, i]) => t + d[i + j], 0) / top.length;
  return { ink: [avg(0), avg(1), avg(2)], back };
}
const apart = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

/** Pairs of the same word in both files, from the word changes. */
function pairs(A, B, changes) { const out = []; let a = 0, b = 0; for (const c of [...changes, { a0: A.length, a1: A.length, b0: B.length, b1: B.length }]) { while (a < c.a0 && b < c.b0) out.push([A[a++], B[b++]]); a = c.a1; b = c.b1; } return out; }

/** Returns [{page, kind, words, old: box, now: box}] with kind = 'color' | 'size' | 'style' | 'moved' | 'picture'. */
export async function lookChanges(old, now, A, B, changes) {
  const out = [], same = pairs(A, B, changes), total = Math.min(old.numPages, now.numPages);
  const touched = new Set(changes.flatMap(c => [...A.slice(c.a0, c.a1), ...B.slice(c.b0, c.b1)].map(w => w.page)));
  for (let n = 1; n <= total; n++) {
    busy(`Looking at page ${n} of ${total}…`);
    const a = await shot(old, n), b = await shot(now, n);
    try {
      let last = null; const mine = same.filter(([p, q]) => p.page === n && q.page === n);
      for (const [p, q] of mine) {
        const kinds = [], ia = inkOf(a, p), ib = inkOf(b, q), fa = a.font(p.font), fb = b.font(q.font), st = f => /bold|black|heavy|semibold/i.test(f) + '-' + /ital|obli/i.test(f);
        if (Math.abs(p.h - q.h) > Math.max(p.h, q.h) * .08) kinds.push('size'); if (fa && fb && st(fa) !== st(fb)) kinds.push('style');
        if (ia && ib && p.h > 6 && (apart(ia.ink, ib.ink) > 75 || apart(ia.back, ib.back) > 40)) kinds.push('color');
        if (!kinds.length && !touched.has(n) && Math.hypot(p.x - q.x, p.y - q.y) > 5) kinds.push('moved');
        const kind = kinds.join(' ');
        if (kind && last?.kind === kind) { last.words.push(q.t); last.old.push(p); last.now.push(q); } else last = kind ? { page: n, kind, words: [q.t], old: [p], now: [q] } : null;
        if (last && last.words.length === 1) out.push(last);
      }
      if (Math.abs(a.W - b.W) > 3 || Math.abs(a.H - b.H) > 3) { out.push({ page: n, kind: 'paper', words: [], old: [], now: [] }); continue; }
      // everything that is not a word: words are blanked out in both, then the pictures are compared in little squares
      const joined = list => { const out = []; for (const w of list) { const l = out.at(-1); if (l && Math.abs(l.y - w.y) < 2 && w.x > l.x && w.x - l.x - l.w < w.h * 1.5) l.w = w.x + w.w - l.x; else out.push({ x: w.x, y: w.y, w: w.w, h: w.h }); } return out; },   // word edges are a guess, line edges are exact
        cover = (s, list) => joined(list).map(w => [(w.x - 1.5) * SCALE, (w.y - 2) * SCALE, (w.w + 3) * SCALE, (w.h + 4) * SCALE]), rects = [...cover(a, A.filter(w => w.page === n)), ...cover(b, B.filter(w => w.page === n))];
      const W = Math.min(a.W, b.W), H = Math.min(a.H, b.H), cols = Math.ceil(W / CELL), rows = Math.ceil(H / CELL), hit = new Uint8Array(cols * rows), skip = new Uint8Array(W * H);
      for (const [x, y, w, h] of rects) for (let j = Math.max(0, y | 0); j < Math.min(H, y + h); j++) skip.fill(1, j * W + Math.max(0, x | 0), j * W + Math.min(W, Math.ceil(x + w)));
      const da = a.g.getImageData(0, 0, W, H).data, db = b.g.getImageData(0, 0, W, H).data, sum = new Float32Array(cols * rows), cnt = new Uint16Array(cols * rows);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (skip[i]) continue; const k = ((y / CELL) | 0) * cols + ((x / CELL) | 0), d = Math.max(Math.abs(da[i * 4] - db[i * 4]), Math.abs(da[i * 4 + 1] - db[i * 4 + 1]), Math.abs(da[i * 4 + 2] - db[i * 4 + 2])); cnt[k]++; if (d > 24) sum[k] += d; }
      for (let k = 0; k < hit.length; k++) if (cnt[k] > 6 && sum[k] / cnt[k] > 12) hit[k] = 1;
      const seen = new Uint8Array(hit.length);
      for (let k = 0; k < hit.length; k++) {
        if (!hit[k] || seen[k]) continue; const todo = [k]; seen[k] = 1; let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, size = 0;
        while (todo.length) { const q = todo.pop(), x = q % cols, y = (q / cols) | 0; size++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) { const u = x + i, v = y + j, r = v * cols + u; if (u >= 0 && v >= 0 && u < cols && v < rows && hit[r] && !seen[r]) { seen[r] = 1; todo.push(r); } } }
        if (size < 3) continue; const box = { page: n, x: x0 * CELL / SCALE, y: y0 * CELL / SCALE, w: (x1 - x0 + 1) * CELL / SCALE, h: (y1 - y0 + 1) * CELL / SCALE };
        out.push({ page: n, kind: 'picture', words: [], old: [box], now: [box] });
      }
    } finally { a.c.width = b.c.width = 0; }
  }
  return out.sort((x, y) => x.page - y.page);
}
export const lookWords = l => ({ picture: 'A picture, line or color block is different', paper: 'The page is a different size', moved: 'Words moved' }[l.kind] || l.kind.split(' ').map(k => ({ color: 'color', size: 'letter size', style: 'bold or slanted' }[k])).join(' and ').replace(/^./, c => c.toUpperCase()) + ' changed');
