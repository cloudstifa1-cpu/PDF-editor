// Black out: words under a black box are really removed from the saved file, not just covered.
import { S, pdfjsLib } from './app.js';
import { safeText } from './export.js';

export const boxesOn = n => S.annots.filter(a => a.type === 'redact' && a.page === n);
const touch = (r, b) => r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y;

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

/** Takes the finished PDF and rebuilds every page that has black boxes, then throws away all the old data. */
export async function removeHidden(bytes) {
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
        const t = safeText(font, it.str), wide = font.widthOfTextAtSize(t, at.size) || 1;
        pg.drawText(t, { x: at.bx, y: v1.height - at.by, size: Math.max(1, Math.min(at.size, at.size * (it.width || wide) / wide)), font, opacity: 0, rotate: degrees(at.angle * 180 / Math.PI) });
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
  // drop everything nothing points to any more (the old page text and pictures)
  const seen = new Set(), todo = Object.values(ctx.trailerInfo).filter(Boolean);
  while (todo.length) {
    const o = todo.pop();
    if (o instanceof PDFRef) { const id = o.toString(); if (!seen.has(id)) { seen.add(id); const v = ctx.lookup(o); if (v) todo.push(v); } }
    else if (o instanceof PDFArray) todo.push(...o.asArray());
    else if (o instanceof PDFDict) todo.push(...o.values());
    else if (o?.dict instanceof PDFDict) todo.push(...o.dict.values());
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.toString())) ctx.delete(ref);
  return await doc.save({ updateFieldAppearances: false });
}
