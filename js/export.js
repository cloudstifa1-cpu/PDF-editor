// Bakes the on-screen marks into a real PDF with pdf-lib.
import { dataUrlToBytes } from './ui.js';
import { pageAnnots } from './app.js';
import { scanWords } from './pagewords.js';
import { removeHidden } from './redact.js';
import { Letters } from './letters.js';
import { applyAnswers } from './fields.js';
import { saveMark, applyMarks } from './marks.js';
import { standardName, drawOriginal } from './textstyle.js';
import { takeOut } from './takeout.js';

const hex = h => {
  const n = parseInt(h.slice(1), 16);
  return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

/** Removes characters the built-in Helvetica font cannot draw (it only knows Western letters). */
export function safeText(font, str, cache = new Map()) {
  let out = '';
  for (const ch of str) {
    if (!cache.has(ch)) { try { font.encodeText(ch); cache.set(ch, true); } catch { cache.set(ch, false); } }
    out += cache.get(ch) ? ch : (ch === '’' || ch === '‘' ? "'" : ch === '“' || ch === '”' ? '"' : '?');
  }
  return out;
}

/** Opens a PDF for editing; unlocks it with the password if it's locked. */
export async function openLib(bytes, password) {
  try { return await PDFLib.PDFDocument.load(bytes); }
  catch (e) {
    if (!/encrypt/i.test(e.message || '')) throw e;
    return await PDFLib.PDFDocument.load(bytes, { password: password || '' });
  }
}

/** flat = marks are painted onto the page for good, for tools that can't carry comments along. */
export async function buildPdf(S, { flat = false } = {}) {
  const { PDFDocument, StandardFonts, BlendMode, LineCapStyle, PDFHexString, PDFString, degrees } = PDFLib;
  const doc = await takeOut(await openLib(S.bytes, S.password));   // words under White-out and Edit text covers are removed first
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages(), faces = new Map(), faceOf = async a => { const n = standardName(a); if (!faces.has(n)) faces.set(n, await doc.embedFont(n)); return faces.get(n); };
  applyMarks(doc);
  const cache = new Map();
  const images = new Map();
  const L = await Letters.make(doc, S.annots.filter(a => a.type === 'text').map(a => a.text).join(' '));

  for (const P of S.pages) {
    const pg = pages[P.num - 1];
    const toPdf = (x, y) => P.vp.convertToPdfPoint(x, y);
    // angle of the screen's "right" direction inside the PDF's own coordinates (handles rotated pages)
    const angleAt = (x, y) => {
      const [ax, ay] = toPdf(x, y), [bx, by] = toPdf(x + 10, y);
      return Math.round(Math.atan2(by - ay, bx - ax) * 180 / Math.PI);
    };

    // Invisible OCR text first, so it sits under everything (makes scans searchable/copyable)
    for (const wd of scanWords(P)) {
      const txt = safeText(font, wd.text, cache).trim();
      if (!txt) continue;
      let size = wd.h * 0.9;
      const natural = font.widthOfTextAtSize(txt, size);
      if (natural > 0) size = Math.max(1, Math.min(size, size * wd.w / natural));
      const [px, py] = toPdf(wd.x, wd.y + wd.h * 0.8);
      pg.drawText(txt, { x: px, y: py, size, font, opacity: 0, rotate: degrees(angleAt(wd.x, wd.y)) });
    }

    for (const a of pageAnnots(P.num)) {
      if (!flat && (a.type === 'highlight' || a.type === 'pen')) saveMark(doc, pg, a, toPdf);
      else if (a.type === 'whiteout' && a.words && doc.evClean?.has(P.num)) continue;
      else if (a.type === 'highlight' || a.type === 'whiteout') {
        const [px, py] = toPdf(a.x, a.y + a.h);
        pg.drawRectangle({
          x: px, y: py, width: a.w, height: a.h, rotate: degrees(angleAt(a.x, a.y)),
          color: hex(a.type === 'whiteout' ? a.fill || '#ffffff' : a.color),
          ...(a.type === 'highlight' ? { opacity: 0.4, blendMode: BlendMode.Multiply } : {}),
        });
      } else if (a.type === 'pen') {
        const pts = a.pts.map(([x, y]) => toPdf(x, y));
        for (let i = 1; i < pts.length; i++) {
          pg.drawLine({ start: { x: pts[i - 1][0], y: pts[i - 1][1] }, end: { x: pts[i][0], y: pts[i][1] },
            thickness: a.width, color: hex(a.color), lineCap: LineCapStyle.Round });
        }
      } else if (a.type === 'text') {
        const rot = degrees(angleAt(a.x, a.y)), own = a.face || a.bold || a.ital ? await faceOf(a) : font;
        const spots = a.text.split('\n').map((t, i) => { const [x, y] = toPdf(a.x, a.y + a.size * 0.8 + i * a.size * 1.2); return { t, x, y }; }).filter(s => s.t.trim());
        if (drawOriginal(doc, pg, a, spots, rot.angle * Math.PI / 180)) continue;
        spots.forEach(({ t: line, x: px, y: py }) => {
          L.text(pg, line, { x: px, y: py, size: a.size, font: own, color: hex(a.color), rotate: rot });
        });
      } else if (a.type === 'image') {
        let img = images.get(a.src);
        if (!img) {
          const bytes = dataUrlToBytes(a.src);
          img = a.src.startsWith('data:image/png') ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
          images.set(a.src, img);
        }
        const [px, py] = toPdf(a.x, a.y + a.h);
        pg.drawImage(img, { x: px, y: py, width: a.w, height: a.h, rotate: degrees(angleAt(a.x, a.y)) });
      } else if (a.type === 'note') {
        // A real PDF comment (sticky note) that Acrobat, Chrome, etc. show as a comment icon
        const [px, py] = toPdf(a.x, a.y);
        const annot = doc.context.obj({
          Type: 'Annot', Subtype: 'Text', Rect: [px - 10, py - 10, px + 10, py + 10],
          Contents: PDFHexString.fromText(a.text), Name: 'Comment', C: [1, 0.83, 0], F: 4,
          M: PDFString.fromDate(new Date()),
        });
        pg.node.addAnnot(doc.context.register(annot));
      }
    }
  }
  await L.finish();
  await applyAnswers(doc, S.annots);
  return await removeHidden(await doc.save());   // black boxes: take the words out for real
}
