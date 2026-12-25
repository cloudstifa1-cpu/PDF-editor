// Finds the blanks on a plain or scanned form by looking at the page's picture: lines to write on, empty boxes, table cells and tick squares.
import { S } from './app.js';
import { placeOf } from './redact.js';
import { readScan } from './ocr.js';

/** Dark and light spots of a page, S.k picture dots per point. */
async function look(p) {
  const k = Math.min(2, 2400 / Math.max(p.w, p.h)), vp = p.page.getViewport({ scale: k }), c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  await p.page.render({ canvasContext: g, viewport: vp }).promise;
  const W = c.width, H = c.height, d = g.getImageData(0, 0, W, H).data, lum = new Uint8Array(W * H), count = new Uint32Array(256); c.width = 0;
  for (let i = 0; i < lum.length; i++) count[lum[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8]++;
  let paper = 255; for (let v = 0; v < 256; v++) if (count[v] > count[paper]) paper = v;
  const dark = new Uint8Array(W * H), cut = paper * .8; for (let i = 0; i < lum.length; i++) dark[i] = lum[i] < cut ? 1 : 0;
  return { k, W, H, dark };
}

/** Joined-up areas. want = 0 for paper, 1 for ink; least = shortest stretch that counts. Gives {id (per dot), areas}. */
function areas({ W, H, dark }, want, least = 1, keepIds = false) {
  const runs = [], up = [], first = new Int32Array(H + 1), top = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  for (let y = 0; y < H; y++) {
    first[y] = runs.length / 2;
    for (let x = 0; x < W;) { if (dark[y * W + x] !== want) { x++; continue; } const a = x; while (x < W && dark[y * W + x] === want) x++; if (x - a >= least) { up.push(runs.length / 2); runs.push(a, x); } }
    if (y) for (let i = first[y - 1], j = first[y], m = runs.length / 2; i < first[y] && j < m;) {
      if (runs[2 * i] < runs[2 * j + 1] && runs[2 * j] < runs[2 * i + 1]) { const a = top(i), b = top(j); if (a !== b) up[b] = a; }
      else if (want && (runs[2 * i] === runs[2 * j + 1] || runs[2 * j] === runs[2 * i + 1])) { const a = top(i), b = top(j); if (a !== b) up[b] = a; }   // a slightly tilted line steps down a row
      runs[2 * i + 1] < runs[2 * j + 1] ? i++ : j++;
    }
  }
  first[H] = runs.length / 2; const by = new Map(), id = keepIds ? new Int32Array(W * H) : null;
  for (let y = 0; y < H; y++) for (let i = first[y]; i < first[y + 1]; i++) {
    const r = top(i), x0 = runs[2 * i], x1 = runs[2 * i + 1]; let a = by.get(r); if (!a) by.set(r, a = { n: r + 1, x0, x1, y0: y, y1: y + 1, dots: 0 });
    a.x0 = Math.min(a.x0, x0); a.x1 = Math.max(a.x1, x1); a.y1 = y + 1; a.dots += x1 - x0; if (id) id.fill(r + 1, y * W + x0, y * W + x1);
  }
  return { id, areas: [...by.values()] };
}

/** Printed words as short phrases with their place. Scans are read first. */
async function phrases(p, squares) {
  const items = (p.text ||= await p.page.getTextContent()).items.filter(i => i.str?.trim()), pen = document.createElement('canvas').getContext('2d'); pen.font = '100px Helvetica,Arial,sans-serif';
  if (items.length) return items.flatMap(i => {
    const at = placeOf(p.vp, i), all = pen.measureText(i.str).width || 1, out = []; let m; const re = /(?:(?!_{2,}|(?:[.…·] ?){6,}|\s{3,}).)+/gs;
    while ((m = re.exec(i.str))) if (m[0].trim()) out.push({ real: true, str: m[0].trim(), x: at.x + at.w * pen.measureText(i.str.slice(0, m.index)).width / all, y: at.y, w: at.w * pen.measureText(m[0].trimEnd()).width / all, h: at.h });
    const dots = /(?:[.…·] ?){8,}/.exec(i.str); if (dots && !/^\s*\d/.test(i.str.slice(dots.index + dots[0].length))) out.push({ dots: true, str: '', x: at.x + at.w * pen.measureText(i.str.slice(0, dots.index)).width / all, y: at.y, w: at.w * pen.measureText(dots[0]).width / all, h: at.h });
    return out;
  });
  const words = (S.ocr[p.num] || (await readScan(p.page)).words).filter(w => /[\p{L}\p{N}]/u.test(w.text) && !(w.w < 18 && squares.some(q => meet(w, q)))).sort((a, b) => a.x - b.x), out = [];
  for (const w of words) {
    const before = out.find(o => Math.abs(o.y + o.h / 2 - w.y - w.h / 2) < Math.max(o.h, w.h) * .6 && w.x - o.x - o.w < Math.max(o.h, w.h) * .9 && w.x - o.x - o.w > -3);
    if (before) { before.str += ' ' + w.text; before.w = w.x + w.w - before.x; const y = Math.min(before.y, w.y); before.h = Math.max(before.y + before.h, w.y + w.h) - y; before.y = y; } else out.push({ str: w.text, x: w.x, y: w.y, w: w.w, h: w.h });
  }
  return out;
}

const clean = t => (t || '').replace(/^[^\p{L}\p{N}#$%]+/u, '').replace(/[\s:_.*-]+$/, '').trim();
const meet = (a, b, by = 0) => a.x < b.x + b.w - by && a.x + a.w > b.x + by && a.y < b.y + b.h - by && a.y + a.h > b.y + by;

/** The blanks on one page: [{kind: 'text' | 'check' | 'sign', x, y, w, h, multi, label}], in reading order. */
export async function findBlanks(p) {
  const pic = await look(p), { k, W, H, dark } = pic, out = [];
  const ink = (x0, y0, x1, y1) => { let n = 0; x0 = Math.max(0, x0 | 0); y0 = Math.max(0, y0 | 0); x1 = Math.min(W, x1 | 0); y1 = Math.min(H, y1 | 0); for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) n += dark[y * W + x]; return n / Math.max(1, (x1 - x0) * (y1 - y0)); };
  const pt = a => ({ x: a.x0 / k, y: a.y0 / k, w: (a.x1 - a.x0) / k, h: (a.y1 - a.y0) / k });

  // 1. empty areas with a line all around: tick squares and cells
  const { id, areas: light } = areas(pic, 0, 1, true), cells = new Map(), small = [], full = [], rounds = [];
  const round = a => { const cx = (a.x0 + a.x1) / 2, cy = (a.y0 + a.y1) / 2, r = (a.x1 - a.x0) / 2; let ok = 0; for (let i = 0; i < 24; i++) { const t = i * Math.PI / 12, spot = f => id[Math.round(cy + Math.sin(t) * r * f - .5) * W + Math.round(cx + Math.cos(t) * r * f - .5)] === a.n; if (spot(.82) && !spot(1.18)) ok++; } return ok >= 22 && ink(a.x0 - 3 * k, a.y0 - 3 * k, a.x1 + 3 * k, a.y0 - 2 * k) < .2; };   // a real circle, not a letter
  for (const a of light) {
    if (!a.x0 || !a.y0 || a.x1 === W || a.y1 === H) continue; const r = pt(a), solid = a.dots / ((a.x1 - a.x0) * (a.y1 - a.y0));
    if (r.w >= 5.5 && r.w <= 22 && r.h >= 5.5 && r.h <= 22 && solid > .9) {
      if (Math.max(r.w / r.h, r.h / r.w) > 1.5) { if (r.h > 9) small.push({ ...r, n: a.n, thin: true }); continue; }
      const o = 4 * k, ring = [ink(a.x0, a.y0 - o - 1, a.x1, a.y0 - o + 1), ink(a.x0, a.y1 + o - 1, a.x1, a.y1 + o + 1), ink(a.x0 - o - 1, a.y0, a.x0 - o + 1, a.y1)];
      if (ring.filter(v => v > .45).length < 2) small.push({ ...r, n: a.n }); cells.set(a.n, a); continue;
    }
    if (r.w >= 6 && r.w <= 20 && Math.abs(r.w - r.h) < 1.3 && solid > .7 && solid < .87 && round(a)) { rounds.push({ kind: 'round', x: r.x - .5, y: r.y - .5, w: r.w + 1, h: r.h + 1 }); continue; }
    if (r.w < 20 || r.h < 9) continue; cells.set(a.n, a); if (r.h > p.h * .7) continue;
    const i = 2 * k + (a.x1 - a.x0) * .004, spots = ink(a.x0 + i, a.y0 + i, a.x1 - i, a.y1 - i);
    if (solid > .9 && spots < .003) out.push({ kind: 'text', cell: true, ...r, x: r.x + 1, y: r.y + 1, w: r.w - 2, h: r.h - 2, multi: r.h > 34 });
    else if (r.h < 90 && solid > .4) full.push(r);
  }
  // a row of touching little squares (one per letter) is one answer
  small.sort((a, b) => a.y - b.y || a.x - b.x); const used = new Set();
  for (const s of small) {
    if (used.has(s)) continue; const row = [s]; for (let more; (more = small.find(t => !used.has(t) && !row.includes(t) && Math.abs(t.y - s.y) < 3 && Math.abs(t.x - row.at(-1).x - row.at(-1).w) < 3));) row.push(more);
    row.forEach(t => used.add(t)); const end = row.at(-1);
    if (row.length > 2) out.push({ kind: 'text', x: s.x, y: s.y, w: end.x + end.w - s.x, h: s.h }); else row.filter(t => !t.thin).forEach(t => out.push({ kind: 'check', x: t.x - .5, y: t.y - .5, w: t.w + 1, h: t.h + 1 }));
  }
  const words = await phrases(p, [...out.filter(o => o.kind === 'check'), ...rounds]);
  for (const o of rounds) if (!words.some(w => w.real && meet(w, o, 2))) out.push(o);
  // 2. cells with their question printed inside, and room left for the answer
  for (const r of full) {
    const next = out.some(o => o.cell && ((Math.abs(o.x - 1 - r.x) < 4 && Math.abs(o.y - r.y - r.h) < 5) || (Math.abs(o.x - r.x - r.w) < 5 && Math.abs(o.y - 1 - r.y) < 4))); if (next) continue;   // it's a heading: the blank is beside or under it
    const own = words.filter(w => meet(w, r, 1)); if (!own.length) continue;
    const right = Math.max(...own.map(w => w.x + w.w)), low = Math.max(...own.map(w => w.y + w.h)), t = own.map(w => w.str).join(' ').trim(), label = clean(t);
    if (r.y + r.h - low >= 11 && own[0].y - r.y < 6 && t.length < 90) out.push({ kind: 'text', label, x: r.x + 2, y: low + 1, w: r.w - 4, h: r.y + r.h - low - 2, multi: r.y + r.h - low > 34 });
    else if (/[:?]$/.test(t) && r.x + r.w - right >= 40) out.push({ kind: 'text', label, x: right + 3, y: r.y + 1, w: r.x + r.w - right - 4, h: r.h - 2 });
  }
  // 3. lines to write on
  const lines = [];
  for (const a of areas(pic, 1, Math.round(4 * k)).areas) {
    const w = a.x1 - a.x0; if (w < 26 * k || a.dots / w > 3 * k || a.y1 - a.y0 > a.dots / w + w * .025 + 2) continue;
    const edge = (y, side) => [.2, .4, .6, .8].filter(f => { const c = cells.get(id[Math.round(y) * W + Math.round(a.x0 + w * f)]); return c && Math.abs(c[side] - y) < 5 * k + w * .01; }).length > 1; if (edge(a.y0 - 3, 'y1') || edge(a.y1 + 3, 'y0')) continue;   // the edge of a cell
    const top = a.y0 - Math.round(k), from = Math.max(0, top - Math.round(9 * k)); let best = [0, 0], start = a.x0; const free = x => { for (let y = from; y < top; y++) if (dark[y * W + x]) return false; return true; };
    for (let x = a.x0; x <= a.x1; x++) if (x === a.x1 || !free(x)) { if (x - start > best[1] - best[0]) best = [start, x]; start = x + 1; }
    const long = best[1] - best[0]; if (long < 26 * k || (long < w * .4 && long < 100 * k)) continue;
    let up = from; while (up > 0 && top - up < 18 * k && !ink(best[0] + 2, up - 1, best[1] - 2, up)) up--;
    lines.push({ x: best[0] / k, w: long / k, y: up / k, h: (top - up) / k, base: a.y0 / k, x0: a.x0 / k, whole: w / k });
  }
  for (const w of words) if (w.dots) lines.push({ x: w.x, w: w.w, y: w.y + w.h - 15, h: 15, base: w.y + w.h, x0: w.x, whole: w.w });
  for (const l of lines) {
    if (l.whole > p.w * .6) {   // most of the page: a divider, unless there are words in front or more lines like it
      const near = words.some(w => w.str && w.y < l.base && w.y + w.h > l.base - 7 && w.x + w.w < l.x + 4 && l.x - w.x - w.w < 60), more = lines.some(o => o !== l && Math.abs(o.x0 - l.x0) < 4 && Math.abs(o.whole - l.whole) < 8 && Math.abs(o.base - l.base) > 13 && Math.abs(o.base - l.base) < 42);
      if (!near && !more) continue;
    }
    const r = { kind: 'text', line: true, x: l.x, y: l.y, w: l.w, h: l.h }; if (!out.some(o => meet(o, r, 1))) out.push(r);
  }

  // names: the words in front, above, or (for tick squares) behind
  const taken = [...(p.fields || []), ...(p.locked || []), ...S.annots.filter(a => a.page === p.num && a.w && ['whiteout', 'redact', 'image'].includes(a.type))];
  const list = out.filter(o => !taken.some(t => meet(o, t, 1))).sort((a, b) => Math.abs(a.y + a.h - b.y - b.h) < 6 ? a.x - b.x : a.y + a.h - b.y - b.h), said = words.filter(w => clean(w.str));
  const above = o => { const up = r => Math.abs(r.x - o.x) < 5 && Math.abs(r.y + r.h - o.y) < 6, c = out.find(r => r.cell && r !== o && up(r)), f = full.find(up); return c ? above(c) : f && { str: words.filter(w => meet(w, f, 1)).map(w => w.str).join(' ') }; };   // the heading of a table column
  for (const o of list) {
    if (o.label) continue; const mid = o.y + o.h / 2, level = said.filter(w => w.y - 2 < o.y + o.h && w.y + w.h + 2 > mid && !meet(w, o, 2));
    const near = (ws, gap, most) => ws.map(w => [gap(w), w]).filter(([d]) => d > -5 && d < most).sort((a, b) => a[0] - b[0])[0]?.[1];
    const left = near(level.filter(w => !list.some(q => q !== o && !/check|round/.test(q.kind) && Math.abs(q.y - o.y) < 8 && q.x > w.x && q.x < o.x)), w => o.x - w.x - w.w, 200), right = near(level, w => w.x - o.x - o.w, 40);
    const over = most => near(said.filter(w => w.x < o.x + Math.min(o.w, 150) && w.x + w.w > o.x), w => o.y - w.y - w.h, most), under = o.line && near(said.filter(w => w.x < o.x + o.w && w.x + w.w > o.x), w => w.y - o.y - o.h, 14);
    o.label = clean((o.kind === 'check' || o.kind === 'round' ? right || left : o.cell ? left || above(o) || over(22) : left || under || over(22))?.str).slice(0, 80).replace(/^\p{Ll}/u, c => c.toUpperCase());
  }
  for (const o of list) if (o.kind === 'text' && !o.cell && /\bsignature\b|\bsign(ed)?( here| by)?$/i.test(o.label)) o.kind = 'sign';
  // round marks side by side, or under each other, are choices of one question
  const loose = new Set(list.filter(o => o.kind === 'round'));
  for (const o of [...loose]) {
    if (!loose.has(o)) continue; const row = [...loose].filter(q => Math.abs(q.y - o.y) < 4); let set = row.length > 1 ? row : [o];
    if (set.length === 1) for (let last = o, q; (q = [...loose].find(q => q !== last && !set.includes(q) && Math.abs(q.x - o.x) < 3 && q.y > last.y && q.y - last.y < 34));) set.push(last = q);
    set.forEach(q => loose.delete(q)); if (set.length < 2) { o.kind = 'check'; continue; }
    const f = set[0], title = said.filter(w => !set.some(q => clean(w.str).startsWith(q.label)) && w.x + w.w < f.x + 4 && w.y - 2 < f.y + f.h && w.y + w.h + 2 > f.y).sort((a, b) => b.x - a.x)[0]; list.splice(list.indexOf(f), 1, { ...f, kind: 'pick', label: clean(title?.str), spots: set.map(({ x, y, w, h, label }) => ({ x, y, w, h, label })) }); set.slice(1).forEach(q => list.splice(list.indexOf(q), 1));
  }
  return list;
}
