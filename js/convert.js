// Export a PDF to Word, Excel, PowerPoint or pictures. All done on the device.
import { S, pdfjsLib } from './app.js';
import { buildPdf } from './export.js';
import { paragraphs } from './reader.js';
import { openWords } from './redact.js';
import { wordsNow, scanWords, typedOn } from './pagewords.js';
import { readScan } from './ocr.js';
import { $, openSheet, closeSheet, toast, busy, loadScript, deliver } from './ui.js';

const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip', jpg: 'image/jpeg', png: 'image/png',
};
const base = () => S.name.replace(/\.pdf$/i, '');
const tick = () => new Promise(r => setTimeout(r, 0));

export function openConvert() {
  const body = openSheet(`<h2>Export to…</h2>
    <button class="btn row" data-f="word">📝 Word (.docx)</button>
    <button class="btn row" data-f="excel">📊 Excel (.xlsx)</button>
    <button class="btn row" data-f="ppt">📽️ PowerPoint (.pptx)</button>
    <button class="btn row" data-f="img">🖼️ Pictures (JPG or PNG)</button>
    <div class="actions"><button class="btn" id="x">Cancel</button></div>`);
  $('#x', body).onclick = closeSheet;
  body.addEventListener('click', e => {
    const f = e.target.closest('[data-f]')?.dataset.f; if (!f) return;
    ({ word: wordSheet, excel: excelSheet, ppt: pptSheet, img: imgSheet })[f]();
  });
}

/* ---------------- Shared helpers ---------------- */

/** A pdf.js copy of the document with marks drawn in (only made when there are marks). */
async function sourceDoc() {
  if (!S.annots.length) return { doc: S.pdf, done: () => {} };
  const doc = await pdfjsLib.getDocument({ data: await buildPdf(S) }).promise;
  return { doc, done: () => doc.destroy() };
}

/** Draws one page to a picture. dpi = sharpness. Returns {blob, w, h} (w,h in pixels). */
export async function pageImage(doc, n, dpi, type = 'image/jpeg', quality = 0.82, cover = []) {
  const page = await doc.getPage(n);
  let scale = dpi / 72;
  const v1 = page.getViewport({ scale: 1 });
  const maxPx = 8e6;                                       // memory guard for low-RAM phones
  if (v1.width * v1.height * scale * scale > maxPx) scale = Math.sqrt(maxPx / (v1.width * v1.height));
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#000';   // cover = places to black out, in page points
  for (const b of cover) { ctx.fillStyle = b.fill || '#000'; ctx.fillRect(b.x * scale - 1, b.y * scale - 1, b.w * scale + 2, b.h * scale + 2); }
  const blob = await new Promise(r => c.toBlob(r, type, quality));
  const out = { blob, w: c.width, h: c.height, ptW: v1.width, ptH: v1.height };
  c.width = 0; page.cleanup();
  return out;
}
const blobBytes = async b => new Uint8Array(await b.arrayBuffer());
const blobB64 = b => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });

const pageText = n => wordsNow(S.pages[n - 1]);

function optionsSheet(title, html, run) {
  const body = openSheet(`<h2>${title}</h2>${html}
    <div class="actions"><button class="btn" id="x">Cancel</button><button class="btn primary" id="go">Export</button></div>`);
  $('#x', body).onclick = closeSheet;
  $('#go', body).onclick = async () => {
    const opts = Object.fromEntries([...body.querySelectorAll('input:checked, select')].map(i => [i.name, i.value]));
    closeSheet();
    try { await run(opts); }
    catch (e) { console.error(e); toast('Export failed: ' + (e.message || e), 5000); }
    finally { busy(false); }
  };
}
const radio = (name, items) => items.map(([v, label], i) =>
  `<label class="radio"><input type="radio" name="${name}" value="${v}" ${i ? '' : 'checked'}> ${label}</label>`).join('');
const pagesPick = () => `<div class="opt-group"><h3>Which pages</h3>${radio('pages', [['all', `All ${S.pages.length} pages`], ['this', `Only page ${S.current || 1}`]])}</div>`;
const pageList = o => o.pages === 'this' ? [S.current || 1] : S.pages.map(p => p.num);

/* ---------------- Word ---------------- */

/** Splits a page into paragraphs and tables, in reading order: [{paras}] or [{rows, widths}]. A table = 3+ lines in a row (or 2 with 3+ columns) whose words start at the same places. */
export function blocksOf(items) {
  const lines = [], at = new Map();
  items.forEach((it, i) => {
    if (!it.str?.trim()) return;
    const x = it.transform[4], y = it.transform[5], h = Math.hypot(it.transform[2], it.transform[3]) || 10, flat = Math.abs(it.transform[1]) < Math.abs(it.transform[0]) * .02; if (!flat) return;
    let l = lines.find(l => Math.abs(l.y - y) < Math.max(l.h, h) * .4); if (!l) lines.push(l = { y, h, bits: [] });
    const cw = it.width / Math.max(1, it.str.length); for (const m of it.str.matchAll(/\S+(?: \S+)*/g)) l.bits.push({ x: x + m.index * cw, w: m[0].length * cw, t: m[0], i, stick: it.extra });
  });
  lines.sort((a, b) => b.y - a.y);
  for (const l of lines) {
    l.bits.sort((a, b) => a.x - b.x); l.cells = [];
    for (const b of l.bits) { const p = l.cells[l.cells.length - 1], gap = p ? b.x - (p.x + p.w) : 0; if (p && (b.stick || p.stick || gap < l.h * .9)) { p.t += (gap > l.h * .12 && !/\s$/.test(p.t) ? ' ' : '') + b.t; p.w = b.x + b.w - p.x; p.stick = b.stick; } else l.cells.push({ ...b }); }
  }
  const near = (a, b, h) => Math.abs(a.x - b.x) < h * .6 || Math.abs(a.x + a.w - b.x - b.w) < h * .6 || Math.abs(a.x + a.w / 2 - b.x - b.w / 2) < h * .6, tables = [];
  for (let i = 0; i < lines.length;) {
    let run = [lines[i]], j = i + 1;
    if (lines[i].cells.length > 1) for (; j < lines.length; j++) {
      const a = run[run.length - 1], b = lines[j]; if (a.y - b.y > a.h * 3.2 || Math.abs(a.h - b.h) > a.h * .4) break;
      const fit = b.cells.filter(c => run.some(r => r.cells.some(d => near(c, d, a.h)))).length; if (fit < b.cells.length || (b.cells.length < 2 && !run[0].cells.some(d => near(b.cells[0], d, a.h)))) break; run.push(b);
    }
    while (run.length && run[run.length - 1].cells.length < 2) run.pop();
    const cols = Math.max(0, ...run.map(r => r.cells.length)), full = run.filter(r => r.cells.length > 1).length, long = run.flatMap(r => r.cells).reduce((s, c) => s + c.t.length, 0) / Math.max(1, run.reduce((s, r) => s + r.cells.length, 0));
    if ((full >= 3 || (full >= 2 && cols >= 3)) && !(cols === 2 && long > 38)) { tables.push(run); i += run.length; } else i++;
  }
  if (!tables.length) return [{ paras: paragraphs(items) }];
  const used = new Map(); tables.forEach((t, k) => t.forEach(l => l.bits.forEach(b => used.set(b.i, k))));
  const out = [], seen = new Set(); let rest = [];
  const flush = () => { if (rest.some(i => i.str?.trim())) out.push({ paras: paragraphs(rest) }); rest = []; };
  items.forEach((it, i) => {
    const k = used.get(i); if (k === undefined) { rest.push(it); return; } if (seen.has(k)) return; seen.add(k); flush();
    const t = tables[k], h = t[0].h, starts = []; for (const c of t.flatMap(r => r.cells).sort((a, b) => a.x - b.x)) { const s = starts.find(s => c.x < s.x1 - h * .3 && c.x + c.w > s.x0 + h * .3); if (s) { s.x0 = Math.min(s.x0, c.x); s.x1 = Math.max(s.x1, c.x + c.w); } else starts.push({ x0: c.x, x1: c.x + c.w }); }
    starts.sort((a, b) => a.x0 - b.x0);
    const rows = t.map(r => { const o = starts.map(() => ({ t: '', right: false })); for (const c of r.cells) { const q = starts.findIndex(s => c.x < s.x1 && c.x + c.w > s.x0), s = starts[q]; o[q] = { t: (o[q].t ? o[q].t + ' ' : '') + c.t, right: c.x - s.x0 > h && Math.abs(c.x + c.w - s.x1) < h * .6 }; } return o; });
    out.push({ rows, size: h, widths: starts.map((s, q) => (starts[q + 1]?.x0 ?? s.x1 + h) - s.x0) });
  });
  flush(); return out;
}


function wordTable({ rows, widths }) {
  const { Table, TableRow, TableCell, Paragraph, TextRun, WidthType, AlignmentType } = docx, all = widths.reduce((a, b) => a + b, 0), w = widths.map(v => Math.max(300, Math.round(v / all * 9360)));
  return new Table({ columnWidths: w, width: { size: w.reduce((a, b) => a + b, 0), type: WidthType.DXA }, rows: rows.map(r => new TableRow({ children: r.map((c, i) => new TableCell({ width: { size: w[i], type: WidthType.DXA }, margins: { top: 40, bottom: 40, left: 90, right: 90 }, children: [new Paragraph({ alignment: c.right ? AlignmentType.RIGHT : undefined, children: [new TextRun({ text: c.t, size: 21 })] })] })) })) });
}

function wordSheet() {
  optionsSheet('Export to Word', `<div class="opt-group"><h3>Style</h3>${radio('mode', [
    ['text', '<span><b>Editable text</b> — you can change the words. Layout is simplified. Scanned pages are read and turned into words too.</span>'],
    ['pics', '<span><b>Editable text, scans as pictures</b> — scanned pages stay pictures.</span>'],
    ['exact', '<span><b>Exact look</b> — pages look the same, but are pictures (not editable).</span>']])}</div>${pagesPick()}`,
  async o => {
    busy('Loading Word tools…');
    await loadScript('vendor/office/docx.js');
    const { Document, Packer, Paragraph, TextRun, HeadingLevel, ImageRun, PageBreak } = docx;
    const list = pageList(o);
    const sections = [];
    const src = await sourceDoc();
    try {
      if (o.mode === 'exact') {
        for (const n of list) {
          busy(`Making Word page ${n} of ${list.length}…`);
          const im = await pageImage(src.doc, n, 150);
          sections.push({
            properties: { page: { size: { width: Math.round(im.ptW * 20), height: Math.round(im.ptH * 20) }, margin: { top: 0, right: 0, bottom: 0, left: 0 } } },
            children: [new Paragraph({ children: [new ImageRun({ type: 'jpg', data: await blobBytes(im.blob), transformation: { width: Math.floor(im.ptW * 96 / 72) - 1, height: Math.floor(im.ptH * 96 / 72) - 2 } })] })],
          });
          await tick();
        }
      } else {
        const children = [];
        for (const [i, n] of list.entries()) {
          busy(`Reading page ${n}…`);
          if (i) children.push(new Paragraph({ children: [new PageBreak()] }));
          const items = await pageText(n), blocks = blocksOf(items); let paras = blocks.length === 1 && blocks[0].paras ? blocks[0].paras : blocks.flatMap(b => b.paras || []); const tables = blocks.some(b => b.rows);
          if (!paras.length && !tables && o.mode === 'text') {   // scanned page: read it now
            const r = await readScan(await src.doc.getPage(n), pct => busy(`Reading scanned page ${n}… ${pct}%`)).catch(e => (console.error(e), null));
            if (r?.paras.length) paras = r.paras;
          }
          if (!paras.length && !tables && S.ocr[n]) paras = [scanWords(S.pages[n - 1]).map(w => w.text).join(' '), ...typedOn(S.pages[n - 1]).split('\n')].filter(Boolean).map(text => ({ text, size: 11 }));
          if (!paras.length && !tables) {   // scanned page with no text: keep it as a picture
            const im = await pageImage(src.doc, n, 130);
            const w = 624, h = Math.round(w * im.h / im.w);
            children.push(new Paragraph({ children: [new ImageRun({ type: 'jpg', data: await blobBytes(im.blob), transformation: { width: w, height: Math.min(h, 860) } })] }));
            continue;
          }
          const sizes = paras.map(p => p.size).sort((a, b) => a - b);
          const body = sizes[Math.floor(sizes.length / 2)] || 11;
          const say = p => {
            const r = p.size / body;
            children.push(r >= 1.7 ? new Paragraph({ text: p.text, heading: HeadingLevel.HEADING_1 })
              : r >= 1.3 ? new Paragraph({ text: p.text, heading: HeadingLevel.HEADING_2 })
              : new Paragraph({ children: [new TextRun({ text: p.text, size: 22 })], spacing: { after: 160 } }));
          };
          if (!tables) paras.forEach(say);
          else for (const b of blocks) { if (b.paras) b.paras.forEach(say); else children.push(wordTable(b), new Paragraph({ text: '' })); }
          await tick();
        }
        sections.push({ children });
      }
    } finally { src.done(); }
    busy('Saving Word file…');
    const blob = await Packer.toBlob(new Document({ creator: 'PDF Editor', sections }));
    busy(false);
    deliver(blob, base() + '.docx', MIME.docx);
  });
}

/* ---------------- Excel ---------------- */

const NUM = /^\(?-?\$?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?\)?$/;
function toCell(t) {
  if (!NUM.test(t)) return t;
  const neg = t.startsWith('(') || t.startsWith('-');
  const v = parseFloat(t.replace(/[(),$-]/g, ''));
  return isNaN(v) ? t : neg ? -v : v;
}

/** Guesses table rows and columns from where the words sit on the page. */
export function tableFromText(items) {
  const cells = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const x = it.transform[4], y = it.transform[5], h = Math.hypot(it.transform[2], it.transform[3]) || 10;
    const cw = it.width / Math.max(1, it.str.length);
    for (const m of it.str.matchAll(/\S+(?: \S+)*/g))     // 2+ spaces inside a piece = separate cells
      cells.push({ x: x + m.index * cw, y, h, w: m[0].length * cw, t: m[0] });
  }
  cells.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows = [];
  for (const c of cells) {
    const r = rows[rows.length - 1];
    if (r && Math.abs(r.y - c.y) < Math.max(r.h, c.h) * 0.5) r.cells.push(c);
    else rows.push({ y: c.y, h: c.h, cells: [c] });
  }
  // join words that belong to the same cell
  for (const r of rows) {
    r.cells.sort((a, b) => a.x - b.x);
    const merged = [];
    for (const c of r.cells) {
      const p = merged[merged.length - 1];
      const gap = p ? c.x - (p.x + p.w) : Infinity;
      if (p && gap < p.h * 0.9) { p.t += (gap > p.h * 0.12 ? ' ' : '') + c.t; p.w = c.x + c.w - p.x; }
      else merged.push({ ...c });
    }
    r.cells = merged;
  }
  // column starts shared across the page
  const xs = rows.flatMap(r => r.cells.map(c => c.x)).sort((a, b) => a - b);
  const anchors = [];
  for (const x of xs) if (!anchors.length || x - anchors[anchors.length - 1] > 14) anchors.push(x);
  const col = x => { let best = 0; anchors.forEach((a, i) => { if (a <= x + 14) best = i; }); return best; };
  return rows.map(r => {
    const out = [];
    for (const c of r.cells) {
      const i = col(c.x);
      out[i] = out[i] === undefined ? c.t : out[i] + ' ' + c.t;
    }
    return Array.from(out, v => v === undefined ? '' : toCell(v));
  });
}

function excelSheet() {
  optionsSheet('Export to Excel', `<p>Works best on PDFs with simple tables. Columns are guessed from where the words sit.</p>
    <div class="opt-group"><h3>Layout</h3>${radio('layout', [['each', 'One sheet tab per page'], ['one', 'Everything on one sheet']])}</div>${pagesPick()}`,
  async o => {
    busy('Loading Excel tools…');
    await loadScript('vendor/office/xlsx.js');
    const wb = XLSX.utils.book_new();
    const all = [];
    let found = 0; const src = await sourceDoc();
    for (const n of pageList(o)) {
      busy(`Reading page ${n}…`);
      let rows = tableFromText(await pageText(n));
      if (!rows.length && !S.ocr[n]) { const r = await readScan(await src.doc.getPage(n), pct => busy(`Reading scanned page ${n}… ${pct}%`)).catch(() => null); if (r?.words.length) rows = tableFromText(r.words.map(w => ({ str: w.text, width: w.w, transform: [w.h, 0, 0, w.h, w.x, -w.y] }))); }
      if (!rows.length && S.ocr[n]) rows = tableFromText(openWords(n, S.ocr[n]).map(w => ({ str: w.text, width: w.w, transform: [w.h, 0, 0, w.h, w.x, -w.y] })));
      found += rows.length;
      if (o.layout === 'one') { if (all.length && rows.length) all.push([]); all.push(...rows); }
      else addSheet(wb, rows.length ? rows : [['(no text on this page)']], 'Page ' + n);
      await tick();
    }
    src.done();
    if (o.layout === 'one') addSheet(wb, all.length ? all : [['(no text found)']], 'Sheet1');
    if (!found) toast('No text found on these pages.', 4500);
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    busy(false);
    deliver(new Blob([out], { type: MIME.xlsx }), base() + '.xlsx', MIME.xlsx);
  });
}
function addSheet(wb, rows, name) {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const widths = [];
  rows.forEach(r => r.forEach((v, i) => { widths[i] = Math.min(60, Math.max(widths[i] || 6, String(v).length + 2)); }));
  ws['!cols'] = Array.from(widths, w => ({ wch: w || 8 }));
  XLSX.utils.book_append_sheet(wb, ws, name);
}

/* ---------------- PowerPoint ---------------- */

function pptSheet() {
  optionsSheet('Export to PowerPoint', `<p>Each page becomes one slide (as a picture, so it looks exactly the same).</p>
    <label class="check"><input type="checkbox" name="notes" value="1" checked> Put each page's text in the slide notes</label>${pagesPick()}`,
  async o => {
    busy('Loading PowerPoint tools…');
    await loadScript('vendor/office/pptxgen.js');
    const pptx = new PptxGenJS();
    const list = pageList(o);
    const first = S.pages[list[0] - 1];
    const W = first.w / 72, H = first.h / 72;
    pptx.defineLayout({ name: 'PDF', width: W, height: H });
    pptx.layout = 'PDF';
    const src = await sourceDoc();
    try {
      for (const n of list) {
        busy(`Making slide ${n} of ${list.length}…`);
        const im = await pageImage(src.doc, n, 150);
        const k = Math.min(W / (im.ptW / 72), H / (im.ptH / 72));
        const w = im.ptW / 72 * k, h = im.ptH / 72 * k;
        const slide = pptx.addSlide();
        slide.addImage({ data: (await blobB64(im.blob)).replace(/^data:/, ''), x: (W - w) / 2, y: (H - h) / 2, w, h });
        if (o.notes) {
          const t = paragraphs(await pageText(n)).map(p => p.text).join('\n\n') || [scanWords(S.pages[n - 1]).map(w => w.text).join(' '), typedOn(S.pages[n - 1])].filter(Boolean).join('\n\n');
          if (t) slide.addNotes(t);
        }
        await tick();
      }
    } finally { src.done(); }
    busy('Saving PowerPoint file…');
    const blob = await pptx.write({ outputType: 'blob' });
    busy(false);
    deliver(blob, base() + '.pptx', MIME.pptx);
  });
}

/* ---------------- Pictures ---------------- */

function imgSheet() {
  optionsSheet('Export as pictures', `
    <div class="opt-group"><h3>Type</h3>${radio('type', [['jpg', 'JPG — smaller files, best for photos'], ['png', 'PNG — sharpest, bigger files']])}</div>
    <div class="opt-group"><h3>Sharpness</h3>${radio('dpi', [['150', 'Normal'], ['220', 'High'], ['96', 'Small (for messages)']])}</div>
    ${pagesPick()}<p>Several pages are saved together in one .zip file.</p>`,
  async o => {
    const list = pageList(o);
    const type = o.type === 'png' ? 'image/png' : 'image/jpeg';
    const src = await sourceDoc();
    try {
      if (list.length === 1) {
        busy('Making picture…');
        const im = await pageImage(src.doc, list[0], +o.dpi, type, 0.88);
        busy(false);
        return deliver(im.blob, `${base()}-page${list[0]}.${o.type}`, MIME[o.type]);
      }
      busy('Loading zip tools…');
      await loadScript('vendor/office/jszip.js');
      const zip = new JSZip();
      for (const n of list) {
        busy(`Making picture ${n} of ${list.length}…`);
        const im = await pageImage(src.doc, n, +o.dpi, type, 0.88);
        zip.file(`${base()}-page${String(n).padStart(3, '0')}.${o.type}`, im.blob);
        await tick();
      }
      busy('Packing zip…');
      const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      busy(false);
      deliver(blob, base() + '-pictures.zip', MIME.zip);
    } finally { src.done(); }
  });
}
