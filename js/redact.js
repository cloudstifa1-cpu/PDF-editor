// Black out: words under a black box are really removed from the saved file, not just covered.
import { S, pdfjsLib, addAnnots } from './app.js';
import { $, openSheet, closeSheet, toast, busy } from './ui.js';
import { hiddenText } from './ghost.js';

export const boxesOn = n => S.annots.filter(a => a.type === 'redact' && a.page === n);
export const touch = (r, b) => r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y;

/** Where a piece of text sits on the shown page: {x, y, w, h} plus its baseline and angle. */
export function placeOf(vp, it) {
  const m = pdfjsLib.Util.transform(vp.transform, it.transform), len = Math.hypot(m[0], m[1]) || 1, high = Math.hypot(m[2], m[3]) || len;
  const ux = m[0] / len, uy = m[1] / len, vx = m[2] / high, vy = m[3] / high, w = it.width || 0;
  const xs = [], ys = [];
  for (const [a, b] of [[0, -0.25], [w, -0.25], [0, 1], [w, 1]]) { xs.push(m[4] + ux * a + vx * b * high); ys.push(m[5] + uy * a + vy * b * high); }
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y, bx: m[4], by: m[5], size: high, angle: Math.atan2(-uy, ux) };
}

/** A page's text without anything that touches a black box. The whole piece goes, so nothing can slip through. */
export function openItems(P, items) {
  const boxes = boxesOn(P.num); if (!boxes.length) return items;
  return items.map(it => 'str' in it && it.str.trim() && boxes.some(b => touch(placeOf(P.vp, it), b)) ? { ...it, str: '[blacked out]' } : it);
}
export const openWords = (n, words) => { const boxes = boxesOn(n); return boxes.length ? (words || []).filter(w => !boxes.some(b => touch(w, b))) : words; };

/** Drops everything nothing points to any more (old page text and pictures would still be inside the file). */
export function dropUnused(doc) {
  const { PDFArray, PDFDict, PDFRef } = PDFLib, ctx = doc.context;
  const seen = new Set(), todo = Object.values(ctx.trailerInfo).filter(Boolean);
  while (todo.length) {
    const o = todo.pop();
    if (o instanceof PDFRef) { const id = o.toString(); if (!seen.has(id)) { seen.add(id); const v = ctx.lookup(o); if (v) todo.push(v); } }
    else if (o instanceof PDFArray) todo.push(...o.asArray());
    else if (o instanceof PDFDict) todo.push(...o.values());
    else if (o?.dict instanceof PDFDict) todo.push(...o.dict.values());
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) ctx.delete(ref);
}

/** Takes the finished PDF and rebuilds every page that has black boxes, then throws away all the old data. */
export async function removeHidden(bytes) {
  S.scrub = null;
  const { PDFDocument, PDFName, PDFArray, PDFDict, PDFRef, PDFPage, StandardFonts, degrees } = PDFLib, N = s => PDFName.of(s);
  const nums = [...new Set(S.annots.filter(a => a.type === 'redact').map(a => a.page))];
  if (!nums.length) return bytes;
  const shown = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  const doc = await PDFDocument.load(bytes), ctx = doc.context, font = await doc.embedFont(StandardFonts.Helvetica), gone = new Set();
  try {
    for (const n of nums) {
      const page = await shown.getPage(n), v1 = page.getViewport({ scale: 1 }), boxes = boxesOn(n);
      const vp = page.getViewport({ scale: Math.min(200 / 72, Math.sqrt(8e6 / (v1.width * v1.height))) });
      const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.fillStyle = '#000';
      for (const b of boxes) g.fillRect(Math.floor(b.x * vp.scale) - 1, Math.floor(b.y * vp.scale) - 1, Math.ceil(b.w * vp.scale) + 2, Math.ceil(b.h * vp.scale) + 2);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88)); c.width = 0;
      const img = await doc.embedJpg(new Uint8Array(await blob.arrayBuffer()));
      const items = (await page.getTextContent()).items.filter(it => 'str' in it && it.str.trim());

      const old = doc.getPages()[n - 1], node = old.node, an = node.lookup(N('Annots'));
      if (an instanceof PDFArray) for (const r of an.asArray()) if (r instanceof PDFRef) gone.add(r.toString());
      for (const k of [...node.keys()]) if (![N('Type'), N('Parent')].includes(k)) node.delete(k);
      node.set(N('MediaBox'), ctx.obj([0, 0, v1.width, v1.height])); node.set(N('Resources'), ctx.obj({})); node.set(N('Rotate'), ctx.obj(0));
      const pg = PDFPage.of(node, old.ref, doc);
      for (const it of items) {                            // the words that may stay, invisible, so search still works
        const at = placeOf(v1, it); if (boxes.some(b => touch(at, b))) continue;
        hiddenText(doc, pg, it.str, { x: at.bx, y: v1.height - at.by, size: at.size, w: it.width, font, angle: at.angle });
      }
      pg.drawImage(img, { x: 0, y: 0, width: v1.width, height: v1.height });
    }
  } finally { shown.destroy(); }
  // form answers that lived on those pages
  const root = doc.catalog, form = root.lookup(N('AcroForm'));
  const prune = arr => {
    for (let i = arr.size() - 1; i >= 0; i--) {
      const ref = arr.get(i), f = arr.lookup(i), sub = f instanceof PDFDict ? f.lookup(N('Kids')) : null;
      if (sub instanceof PDFArray && sub.size()) { prune(sub); if (!sub.size()) arr.remove(i); }
      else if (gone.has(ref.toString())) arr.remove(i);
    }
  };
  if (form instanceof PDFDict) { const f = form.lookup(N('Fields')); if (f instanceof PDFArray) prune(f); form.delete(N('XFA')); form.delete(N('CO')); }
  // hidden copies of the text: reading order tags, file details, page thumbnails
  for (const k of ['StructTreeRoot', 'MarkInfo', 'Metadata', 'PieceInfo', 'Threads', 'SpiderInfo']) root.delete(N(k));
  for (const pg of doc.getPages()) for (const k of ['StructParents', 'PieceInfo', 'Metadata', 'Thumb']) pg.node.delete(N(k));
  const info = ctx.trailerInfo.Info && ctx.lookup(ctx.trailerInfo.Info); if (info instanceof PDFDict) for (const k of ['Title', 'Subject', 'Keywords', 'Author']) info.delete(N(k));
  await doc.flush();
  dropUnused(doc);
  const { blackedWords, scrubDoc, stillShown, filesWorthKeeping, putBack } = await import('./scrub.js'), secrets = await blackedWords(), open = b => pdfjsLib.getDocument({ data: b.slice(0) }).promise, good = await filesWorthKeeping(doc, secrets, open), report = scrubDoc(doc, secrets); putBack(doc, good, report);
  dropUnused(doc);
  const out = await doc.save({ updateFieldAppearances: false });
  S.scrub = { ...report, still: await stillShown(out, secrets, b => pdfjsLib.getDocument({ data: b.slice(0) }).promise) };
  return out;
}

/* ---------------- Black out a word everywhere ---------------- */

/** Finds a word or phrase on every page. Returns boxes to black out and the pages that have no text to search. */
export async function findWord(phrase, inside = false, { quick = false, stop, note } = {}) {   // quick = for searching: no exact letter widths, can be stopped
  const want = phrase.trim().split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), boxes = [], blank = [];
  if (!want) return { boxes, blank, count: 0 };
  const letter = c => /[\p{L}\p{N}]/u.test(c || '');
  const hits = t => [...t.matchAll(new RegExp(want, 'gi'))].filter(m => inside || !((letter(m[0][0]) && letter(t[m.index - 1])) || (letter(m[0].slice(-1)) && letter(t[m.index + m[0].length]))));
  let count = 0; const pen = document.createElement('canvas').getContext('2d');
  for (const P of S.pages) {
    if (quick) { if (stop?.()) return { boxes, blank, count }; if (P.num % 25 === 0) { note?.(P.num); await new Promise(r => setTimeout(r)); } }
    const tc = P.text ||= await P.page.getTextContent(), items = (quick ? openItems(P, tc.items) : tc.items).filter(i => 'str' in i);
    if (!items.some(i => i.str.trim())) {
      const words = quick ? openWords(P.num, S.ocr[P.num]) : S.ocr[P.num]; if (!words) { blank.push(P.num); continue; }
      let t = ''; const at = words.map(w => { const a = t.length; t += w.text + ' '; return [a, t.length - 1, w]; });
      for (const m of hits(t)) { count++; for (const [a, b, w] of at) if (a < m.index + m[0].length && b > m.index) boxes.push({ hit: count - 1, page: P.num, x: w.x - 1, y: w.y - 1, w: w.w + 2, h: w.h + 2 }); }
      continue;
    }
    if (!P.rendered && !quick) await P.page.getOperatorList();        // loads the page's own fonts, so letters are measured right
    let t = ''; const at = items.map(it => { const a = t.length; t += it.str; const b = t.length; if (it.hasEOL) t += ' '; return [a, b, it]; });
    for (const m of hits(t)) {
      count++; const from = m.index, to = from + m[0].length;
      for (const [a, b, it] of at) {
        if (a >= to || b <= from || !it.str.trim()) continue;
        const vpAt = placeOf(P.vp, it), i = Math.max(0, from - a), j = Math.min(b, to) - a;
        if (Math.abs(vpAt.angle) > 0.02) { boxes.push({ hit: count - 1, page: P.num, x: vpAt.x, y: vpAt.y, w: vpAt.w, h: vpAt.h }); continue; }   // slanted text: cover the whole piece
        let fam = tc.styles[it.fontName]?.fontFamily || 'sans-serif'; try { const f = P.page.commonObjs.get(it.fontName); if (f?.loadedName) fam = `"${f.loadedName}", ${fam}`; } catch {}
        pen.font = `100px ${fam}`; const full = pen.measureText(it.str).width || 1, k = vpAt.w / full, pad = vpAt.size * 0.14;
        const x0 = pen.measureText(it.str.slice(0, i)).width * k, x1 = pen.measureText(it.str.slice(0, j)).width * k;
        boxes.push({ hit: count - 1, page: P.num, x: vpAt.x + x0 - (i ? pad : 1), y: vpAt.y, w: x1 - x0 + (i ? pad : 1) + (j < it.str.length ? pad : 1), h: vpAt.h });
      }
    }
  }
  return { boxes, blank, count };
}

export function openBlackWord() {
  const body = openSheet(`<h2>Black out a word</h2><p>Type a word, name or number. Every place it appears gets a black box, and saving takes it out of the file for good.</p>
    <input type="text" id="bw" placeholder="For example, a name" autocomplete="off">
    <label class="check"><input type="checkbox" id="inside"> Also inside longer words</label>
    <div class="actions"><button class="btn" id="x">Cancel</button><button class="btn primary" id="go">Black it out</button></div>`);
  const inp = $('#bw', body); setTimeout(() => inp.focus(), 50);
  $('#x', body).onclick = closeSheet;
  $('#go', body).onclick = async () => {
    const word = inp.value, inside = $('#inside', body).checked; if (!word.trim()) return toast('Type a word first.');
    closeSheet(); busy('Looking for it…');
    try {
      const { boxes, blank, count } = await findWord(word, inside);
      if (boxes.length) addAnnots(boxes.map(({ hit, ...b }) => ({ type: 'redact', word: word.trim(), ...b })));
      const scans = blank.length ? ` ${blank.length === 1 ? 'Page ' + blank[0] + ' is' : 'Pages ' + blank.slice(0, 8).join(', ') + ' are'} a scan. Run OCR there first, then do this again.` : '';
      toast((count ? `Blacked out ${count} ${count === 1 ? 'place' : 'places'}. Look them over before you save.` : 'Not found.') + scans, scans ? 8000 : 5000);
      if (boxes.length) S.pages[boxes[0].page - 1].el.scrollIntoView();
    } catch (e) { console.error(e); toast('Could not search: ' + (e.message || e), 4500); } finally { busy(false); }
  };
}
