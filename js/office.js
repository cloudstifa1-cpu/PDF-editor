// Turn Word (.docx), Excel (.xlsx/.xls/.csv) and PowerPoint (.pptx) files into PDFs. All done on the device.
import { Writer, wrap } from './templates.js';
import { safeText } from './export.js';
import { loadScript } from './ui.js';

export const OFFICE_RE = /\.(docx|xlsx|xlsm|xls|csv|pptx)$/i;
export const OFFICE_ACCEPT = '.docx,.xlsx,.xlsm,.xls,.csv,.pptx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,text/csv,application/vnd.openxmlformats-officedocument.presentationml.presentation';
export const isOffice = name => OFFICE_RE.test(name || '');
export const pdfName = name => String(name || 'Document').replace(OFFICE_RE, '') + '.pdf';

const EMU = 12700;                       // EMUs per PDF point
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rgbHex = h => { const n = parseInt(h, 16); return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255); };
const kids = (el, ns, name) => [...el.childNodes].filter(n => n.namespaceURI === ns && n.localName === name);
const kid = (el, ns, name) => kids(el, ns, name)[0] || null;
const all = (el, ns, name) => [...el.getElementsByTagNameNS(ns, name)];
const attr = (el, ns, name) => el?.getAttributeNS(ns, name) ?? el?.getAttribute(name.includes(':') ? name : 'w:' + name) ?? null;
const xml = s => new DOMParser().parseFromString(s, 'application/xml');

/** Main entry: file bytes + name in, PDF bytes out. */
export async function officeToPdf(bytes, name) {
  const ext = (name.match(OFFICE_RE) || [])[1]?.toLowerCase();
  if (ext === 'docx') return docxToPdf(bytes);
  if (ext === 'pptx') return pptxToPdf(bytes);
  if (ext) return sheetToPdf(bytes, ext);
  throw new Error('Not a Word, Excel or PowerPoint file');
}

async function zipOf(bytes) {
  await loadScript('vendor/office/jszip.js');
  try { return await JSZip.loadAsync(bytes); }
  catch { throw new Error('This file is damaged or is an old format (.doc / .ppt). Save it as .docx / .pptx and try again.'); }
}

async function rels(zip, path) {
  const out = {}, f = zip.file(path); if (!f) return out;
  for (const r of xml(await f.async('string')).getElementsByTagName('Relationship')) out[r.getAttribute('Id')] = r.getAttribute('Target');
  return out;
}
const resolve = (dir, target) => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dir + '/' + target).split('/'), out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
};

async function embedPic(doc, zip, path) {
  const f = zip.file(path); if (!f) return null;
  const b = await f.async('uint8array');
  try {
    if (b[0] === 0x89 && b[1] === 0x50) return await doc.embedPng(b);
    if (b[0] === 0xff && b[1] === 0xd8) return await doc.embedJpg(b);
  } catch {}
  return null;                           // other picture types (EMF, SVG…) are skipped
}

/* ---------------- Word ---------------- */

const on = el => { if (!el) return undefined; const v = attr(el, W, 'val'); return !(v === '0' || v === 'false' || v === 'off' || v === 'none'); };
const HILITE = { yellow: 'FFFF00', green: '00FF00', cyan: '00FFFF', magenta: 'FF00FF', blue: '0000FF', red: 'FF0000', darkBlue: '000080', darkCyan: '008080',
  darkGreen: '008000', darkMagenta: '800080', darkRed: '800000', darkYellow: '808000', darkGray: '808080', lightGray: 'C0C0C0', black: '000000' };
const hexOk = c => /^[0-9a-f]{6}$/i.test(c || '');
const light = h => { const n = parseInt(h, 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 200; };

/** Reads the letter settings (bold, italic, size…) from an rPr element. Only what is actually set. */
function rprOf(rPr) {
  const o = {}; if (!rPr) return o;
  const flag = (k, name) => { const v = on(kid(rPr, W, name)); if (v !== undefined) o[k] = v; };
  flag('b', 'b'); flag('i', 'i'); flag('u', 'u'); flag('s', 'strike'); flag('caps', 'caps'); flag('hide', 'vanish');
  const sz = +attr(kid(rPr, W, 'sz'), W, 'val'); if (sz) o.size = sz / 2;
  const c = kid(rPr, W, 'color') && attr(kid(rPr, W, 'color'), W, 'val'); if (c) o.color = hexOk(c) ? c : null;
  const va = kid(rPr, W, 'vertAlign') && attr(kid(rPr, W, 'vertAlign'), W, 'val'); if (va) o.va = va === 'superscript' ? 1 : va === 'subscript' ? -1 : 0;
  const hl = kid(rPr, W, 'highlight') && attr(kid(rPr, W, 'highlight'), W, 'val'), sh = kid(rPr, W, 'shd') && attr(kid(rPr, W, 'shd'), W, 'fill');
  if (hl) o.bg = HILITE[hl] || null; else if (sh) o.bg = hexOk(sh) && !/^f{6}$/i.test(sh) ? sh : null;
  return o;
}
const fontName = rPr => attr(rPr && kid(rPr, W, 'rFonts'), W, 'ascii');
const tabsOf = pPr => { const t = pPr && kid(pPr, W, 'tabs'); return t ? kids(t, W, 'tab').map(x => attr(x, W, 'val')).filter(v => v !== 'clear') : null; };

const numPrOf = pPr => { const n = pPr && kid(pPr, W, 'numPr'); if (!n) return null; const id = attr(kid(n, W, 'numId'), W, 'val'), l = attr(kid(n, W, 'ilvl'), W, 'val'); return { id, lvl: l === null ? null : +l }; };
/** Indents in points. first is negative for a hanging indent. */
function indOf(pPr) {
  const e = pPr && kid(pPr, W, 'ind'), o = {}; if (!e) return o;
  const v = n => { const x = attr(e, W, n); return x === null || isNaN(+x) ? null : +x / 20; };
  const left = v('left') ?? v('start'), right = v('right') ?? v('end'), hang = v('hanging'), first = v('firstLine');
  if (left !== null) o.left = left; if (right !== null) o.right = right;
  if (hang !== null) o.first = -hang; else if (first !== null) o.first = first;
  return o;
}

/** Line spacing and space above/below a paragraph. Only what is actually set. */
function spOf(pPr) {
  const e = pPr && kid(pPr, W, 'spacing'), o = {}, v = n => { const x = e && attr(e, W, n); return x == null || isNaN(+x) ? null : +x; };
  if (e) {
    if (v('before') !== null) o.before = Math.max(0, v('before') / 20); if (v('after') !== null) o.after = Math.max(0, v('after') / 20);
    for (const k of ['before', 'after']) { const a = attr(e, W, k + 'Autospacing'); if (a === '1' || a === 'true') o[k] = 14; }
    if (v('line')) { o.line = Math.abs(v('line')); o.rule = attr(e, W, 'lineRule') || 'auto'; }
  }
  const c = on(pPr && kid(pPr, W, 'contextualSpacing')); if (c !== undefined) o.ctx = c;
  return o;
}
/** Height of one line of text of this size, following the file's line spacing. */
function lineH(w, sp, size) {
  if (sp.old) return size * 1.35;
  const single = size * w.st.nat;
  if (!sp.line) return single;
  return sp.rule === 'auto' ? single * sp.line / 240 : sp.rule === 'exact' ? sp.line / 20 : Math.max(single, sp.line / 20);
}
/** How far below the top of its line the letters sit. */
const baseAt = (sp, size, h) => sp.rule === 'exact' ? Math.min(size * 0.92, h * 0.8) : size * 0.92;

const roman = n => { let o = ''; for (const [v, t] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]) while (n >= v) { o += t; n -= v; } return o; };
const letters = n => n < 1 ? '' : String.fromCharCode(97 + (n - 1) % 26).repeat(Math.floor((n - 1) / 26) + 1);   // …y, z, aa, bb like Word
function numText(n, fmt) {
  switch (fmt) {
    case 'lowerLetter': return letters(n);
    case 'upperLetter': return letters(n).toUpperCase();
    case 'lowerRoman': return roman(n);
    case 'upperRoman': return roman(n).toUpperCase();
    case 'decimalZero': return String(n).padStart(2, '0');
    case 'ordinal': return n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
    case 'none': return '';
    default: return String(n);
  }
}

/** Reads numbering.xml → next(id, level) counts one item and gives its label ("1.", "b)", "2.1", "•"). */
async function wordNumbers(zip, st) {
  const f = zip.file('word/numbering.xml'), abs = {}, nums = {}, count = {}, used = new Set();
  const level = e => ({ start: +(attr(kid(e, W, 'start'), W, 'val') ?? 1), fmt: attr(kid(e, W, 'numFmt'), W, 'val') || 'decimal', text: attr(kid(e, W, 'lvlText'), W, 'val') ?? '',
    restart: attr(kid(e, W, 'lvlRestart'), W, 'val'), legal: on(kid(e, W, 'isLgl')) === true, style: attr(kid(e, W, 'pStyle'), W, 'val'), r: rprOf(kid(e, W, 'rPr')), ind: indOf(kid(e, W, 'pPr')) });
  const levels = e => Object.fromEntries(kids(e, W, 'lvl').map(l => [+attr(l, W, 'ilvl'), level(l)]));
  if (f) {
    const root = xml(await f.async('string')).documentElement;
    for (const a of kids(root, W, 'abstractNum')) abs[attr(a, W, 'abstractNumId')] = { lv: levels(a), link: attr(kid(a, W, 'numStyleLink'), W, 'val') };
    for (const n of kids(root, W, 'num')) {
      const over = kids(n, W, 'lvlOverride'), start = {}, lv = {};
      for (const o of over) { const l = +attr(o, W, 'ilvl'), so = attr(kid(o, W, 'startOverride'), W, 'val'), own = kid(o, W, 'lvl'); if (so !== null) start[l] = +so; if (own) lv[l] = level(own); }
      nums[attr(n, W, 'numId')] = { abs: attr(kid(n, W, 'abstractNumId'), W, 'val'), start, lv };
    }
  }
  const find = (id, depth = 0) => {                        // the list's levels, following a linked list style
    const n = nums[id], a = n && abs[n.abs]; if (!a) return null;
    if (a.link && !Object.keys(a.lv).length && depth < 5) { const to = st.get(a.link).num?.id; const got = to && find(to, depth + 1); if (got) return { ...got, id, start: n.start }; }
    return { id, key: n.abs, lv: { ...a.lv, ...n.lv }, start: n.start };
  };
  const next = (id, l) => {
    const n = find(id), L = n?.lv[l]; if (!L) return null;
    const c = count[n.key] ||= {};
    if (!used.has(id)) { used.add(id); for (const [k, v] of Object.entries(n.start)) { c[k] = v - 1; } }
    c[l] = c[l] === undefined ? L.start : c[l] + 1;
    for (let k = 0; k < l; k++) if (c[k] === undefined || (n.start[k] !== undefined && c[k] < n.start[k])) c[k] = n.lv[k]?.start ?? 1;
    for (const k of Object.keys(c)) if (+k > l) { const rs = n.lv[k]?.restart; if (rs == null || (rs !== '0' && l < +rs)) { if (n.start[k] !== undefined) c[k] = n.start[k] - 1; else delete c[k]; } }
    let t;
    if (L.fmt === 'bullet') t = /^[o\-–—»>*]$/.test(L.text) ? L.text : L.text ? '•' : '';
    else t = L.text.replace(/%(\d)/g, (_, d) => numText(c[d - 1] ?? 1, L.legal && +d - 1 !== l ? 'decimal' : n.lv[d - 1]?.fmt));
    return { t, r: L.r, ind: L.ind };
  };
  const levelFor = (id, styleId) => { const n = find(id); if (!n) return 0; const k = Object.keys(n.lv).find(k => n.lv[k].style === styleId); return k ? +k : 0; };
  const save = () => { const c = structuredClone(count), u = [...used]; return () => { for (const k of Object.keys(count)) delete count[k]; Object.assign(count, c); used.clear(); u.forEach(x => used.add(x)); }; };
  return { next, levelFor, save };
}

/** Reads styles.xml → get(id) gives a style's settings with everything it is based on. */
async function wordStyles(zip) {
  const f = zip.file('word/styles.xml'), map = {}, done = {}; let base = {}, def = null, sp = {}, font = null;
  if (f) {
    const root = xml(await f.async('string')).documentElement;
    const dd = kid(root, W, 'docDefaults'), rd = dd && kid(dd, W, 'rPrDefault'); base = rprOf(rd && kid(rd, W, 'rPr')); font = fontName(rd && kid(rd, W, 'rPr'));
    const pd = dd && kid(dd, W, 'pPrDefault'); sp = spOf(pd && kid(pd, W, 'pPr'));
    for (const s of kids(root, W, 'style')) {
      const id = attr(s, W, 'styleId'), pPr = kid(s, W, 'pPr'); map[id] = s;
      if (attr(s, W, 'type') === 'paragraph' && /^(1|true)$/.test(attr(s, W, 'default') || '')) def = id;
      done[id] = null; map[id] = { r: rprOf(kid(s, W, 'rPr')), num: numPrOf(pPr), ind: indOf(pPr), sp: spOf(pPr), font: fontName(kid(s, W, 'rPr')), jc: pPr && attr(kid(pPr, W, 'jc'), W, 'val'), tabs: tabsOf(pPr), up: attr(kid(s, W, 'basedOn'), W, 'val'), name: attr(kid(s, W, 'name'), W, 'val') || '' };
    }
  }
  const get = (id, depth = 0) => {
    if (!id || !map[id] || depth > 12) return { r: {}, name: '' };
    if (done[id]) return done[id];
    const s = map[id], up = get(s.up, depth + 1);
    return (done[id] = { r: { ...up.r, ...s.r }, jc: s.jc || up.jc, tabs: s.tabs || up.tabs, num: s.num || up.num, ind: { ...up.ind, ...s.ind }, sp: { ...up.sp, ...s.sp }, font: s.font || up.font, numHere: s.num ? id : up.numHere, name: s.name, found: true });
  };
  font = get(def).font || font;
  const th = !font && zip.file('word/theme/theme1.xml');   // the file's main font sets how tall a single line is
  if (th) { const m = xml(await th.async('string')).getElementsByTagNameNS(A, 'minorFont')[0]; font = m && kid(m, A, 'latin')?.getAttribute('typeface'); }
  const nat = /calibri|carlito/i.test(font || '') ? 1.22 : /aptos/i.test(font || '') ? 1.28 : /cambria|georgia|garamond/i.test(font || '') ? 1.17 : 1.15;
  return { base, def, get, sp, nat, some: !!f };
}

/** Paragraphs and tables in order, looking inside content controls (sdt) too. */
function* blocks(el) {
  for (const n of el.childNodes) {
    if (n.namespaceURI !== W) continue;
    if (n.localName === 'p' || n.localName === 'tbl') yield n;
    else if (n.localName === 'sdt') { const c = kid(n, W, 'sdtContent'); if (c) yield* blocks(c); }
  }
}

async function docxToPdf(bytes) {
  const zip = await zipOf(bytes);
  const main = zip.file('word/document.xml');
  if (!main) throw new Error('This is not a Word .docx file');
  const dom = xml(await main.async('string')), rl = await rels(zip, 'word/_rels/document.xml.rels');
  const w = await Writer.create([612, 792], 54);
  w.st = await wordStyles(zip); w.nums = await wordNumbers(zip, w.st);
  const body = dom.getElementsByTagNameNS(W, 'body')[0];
  const hf = await headersFooters(w, zip, rl, body);
  hf.use(0); w.page.setSize(...w.size); w.y = w.size[1] - w.top;
  const starts = [0]; let sec = 0;                          // first page of each section
  for (const el of blocks(body)) {
    if (el.localName === 'tbl') { w.last = null; await wordTable(w, zip, rl, el); continue; }
    await wordPara(w, zip, rl, el);
    const pPr = kid(el, W, 'pPr');
    if (pPr && kid(pPr, W, 'sectPr') && hf.sections[sec + 1]) {
      const was = String(w.size), cont = hf.sections[++sec].type === 'continuous' && String(hf.sections[sec].size) === was;   // new paper size always means a new page
      hf.use(sec); if (!cont) w.newPage();
      starts.push(w.doc.getPageCount() - (cont ? 0 : 1));
    }
  }
  await hf.draw(starts);
  return w.save();
}

/** Paper size and margins of a section, in points. Odd or broken values fall back to letter paper. */
function paperOf(s) {
  const num = (el, n) => { const v = el && attr(el, W, n); return v == null || isNaN(parseFloat(v)) ? null : parseFloat(v) / 20; };
  const sz = s && kid(s, W, 'pgSz'), mar = s && kid(s, W, 'pgMar'), okay = v => v >= 100 && v <= 3000;
  let size = [num(sz, 'w'), num(sz, 'h')]; if (!okay(size[0]) || !okay(size[1])) size = [612, 792];
  let l = Math.max(0, num(mar, 'left') ?? 54) + Math.max(0, num(mar, 'gutter') ?? 0), r = Math.max(0, num(mar, 'right') ?? 54), t = Math.abs(num(mar, 'top') ?? 54), b = Math.abs(num(mar, 'bottom') ?? 54);
  if (l + r > size[0] - 72) l = r = Math.min(54, size[0] * 0.1);
  if (t + b > size[1] - 72) t = b = Math.min(54, size[1] * 0.1);
  return { size, l, r, t, b, hd: Math.max(0, num(mar, 'header') ?? 28), ft: Math.max(0, num(mar, 'footer') ?? 28) };
}

/** Headers and footers: measures them first (so the page text leaves room), then draws them on every page. */
async function headersFooters(w, zip, rl, body) {
  const sections = [], parts = {};
  const setF = zip.file('word/settings.xml');
  const evenOdd = !!setF && on(xml(await setF.async('string')).getElementsByTagNameNS(W, 'evenAndOddHeaders')[0]) === true;
  let prev = {};
  for (const s of all(body, W, 'sectPr')) {
    if (s.parentNode.localName === 'sectPrChange') continue;   // old settings kept by Track Changes
    const refs = { ...prev };
    for (const kind of ['header', 'footer']) for (const r of kids(s, W, kind + 'Reference')) refs[kind + ':' + (attr(r, W, 'type') || 'default')] = rl[r.getAttributeNS(R, 'id')];
    const start = attr(kid(s, W, 'pgNumType'), W, 'start');
    sections.push({ ...paperOf(s), refs, title: on(kid(s, W, 'titlePg')) === true, type: attr(kid(s, W, 'type'), W, 'val'), start: start === null ? null : +start });
    prev = refs;
  }
  const render = async (part, page, y, fields) => {        // borrows the normal paragraph/table drawing
    const keep = [w.page, w.y, w.last], back = w.nums.save(); let ink = false;
    w.page = page || new Proxy({}, { get: () => () => { ink = true; } });
    w.y = y; w.last = null; w.hf = fields; w.need = w.newPage = () => {};
    try { for (const el of blocks(part.root)) { if (el.localName === 'tbl') await wordTable(w, zip, part.rl, el); else await wordPara(w, zip, part.rl, el); } }
    finally { delete w.need; delete w.newPage; w.hf = null; back(); }
    const h = y - w.y; [w.page, w.y, w.last] = keep; return ink ? h : 0;
  };
  if (!sections.length) sections.push({ ...paperOf(null), refs: {}, title: false, start: null });
  const use = i => { const s = sections[i]; w.size = s.size; w.m = s.l; w.mr = s.r; w.top = s.top; w.bottom = s.bottom; };
  for (const [n, s] of sections.entries()) { s.top = s.t; s.bottom = s.b; s.high = {}; use(n); for (const [key, target] of Object.entries(s.refs)) {
    if (!target) continue;
    const path = resolve('word', target), f = zip.file(path); if (!f) continue;
    const part = parts[target] ||= { root: xml(await f.async('string')).documentElement, rl: await rels(zip, path.replace(/([^/]+)$/, '_rels/$1.rels')) };
    const h = s.high[target] = await render(part, null, 700, { page: 1, pages: 1 }), most = s.size[1] * 0.35;
    if (key.startsWith('header')) s.top = Math.max(s.top, Math.min(most, s.hd + h + 6)); else s.bottom = Math.max(s.bottom, Math.min(most, s.ft + h + 6));
  } }
  const draw = async starts => {
    const pages = w.doc.getPages(); let num = 0, sec = -1;
    for (let i = 0; i < pages.length; i++) {
      let first = false; num++;
      while (sec + 1 < starts.length && starts[sec + 1] <= i) { sec++; first = true; if (sections[sec]?.start != null) num = sections[sec].start; }
      const s = sections[sec]; if (!s) continue; use(sec);
      const which = first && s.title ? 'first' : evenOdd && num % 2 === 0 ? 'even' : 'default';
      for (const kind of ['header', 'footer']) {
        const target = s.refs[kind + ':' + which], part = parts[target], h = s.high[target]; if (!part || !h) continue;
        await render(part, pages[i], kind === 'header' ? w.size[1] - s.hd : s.ft + h, { page: num, pages: pages.length });
      }
    }
  };
  return { sections, use, draw };
}

function paraInfo(w, p, tblSp) {
  const pPr = kid(p, W, 'pPr');
  const id = attr(kid(pPr || p, W, 'pStyle'), W, 'val') || '', st = w.st.get(id || w.st.def);
  const style = id.toLowerCase();
  const jc = attr(kid(pPr || p, W, 'jc'), W, 'val') || st.jc;
  const own = numPrOf(pPr), num = own?.id != null ? own : st.num ? { id: st.num.id, lvl: own?.lvl ?? st.num.lvl ?? w.nums.levelFor(st.num.id, st.numHere) } : own;
  const item = num?.id != null && num.id !== '0' ? w.nums.next(num.id, num.lvl || 0) : null;
  const plain = !item && ((num && num.id !== '0') || (!num && !st.found && /list|bullet/.test(style)));   // list we can't look up: use a dot
  const ind = item ? (own?.id != null ? { ...st.ind, ...item.ind, ...indOf(pPr) } : { ...item.ind, ...st.ind, ...indOf(pPr) })
    : plain ? { left: 25 + (num?.lvl || 0) * 18, first: -11 } : { ...st.ind, ...indOf(pPr) };
  const align = jc === 'center' ? 'center' : (jc === 'right' || jc === 'end') ? 'right' : 'left';
  const h = /^(title)$/.test(style) ? 24 : /heading1|^1$/.test(style) ? 18 : /heading2/.test(style) ? 15 : /heading[3-9]|subtitle/.test(style) ? 13 : 0;
  const look = { size: 11, ...w.st.base, ...st.r };
  if (h && !st.r.size) look.size = h;                      // heading with no size of its own
  if (h && st.r.b === undefined && !st.r.size) look.b = true;
  const mark = item?.t || (plain ? '•' : '');
  const label = mark ? { ...look, ...rprOf(pPr && kid(pPr, W, 'rPr')), ...(item?.r || {}), u: false, s: false, va: 0, bg: null, hide: false, t: mark } : null;
  // files with no style sheet keep a simple, readable spacing
  const sp = w.st.some ? { before: 0, after: 0, ...w.st.sp, ...tblSp, ...st.sp, ...spOf(pPr) } : { old: true, before: h ? 4 : 0, after: tblSp ? 0 : h ? 8 : 6, ...spOf(pPr) };
  if (sp.line) sp.old = false;
  return { id: id || w.st.def, sp, mark: { ...look, ...rprOf(pPr && kid(pPr, W, 'rPr')) }, align, label, ind, h, look, tabs: tabsOf(pPr) || st.tabs, before: on(pPr && kid(pPr, W, 'pageBreakBefore')) === true };
}

/** Every piece of text in a paragraph with its own look. {pb:true} marks a page break, {tab:true} a tab. */
function runsOf(w, p, look) {
  const out = [], push = (t, o) => { if (t && !o.hide) out.push({ ...o, t: o.caps ? t.toUpperCase() : t }); };
  let fld = null;                                          // page-number field being read
  const value = code => { const m = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)\b/i.exec(code); return m && w.hf ? String(m[1].toUpperCase() === 'PAGE' ? w.hf.page : w.hf.pages) : null; };
  for (const r of all(p, W, 'r')) {
    let up = r.parentNode, simple = null, skip = false;
    for (; up && up !== p; up = up.parentNode) { if (up.localName === 'Fallback') skip = true; if (up.localName === 'fldSimple') simple = up; }
    if (skip) continue;                                    // older-Word copy of the same text
    const rPr = kid(r, W, 'rPr'), rs = rPr && attr(kid(rPr, W, 'rStyle'), W, 'val');
    const o = { ...look, ...(rs ? w.st.get(rs).r : {}), ...rprOf(rPr) };
    if (simple) { const v = value(attr(simple, W, 'instr') || ''); if (v !== null) { if (!simple._done || simple._done !== w.hf) { simple._done = w.hf; push(v, o); } continue; } }
    for (const n of r.childNodes) {
      if (n.namespaceURI !== W) continue;
      const k = n.localName;
      if (k === 'fldChar') {
        const t = attr(n, W, 'fldCharType');
        if (t === 'begin') fld = { code: '', up: fld };
        else if (t === 'separate' && fld) { fld.val = value(fld.code); if (fld.val !== null) push(fld.val, o); fld.shown = true; }
        else if (t === 'end' && fld) { if (!fld.shown) { const v = value(fld.code); if (v !== null) push(v, o); } fld = fld.up; }
        continue;
      }
      if (k === 'instrText') { if (fld) fld.code += n.textContent; continue; }
      if (fld && fld.val != null) continue;                // the old number saved in the file
      if (k === 't') push(n.textContent.replace(/[\r\n\t]+/g, ' '), o);
      else if (k === 'tab') out.push({ ...o, t: '    ', tab: true });
      else if (k === 'noBreakHyphen') push('-', o);
      else if (k === 'cr') push('\n', o);
      else if (k === 'br') { if (attr(n, W, 'type') === 'page') out.push({ pb: true }); else push('\n', o); }
    }
  }
  return out;
}

const fontOf = (w, s) => w.f[s.b ? (s.i ? 'boldital' : 'bold') : s.i ? 'ital' : 'reg'];
const drawSize = s => Math.max(5, Math.min(s.size || 11, 72)) * (s.va ? 0.65 : 1);
/** Width of text the way it is drawn (letter by letter, no kerning), so mixed pieces line up. */
function textW(w, font, t, size) {
  w.cw ||= new Map(); let m = w.cw.get(font); if (!m) w.cw.set(font, m = new Map());
  let sum = 0;
  for (const ch of t) { let v = m.get(ch); if (v === undefined) m.set(ch, v = font.widthOfTextAtSize(ch, 1000) / 1000); sum += v; }
  return sum * size;
}

/** Where a paragraph starts: list number or first-line indent, then the text. Gives {left, hang, right, segs}. */
function startOf(w, info, segs, maxW) {
  const cap = maxW * 0.6, L = Math.max(0, Math.min(info.ind.left || 0, cap)), right = Math.max(0, Math.min(info.ind.right || 0, maxW * 0.3));
  const first = Math.max(-L, Math.min(info.ind.first || 0, cap)), left = L + Math.min(0, first), hang = L - left;
  if (info.label) {
    const f = fontOf(w, info.label), t = safeText(f, info.label.caps ? info.label.t.toUpperCase() : info.label.t, w.cache), need = textW(w, f, t, drawSize(info.label)) + 5;
    const at = Math.max(0, first);
    return { left: left + at, right, hang: at ? -at : hang || 0, segs: [{ ...info.label, t, label: true, min: Math.max(hang, need) }, ...segs] };
  }
  return { left, right, hang, segs: first > 0 ? [{ ...info.look, u: false, s: false, bg: null, t: '', label: true, min: first }, ...segs] : segs };
}

/** Splits styled text into lines that fit. A word can change style halfway without being broken apart. */
function richLines(w, segs, maxW, hang = 0) {
  const lines = []; let line = [], x = 0, word = [], ww = 0;
  const lineSize = l => Math.max(0, ...l.map(s => Math.max(5, Math.min(s.size || 11, 72))));
  const endLine = last => {
    while (line.length && !line[line.length - 1].t.trim() && !line[line.length - 1].label) line.pop();
    const out = [];                                        // join neighbours with the same look, so text stays searchable
    for (const s of line) { const q = out[out.length - 1]; if (q && q.k === s.k) { q.t += s.t; q.w += s.w; } else out.push({ ...s }); }
    lines.push({ segs: out, w: out.reduce((a, s) => a + s.w, 0), size: lineSize(line) || last?.size || 11, x: lines.length ? hang : 0 });
    line = []; x = 0;
  };
  const room = () => maxW - (lines.length ? hang : 0);
  const endWord = () => {
    if (!word.length) return;
    if (x + ww > room() && line.some(s => s.t.trim() && !s.label)) endLine();
    if (x + ww > room()) {                                 // one very long word: cut it
      for (const s of word) for (const ch of s.t) {
        const c = textW(w, s.f, ch, drawSize(s));
        if (x + c > room() && line.length) endLine();
        line.push({ ...s, t: ch, w: c }); x += c;
      }
    } else { line.push(...word); x += ww; }
    word = []; ww = 0;
  };
  for (const s of segs) {
    if (s.label) { const f = fontOf(w, s); line.push({ ...s, f, k: 'label', w: s.min }); x += s.min; continue; }
    const f = fontOf(w, s), k = [s.b, s.i, s.u, s.s, s.size, s.color, s.bg, s.va].join('|');
    for (const piece of s.t.split(/(\n| +)/)) {
      if (!piece) continue;
      if (piece === '\n') { endWord(); endLine(s); continue; }
      const t = safeText(f, piece, w.cache), q = { ...s, t, f, k, w: textW(w, f, t, drawSize(s)) };
      if (piece[0] === ' ') { endWord(); if (x || !lines.length) { line.push(q); x += q.w; } }
      else { word.push(q); ww += q.w; }
    }
  }
  endWord(); if (line.length || !lines.length) endLine(segs[segs.length - 1]);
  return lines;
}

/** Draws one laid-out line with its baseline at y. */
function drawLine(w, line, x, y, shade) {
  const ink = PDFLib.rgb(0, 0, 0);
  for (const s of line.segs) {
    if (!s.t) { x += s.w; continue; }
    const size = drawSize(s), by = y + (s.va > 0 ? s.size * 0.33 : s.va < 0 ? -s.size * 0.12 : 0);
    const back = s.bg || shade;
    const color = hexOk(s.color) && !(light(s.color) && !(back && !light(back))) ? rgbHex(s.color) : back && !light(back) ? PDFLib.rgb(1, 1, 1) : ink;   // never pale text on white
    if (s.bg) w.page.drawRectangle({ x, y: by - size * 0.22, width: s.w, height: size * 1.15, color: rgbHex(s.bg) });
    w.page.drawText(s.t, { x, y: by, size, font: s.f, color });
    const rule = dy => w.page.drawLine({ start: { x, y: by + dy }, end: { x: x + s.w, y: by + dy }, thickness: Math.max(0.5, size * 0.055), color });
    if (s.u) rule(-size * 0.13);
    if (s.s) rule(size * 0.27);
    x += s.w;
  }
}
const shift = (align, room) => align === 'center' ? room / 2 : align === 'right' ? room : 0;

/** The pictures in a paragraph, sized to fit maxW × maxH. Each file is stored once, even when used on every page. */
async function picsOf(w, zip, rl, p, maxW, maxH) {
  const out = []; w.pics ||= new Map();
  for (const blip of all(p, A, 'blip')) {
    let box = blip.parentNode, skip = false;
    while (box && box !== p && !/^(inline|anchor)$/.test(box.localName)) { if (box.localName === 'Fallback') skip = true; box = box.parentNode; }
    const id = blip.getAttributeNS(R, 'embed'); if (skip || !id || !rl[id]) continue;
    const path = resolve('word', rl[id]);
    if (!w.pics.has(path)) w.pics.set(path, await embedPic(w.doc, zip, path));
    const img = w.pics.get(path); if (!img) continue;
    const ext = box && box !== p && [...box.children].find(n => n.localName === 'extent');
    let iw = (ext && +ext.getAttribute('cx') / EMU) || img.width * 0.75, ih = (ext && +ext.getAttribute('cy') / EMU) || img.height * 0.75;
    const scale = Math.min(1, maxW / iw, maxH / ih); iw *= scale; ih *= scale;
    out.push({ img, iw, ih });
  }
  return out;
}

async function wordPara(w, zip, rl, p) {
  const info = paraInfo(w, p), { align, sp, look } = info;
  const segs = runsOf(w, p, look);
  if (info.before && !w.hf) w.newPage();
  const parts = [[]];
  for (const s of segs) { if (s.pb) { if (!w.hf) parts.push([]); } else parts[parts.length - 1].push(s); }
  while (parts.length > 1 && !parts[0].some(s => s.t.trim())) { parts.shift(); w.newPage(); }   // break before the text
  // space above; "no space between same style" removes the gap on both sides
  const near = w.last && w.last.id === info.id && w.last.page === w.page;
  if (near && w.last.ctx) w.y += w.last.after;
  w.y -= near && sp.ctx ? 0 : sp.before;
  // pictures in this paragraph
  const found = await picsOf(w, zip, rl, p, w.width, w.hf ? 110 : w.size[1] - (w.top ?? w.m) - (w.bottom ?? w.m) - 6), pics = all(p, A, 'blip').length;
  for (const { img, iw, ih } of found) {
    w.need(ih); w.y -= ih;
    w.page.drawImage(img, { x: w.m + shift(align, w.width - iw), y: w.y, width: iw, height: ih }); w.y -= 2;
  }
  for (const [n, part] of parts.entries()) {
    if (n) w.newPage();
    if (!part.some(s => s.t.trim()) && !(info.label && !n && !pics)) { if (!pics && parts.length === 1) { const hh = lineH(w, sp, Math.max(5, Math.min(info.mark.size || 11, 72))); w.need(hh); w.y -= hh; } continue; }
    if (w.hf && part.some(s => s.tab) && tabLine(w, part, info.tabs, sp)) continue;
    const at = startOf(w, n ? { ...info, label: null, ind: { left: info.ind.left, right: info.ind.right } } : info, part, w.width), room = w.width - at.left - at.right;
    for (const ln of richLines(w, at.segs, room, at.hang)) {
      const hh = lineH(w, sp, ln.size); w.need(hh);
      drawLine(w, ln, w.m + at.left + ln.x + shift(align, room - ln.x - ln.w), w.y - baseAt(sp, ln.size, hh)); w.y -= hh;
    }
  }
  w.y -= sp.after; w.last = { id: info.id, ctx: sp.ctx, after: sp.after, page: w.page };
}

/** Header/footer line with tabs: left part, middle part, right part. False if it doesn't fit on one line. */
function tabLine(w, segs, stops, sp) {
  const cols = [[]];
  for (const s of segs) { if (s.tab) cols.push([]); else cols[cols.length - 1].push(s); }
  if (cols.length > 3) return false;
  const kinds = stops?.length ? stops : ['center', 'right'];
  const laid = cols.map((c, i) => ({ ln: c.length ? richLines(w, c, w.width) : [], al: i ? kinds[i - 1] || 'right' : 'left' }));
  if (laid.some(c => c.ln.length > 1 || (c.al !== 'left' && c.al !== 'center' && c.al !== 'right' && c.al !== 'end'))) return false;
  if (laid.reduce((a, c) => a + (c.ln[0]?.w || 0), 0) > w.width - 16) return false;
  const size = Math.max(...laid.map(c => c.ln[0]?.size || 0)), hh = lineH(w, sp, size), by = w.y - baseAt(sp, size, hh);
  for (const c of laid) if (c.ln[0]) drawLine(w, c.ln[0], w.m + shift(c.al === 'end' ? 'right' : c.al, w.width - c.ln[0].w), by);
  w.y -= hh; return true;
}

/** Paragraphs in a table cell, including those of a table inside the cell. */
function* cellParas(tc) {
  for (const n of blocks(tc)) { if (n.localName === 'p') yield n; else for (const tr of kids(n, W, 'tr')) for (const c of kids(tr, W, 'tc')) yield* cellParas(c); }
}

async function wordTable(w, zip, rl, tbl) {
  const rows = kids(tbl, W, 'tr').map(tr => kids(tr, W, 'tc').map(tc => {
    const pr = kid(tc, W, 'tcPr'), fill = pr && attr(kid(pr, W, 'shd'), W, 'fill');
    return { tc, span: +(pr && attr(kid(pr, W, 'gridSpan'), W, 'val')) || 1, fill: hexOk(fill) && !/^f{6}$/i.test(fill) ? fill : null };
  }));
  const n = Math.max(1, ...rows.map(r => r.reduce((a, c) => a + c.span, 0)));
  const grid = kid(tbl, W, 'tblGrid'), g = grid ? kids(grid, W, 'gridCol').map(c => +attr(c, W, 'w') || 0) : [];
  const total = g.reduce((a, b) => a + b, 0), ok = g.length === n && g.every(v => v > 0);
  const cw = ok ? g.map(v => v / total * w.width) : Array(n).fill(w.width / n);
  const tp = kid(tbl, W, 'tblPr'), tb = tp && kid(tp, W, 'tblBorders');
  const lined = !w.hf || /grid/i.test((tp && attr(kid(tp, W, 'tblStyle'), W, 'val')) || '') || (!!tb && [...tb.children].some(b => !/^(nil|none)$/.test(attr(b, W, 'val') || '')));
  const pad = 3, grey = PDFLib.rgb(0.55, 0.55, 0.55), tall = l => l.up + l.h + l.down;
  const ts = tp && attr(kid(tp, W, 'tblStyle'), W, 'val'), tblSp = { ...(ts ? w.st.get(ts).sp : {}) };
  const full = w.size[1] - (w.top ?? w.m) - (w.bottom ?? w.m);
  for (const row of rows) {
    let col = 0;
    const cells = [];
    for (const c of row) {
      const width = cw.slice(col, col += c.span).reduce((a, b) => a + b, 0), lines = []; let last = null;
      for (const p of cellParas(c.tc)) {
        const info = paraInfo(w, p, tblSp), sp = info.sp, from = lines.length, segs = runsOf(w, p, info.look).filter(s => !s.pb);
        const finish = () => { const same = last && last.id === info.id; if (same && last.ctx) lines[from - 1].down -= last.after; lines[from].up = same && sp.ctx ? 0 : sp.before; lines[lines.length - 1].down += sp.after; last = { id: info.id, ctx: sp.ctx, after: sp.after }; };
        const pics = await picsOf(w, zip, rl, p, Math.max(10, width - pad * 2), w.hf ? 110 : full - 30);
        for (const pic of pics) lines.push({ pic, up: 0, h: pic.ih + 2, down: 0, segs: [], w: pic.iw, x: 0, rx: 0, align: info.align });
        if (pics.length && !segs.some(s => s.t.trim())) { finish(); continue; }
        const at = startOf(w, info, segs.length ? segs : [{ ...info.mark, t: '' }], Math.max(10, width - pad * 2)), room = Math.max(10, width - pad * 2 - at.left - at.right);
        for (const ln of richLines(w, at.segs, room, at.hang)) { const hh = lineH(w, sp, ln.size); lines.push({ ...ln, up: 0, h: hh, down: 0, base: baseAt(sp, ln.size, hh), x: ln.x + at.left, rx: at.right, align: info.align }); }
        finish();
      }
      cells.push({ width, lines, fill: c.fill });
    }
    const high = c => c.lines.reduce((a, l) => a + tall(l), 0) + pad * 2;
    const left = () => w.hf ? Infinity : w.y - (w.bottom ?? w.m);
    let more = true;
    if (Math.max(0, ...cells.map(high)) > left() && (Math.max(0, ...cells.map(high)) <= full || left() < 60)) w.newPage();
    while (more) {                                         // a row taller than a page carries on to the next one
      const space = left() - pad * 2;
      const now = cells.map(c => { let h = 0, k = 0; while (k < c.lines.length && (h + tall(c.lines[k]) <= space || (!k && space > full - 20))) h += tall(c.lines[k++]); return c.lines.splice(0, k); });
      if (cells.some(c => c.lines.length) && !now.some(l => l.length)) { w.newPage(); continue; }   // nothing fits here
      const h = Math.max(...now.map(ls => ls.reduce((a, l) => a + tall(l), 0)), 0) + pad * 2;
      let x = w.m;
      cells.forEach((c, i) => {
        if (c.fill) w.page.drawRectangle({ x, y: w.y - h, width: c.width, height: h, color: rgbHex(c.fill) });
        if (lined) w.page.drawRectangle({ x, y: w.y - h, width: c.width, height: h, borderColor: grey, borderWidth: 0.6 });
        let y = w.y - pad;
        for (const ln of now[i]) { y -= ln.up; if (ln.pic) w.page.drawImage(ln.pic.img, { x: x + pad + shift(ln.align, c.width - pad * 2 - ln.w), y: y - ln.pic.ih, width: ln.pic.iw, height: ln.pic.ih }); else drawLine(w, ln, x + pad + ln.x + shift(ln.align, c.width - pad * 2 - ln.x - ln.rx - ln.w), y - ln.base, c.fill); y -= ln.h + ln.down; }
        x += c.width;
      });
      w.y -= h; more = cells.some(c => c.lines.length); if (more) w.newPage();
    }
  }
  w.gap(w.hf ? 2 : 10);
}

/** Draws a table of text with wrapped cells, starting new pages as needed. */
function drawGrid(w, rows, size, { header = false, widths = null } = {}) {
  const n = Math.max(1, ...rows.map(r => r.length));
  const cw = widths || Array(n).fill(w.width / n);
  const f = w.f.reg, fb = w.f.bold, pad = 3, lead = size * 1.25;
  const black = PDFLib.rgb(0, 0, 0), grey = PDFLib.rgb(0.55, 0.55, 0.55), shade = PDFLib.rgb(0.9, 0.92, 0.96);
  const lay = (row, bold) => cw.map((cwid, i) => {
    const font = bold ? fb : f;
    return String(row[i] ?? '').split('\n').flatMap(t => wrap(safeText(font, t, w.cache), font, size, Math.max(10, cwid - pad * 2)));
  });
  const drawRow = (row, bold) => {
    const cells = lay(row, bold), h = Math.max(1, ...cells.map(c => c.length)) * lead + pad * 2;
    if (w.y - h < w.m) { w.newPage(); if (header && rows[0] && row !== rows[0]) drawRow(rows[0], true); }
    let x = w.m;
    cells.forEach((lines, i) => {
      if (bold) w.page.drawRectangle({ x, y: w.y - h, width: cw[i], height: h, color: shade });
      w.page.drawRectangle({ x, y: w.y - h, width: cw[i], height: h, borderColor: grey, borderWidth: 0.6 });
      lines.forEach((ln, k) => ln && w.page.drawText(ln, { x: x + pad, y: w.y - pad - size - k * lead + 1, size, font: bold ? fb : f, color: black }));
      x += cw[i];
    });
    w.y -= h;
  };
  rows.forEach((row, i) => drawRow(row, header && i === 0));
  w.gap(10);
}

/* ---------------- Excel / CSV ---------------- */

async function sheetToPdf(bytes, ext) {
  await loadScript('vendor/office/xlsx.js');
  let book;
  try { book = XLSX.read(bytes, { type: 'array', ...(ext === 'csv' ? { raw: false } : {}) }); }
  catch { throw new Error('Could not read this spreadsheet'); }
  const w = await Writer.create([792, 612], 36);           // landscape
  let first = true;
  for (const sheetName of book.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(book.Sheets[sheetName], { header: 1, raw: false, blankrows: false, defval: '' })
      .map(r => r.map(v => String(v ?? '')));
    if (!rows.some(r => r.some(v => v.trim()))) continue;
    if (!first) w.newPage(); first = false;
    if (book.SheetNames.length > 1 || ext !== 'csv') w.text(sheetName, { font: 'bold', size: 14, after: 8 });
    const size = 9, n = Math.max(...rows.map(r => r.length));
    // trim empty columns on the right
    let used = n; while (used > 1 && rows.every(r => !(r[used - 1] || '').trim())) used--;
    const width = i => Math.min(200, Math.max(30, ...rows.slice(0, 300).map(r => w.f.reg.widthOfTextAtSize(safeText(w.f.reg, (r[i] || '').split('\n')[0], w.cache), size) + 8)));
    const widths = Array.from({ length: used }, (_, i) => width(i));
    // split wide sheets into column groups that fit the page
    const groups = []; let g = [], sum = 0;
    widths.forEach((cw, i) => { if (g.length && sum + cw > w.width) { groups.push(g); g = []; sum = 0; } g.push(i); sum += cw; });
    groups.push(g);
    groups.forEach((cols, gi) => {
      if (gi) { w.newPage(); w.text(`${sheetName} (columns ${cols[0] + 1}–${cols[cols.length - 1] + 1})`, { font: 'bold', size: 12, after: 6 }); }
      const cw = cols.map(i => widths[i]), tot = cw.reduce((a, b) => a + b, 0);
      const stretch = tot < w.width * 0.6 ? 1 : w.width / tot > 1 ? w.width / tot : 1;
      drawGrid(w, rows.map(r => cols.map(i => r[i] || '')), size, { header: true, widths: cw.map(x => x * stretch) });
    });
  }
  if (first) w.text('(This spreadsheet is empty.)');
  return w.save();
}

/* ---------------- PowerPoint ---------------- */

async function pptxToPdf(bytes) {
  const zip = await zipOf(bytes);
  const pres = zip.file('ppt/presentation.xml');
  if (!pres) throw new Error('This is not a PowerPoint .pptx file');
  const pdom = xml(await pres.async('string')), prl = await rels(zip, 'ppt/_rels/presentation.xml.rels');
  const sz = pdom.getElementsByTagName('p:sldSz')[0];
  const PW = sz ? +sz.getAttribute('cx') / EMU : 720, PH = sz ? +sz.getAttribute('cy') / EMU : 405;
  const ids = [...pdom.getElementsByTagName('p:sldId')].map(s => s.getAttributeNS(R, 'id') || s.getAttribute('r:id'));
  const doc = await PDFLib.PDFDocument.create();
  const F = { reg: await doc.embedFont(PDFLib.StandardFonts.Helvetica), bold: await doc.embedFont(PDFLib.StandardFonts.HelveticaBold) };
  const cache = new Map();
  for (const id of ids) {
    const path = resolve('ppt', prl[id] || ''); const f = zip.file(path); if (!f) continue;
    const dom = xml(await f.async('string'));
    const srl = await rels(zip, path.replace(/([^/]+)$/, '_rels/$1.rels'));
    const page = doc.addPage([PW, PH]);
    page.drawRectangle({ x: 0, y: 0, width: PW, height: PH, color: PDFLib.rgb(1, 1, 1) });
    let autoY = PH - 30;                  // for boxes whose position comes from the layout
    const place = el => {
      const off = el.getElementsByTagNameNS(A, 'off')[0], ext = el.getElementsByTagNameNS(A, 'ext')[0];
      if (!off || !ext) return null;
      return { x: +off.getAttribute('x') / EMU, y: +off.getAttribute('y') / EMU, w: +ext.getAttribute('cx') / EMU, h: +ext.getAttribute('cy') / EMU };
    };
    // pictures first, so text sits on top
    for (const pic of dom.getElementsByTagName('p:pic')) {
      const blip = pic.getElementsByTagNameNS(A, 'blip')[0]; const rid = blip?.getAttributeNS(R, 'embed');
      const box = place(pic); if (!rid || !srl[rid] || !box) continue;
      const img = await embedPic(doc, zip, resolve(path.replace(/\/[^/]+$/, ''), srl[rid])); if (!img) continue;
      page.drawImage(img, { x: box.x, y: PH - box.y - box.h, width: box.w, height: box.h });
    }
    for (const sp of dom.getElementsByTagName('p:sp')) {
      const tx = sp.getElementsByTagName('p:txBody')[0]; if (!tx) continue;
      const ph = sp.getElementsByTagName('p:ph')[0]?.getAttribute('type') || '';
      const isTitle = /title/i.test(ph);
      let box = place(sp);
      if (!box) { box = { x: 36, y: PH - autoY, w: PW - 72, h: isTitle ? 60 : PH - (PH - autoY) - 20 }; }
      let y = PH - box.y - 4;
      for (const p of tx.getElementsByTagNameNS(A, 'p')) {
        const rs = [...p.getElementsByTagNameNS(A, 'r')];
        const text = rs.map(r => r.getElementsByTagNameNS(A, 't')[0]?.textContent || '').join('');
        const rPr = p.getElementsByTagNameNS(A, 'rPr')[0] || p.getElementsByTagNameNS(A, 'endParaRPr')[0];
        const size = Math.max(6, Math.min(72, rPr?.getAttribute('sz') ? +rPr.getAttribute('sz') / 100 : isTitle ? 32 : 18));
        if (!text.trim()) { y -= size * 0.6; continue; }
        const font = rPr?.getAttribute('b') === '1' || isTitle ? F.bold : F.reg;
        const algn = p.getElementsByTagNameNS(A, 'pPr')[0]?.getAttribute('algn');
        const fill = rPr?.getElementsByTagNameNS(A, 'srgbClr')[0]?.getAttribute('val');
        const color = fill && /^[0-9a-f]{6}$/i.test(fill) ? rgbHex(fill) : PDFLib.rgb(0, 0, 0);
        const bullet = !isTitle && (p.getElementsByTagNameNS(A, 'pPr')[0]?.getAttribute('lvl') || ph === 'body') ? '• ' : '';
        for (const ln of wrap(safeText(font, bullet + text, cache), font, size, Math.max(20, box.w - 8))) {
          y -= size * 1.15;
          if (y < 4) break;
          const tw = font.widthOfTextAtSize(ln, size);
          const x = box.x + 4 + (algn === 'ctr' ? (box.w - 8 - tw) / 2 : algn === 'r' ? box.w - 8 - tw : 0);
          if (ln) page.drawText(ln, { x, y, size, font, color });
        }
        y -= size * 0.3;
      }
      autoY = Math.min(autoY, y - 10);
    }
  }
  if (!doc.getPageCount()) doc.addPage([PW, PH]);
  return doc.save();
}
