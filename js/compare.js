// Compare two PDFs: finds words that were added or removed, lists them, and makes a side-by-side report.
import { S, pdfjsLib } from './app.js';
import { $, openSheet, closeSheet, toast, busy, esc, deliver } from './ui.js';
import { buildPdf, safeText } from './export.js';
import { pageImage } from './convert.js';
import { readScan } from './ocr.js';
import { placeOf } from './redact.js';
import { lookChanges, lookWords } from './looks.js';

/** Every word in a PDF with its page and place. Scanned pages are read with OCR. */
export async function wordsOf(pdf, label = '') {
  const out = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    busy(`Reading ${label} page ${n} of ${pdf.numPages}…`);
    const page = await pdf.getPage(n), vp = page.getViewport({ scale: 1 }), items = (await page.getTextContent()).items;
    if (!items.some(i => i.str?.trim())) {
      const r = await readScan(page, pct => busy(`Reading ${label} page ${n} of ${pdf.numPages} (scan)… ${pct}%`)).catch(() => null);
      for (const w of r?.words || []) out.push({ t: w.text, page: n, x: w.x, y: w.y, w: w.w, h: w.h });
      continue;
    }
    let cur = null, end = null;
    const flush = () => { if (cur) out.push(cur); cur = null; };
    for (const it of items) {
      if (!('str' in it)) continue;
      const at = placeOf(vp, it), flat = Math.abs(at.angle) < 0.1, each = at.w / Math.max(1, it.str.length);
      if (end && (Math.abs(at.by - end.by) > at.size * 0.4 || at.x - end.x > at.size * 0.18)) flush();
      for (const m of it.str.matchAll(/\s+|\S+/g)) {
        if (!m[0].trim()) { flush(); continue; }
        const box = flat ? { x: at.x + m.index * each, y: at.y, w: m[0].length * each, h: at.h } : at;
        if (cur) { cur.t += m[0]; const r = Math.max(cur.x + cur.w, box.x + box.w); cur.x = Math.min(cur.x, box.x); cur.w = r - cur.x; }
        else cur = { t: m[0], font: it.fontName, page: n, x: box.x, y: box.y, w: box.w, h: box.h };
      }
      end = { x: at.x + at.w, by: at.by }; if (it.hasEOL) { flush(); end = null; }
    }
    flush();
  }
  return out;
}

/** Finds what changed between two word lists. Returns [{a0, a1, b0, b1}] — a0..a1 was replaced by b0..b1. */
export function diffWords(A, B) {
  const same = [], stack = [[0, A.length, 0, B.length]];
  while (stack.length) {
    let [a0, a1, b0, b1] = stack.pop();
    while (a0 < a1 && b0 < b1 && A[a0] === B[b0]) same.push([a0++, b0++]);
    while (a0 < a1 && b0 < b1 && A[a1 - 1] === B[b1 - 1]) same.push([--a1, --b1]);
    if (a0 === a1 || b0 === b1) continue;
    const n = a1 - a0, m = b1 - b0;
    if (n * m <= 1.5e6) {                                  // small enough to solve exactly
      const T = new Uint16Array((n + 1) * (m + 1)), w = m + 1;
      for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i * w + j] = A[a0 + i] === B[b0 + j] ? T[(i + 1) * w + j + 1] + 1 : Math.max(T[(i + 1) * w + j], T[i * w + j + 1]);
      for (let i = 0, j = 0; i < n && j < m;) { if (A[a0 + i] === B[b0 + j]) same.push([a0 + i++, b0 + j++]); else if (T[(i + 1) * w + j] >= T[i * w + j + 1]) i++; else j++; }
      continue;
    }
    const seen = new Map();                                // long texts: line up words that appear only once in each
    for (let i = a0; i < a1; i++) { const s = seen.get(A[i]) || { a: 0, b: 0 }; s.a++; s.i = i; seen.set(A[i], s); }
    for (let j = b0; j < b1; j++) { const s = seen.get(B[j]); if (s) { s.b++; s.j = j; } }
    const marks = [...seen.values()].filter(s => s.a === 1 && s.b === 1).sort((p, q) => p.i - q.i), tails = [], prev = new Map();
    for (const s of marks) { let lo = 0, hi = tails.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (tails[mid].j < s.j) lo = mid + 1; else hi = mid; } prev.set(s, tails[lo - 1]); tails[lo] = s; }
    let s = tails[tails.length - 1]; if (!s) continue;     // nothing in common to line up on
    let a = a1, b = b1;
    for (; s; s = prev.get(s)) { same.push([s.i, s.j]); stack.push([s.i + 1, a, s.j + 1, b]); a = s.i; b = s.j; }
    stack.push([a0, a, b0, b]);
  }
  same.sort((p, q) => p[0] - q[0]); same.push([A.length, B.length]);
  const out = []; let i = 0, j = 0;
  for (const [x, y] of same) { if (x > i || y > j) out.push({ a0: i, a1: x, b0: j, b1: y }); i = x + 1; j = y + 1; }
  return out;
}

export function openCompare() {
  const body = openSheet(`<h2>Compare two PDFs</h2><p>The PDF open now counts as the <b>new</b> one. Pick the <b>older</b> copy, and you'll see every word that was added or taken out, and changes in pictures, colors and layout.</p>
    <div class="actions"><button class="btn" id="x">Cancel</button><button class="btn primary" id="go">Pick the older PDF</button></div>
    <input type="file" id="cmpFile" accept="application/pdf,.pdf" hidden>`);
  $('#x', body).onclick = closeSheet;
  $('#go', body).onclick = () => $('#cmpFile', body).click();
  $('#cmpFile', body).onchange = async e => {
    const f = e.target.files[0]; if (!f) return; closeSheet();
    let old, now;
    try {
      busy('Opening…');
      old = await pdfjsLib.getDocument({ data: new Uint8Array(await f.arrayBuffer()) }).promise;
      now = await pdfjsLib.getDocument({ data: await buildPdf(S) }).promise;
      const A = await wordsOf(old, 'older'), B = await wordsOf(now, 'newer');
      busy('Comparing…'); const changes = diffWords(A.map(w => w.t), B.map(w => w.t));
      showResult(old, now, f.name, A, B, changes, await lookChanges(old, now, A, B, changes));
    } catch (err) {
      console.error(err); old?.destroy(); now?.destroy();
      toast(err?.name === 'PasswordException' ? 'That PDF has a password. Open it and save an unlocked copy first.' : 'Could not compare: ' + (err.message || err), 5000);
    } finally { busy(false); }
  };
}

function showResult(old, now, oldName, A, B, changes, looks = []) {
  const say = (L, i, j) => { const t = L.slice(i, j).map(w => w.t); return esc(t.length > 24 ? t.slice(0, 12).join(' ') + ' … ' + t.slice(-8).join(' ') : t.join(' ')); };
  const gone = changes.reduce((n, c) => n + c.a1 - c.a0, 0), added = changes.reduce((n, c) => n + c.b1 - c.b0, 0);
  const pg = c => (B[c.b0] || B[c.b0 - 1])?.page || 1;
  const body = openSheet(`<h2>${changes.length ? `${changes.length} ${looks.length ? 'word ' : ''}${changes.length === 1 ? 'change' : 'changes'}` : 'No word changes'}</h2>
    <p>${changes.length ? `<b>${added}</b> words added, <b>${gone}</b> taken out.` : 'Every word is the same.'} ${looks.length ? `<b>${looks.length}</b> ${looks.length === 1 ? 'thing looks' : 'things look'} different.` : 'Pictures, colors and layout look the same.'}</p>
    <div id="cmpList">${changes.slice(0, 200).map(c => `<button class="btn row" data-p="${pg(c)}">Page ${pg(c)}
      ${c.a1 > c.a0 ? `<small class="cmp-out">Taken out: <s>${say(A, c.a0, c.a1)}</s></small>` : ''}${c.b1 > c.b0 ? `<small class="cmp-in">Added: ${say(B, c.b0, c.b1)}</small>` : ''}</button>`).join('')}${looks.slice(0, 200).map(l => `<button class="btn row" data-p="${l.page}">Page ${l.page} <small class="cmp-look">${lookWords(l)}${l.words.length ? ': ' + esc(l.words.slice(0, 14).join(' ')) + (l.words.length > 14 ? ' …' : '') : ''}</small></button>`).join('')}</div>
    ${changes.length > 200 ? `<p>Showing the first 200. The report marks all of them.</p>` : ''}
    <div class="actions"><button class="btn" id="x">Close</button>${changes.length || looks.length ? '<button class="btn primary" id="rep">Make a side-by-side PDF</button>' : ''}</div>`, () => { if (!keep) { old.destroy(); now.destroy(); } });
  let keep = false;
  body.classList.add('tall');
  $('#x', body).onclick = closeSheet;
  $('#cmpList', body).onclick = e => { const b = e.target.closest('[data-p]'); if (b) { closeSheet(); S.pages[+b.dataset.p - 1]?.el.scrollIntoView(); } };
  if ($('#rep', body)) $('#rep', body).onclick = async () => {
    keep = true; closeSheet();
    try { deliver(await report(old, now, oldName, A, B, changes, looks), S.name.replace(/\.pdf$/i, '') + '-changes.pdf', 'application/pdf', 'Older on the left, newer on the right. Orange = taken out, blue = added, green box = looks different.'); }
    catch (e) { console.error(e); toast('Could not make the report: ' + (e.message || e), 5000); }
    finally { busy(false); old.destroy(); now.destroy(); }
  };
}

export async function report(old, now, oldName, A, B, changes, looks = []) {
  const { PDFDocument, StandardFonts, rgb, BlendMode } = PDFLib;
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.HelveticaBold), W = 1008, H = 700, half = W / 2 - 24;
  const mark = [new Set(), new Set()]; for (const c of changes) { for (let i = c.a0; i < c.a1; i++) mark[0].add(A[i]); for (let i = c.b0; i < c.b1; i++) mark[1].add(B[i]); }
  const color = [rgb(1, 0.6, 0.1), rgb(0.3, 0.65, 1)], names = ['Older: ' + oldName, 'Newer: ' + S.name], total = Math.max(old.numPages, now.numPages);
  for (let n = 1; n <= total; n++) {
    busy(`Making report page ${n} of ${total}…`);
    const pg = doc.addPage([W, H]);
    for (const [k, src] of [old, now].entries()) {
      const x0 = 16 + k * (W / 2);
      pg.drawText(safeText(font, `${names[k]}`).slice(0, 60) + `   page ${n}`, { x: x0, y: H - 20, size: 11, font });
      if (n > src.numPages) { pg.drawText('(no such page)', { x: x0, y: H - 60, size: 12, font }); continue; }
      const im = await pageImage(src, n, 120, 'image/jpeg', 0.75), s = Math.min(half / im.ptW, (H - 44) / im.ptH), top = H - 30;
      pg.drawImage(await doc.embedJpg(new Uint8Array(await im.blob.arrayBuffer())), { x: x0, y: top - im.ptH * s, width: im.ptW * s, height: im.ptH * s });
      pg.drawRectangle({ x: x0, y: top - im.ptH * s, width: im.ptW * s, height: im.ptH * s, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.7 });
      for (const w of mark[k]) if (w.page === n) pg.drawRectangle({ x: x0 + w.x * s - 0.5, y: top - (w.y + w.h) * s, width: w.w * s + 1, height: w.h * s, color: color[k], opacity: 0.45, blendMode: BlendMode.Multiply });
      for (const l of looks) for (const w of l[k ? 'now' : 'old']) if (w.page === n) pg.drawRectangle({ x: x0 + w.x * s - 1, y: top - (w.y + w.h) * s - 1, width: w.w * s + 2, height: w.h * s + 2, borderColor: rgb(0.05, 0.6, 0.3), borderWidth: 1.2 });
    }
  }
  return doc.save();
}
