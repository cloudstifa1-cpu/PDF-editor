// Turn Word (.docx), Excel (.xlsx/.xls/.csv) and PowerPoint (.pptx) files into PDFs. All done on the device.
import { Writer, wrap } from './templates.js';
import { Letters, CJK, RTL } from './letters.js';
import { loadScript } from './ui.js';
import { Drawing, Pen, readTheme, relsOf, sub } from './drawml.js';

export const OFFICE_RE = /\.(docx?|xlsx|xlsm|xls|csv|pptx?)$/i;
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
  if (ext === 'pptx') return (await import('./slides.js')).pptxToPdf(bytes);
  if (ext === 'doc' || ext === 'ppt') {
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) return ext === 'doc' ? docxToPdf(bytes) : (await import('./slides.js')).pptxToPdf(bytes);   // new kind of file with an old name
    return (await import('./oldoffice.js')).oldToPdf(bytes, ext);
  }
  if (ext) return sheetToPdf(bytes, ext);
  throw new Error('Not a Word, Excel or PowerPoint file');
}

export async function zipOf(bytes) {
  await loadScript('vendor/office/jszip.js');
  try { return await JSZip.loadAsync(bytes); }
  catch { throw new Error('This file is damaged or is an old format (.doc / .ppt). Save it again as .docx / .pptx and try that one.'); }
}

async function rels(zip, path) {
  const out = {}, f = zip.file(path); if (!f) return out;
  for (const r of xml(await f.async('string')).getElementsByTagName('Relationship')) out[r.getAttribute('Id')] = r.getAttribute('Target');
  return out;
}
export const resolve = (dir, target) => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dir + '/' + target).split('/'), out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
};

export async function embedPic(doc, zip, path) {
  const f = zip.file(path); if (!f) return null;
  const b = await f.async('uint8array');
  try {
    if (b[0] === 0x89 && b[1] === 0x50) return await doc.embedPng(b);
    if (b[0] === 0xff && b[1] === 0xd8) return await doc.embedJpg(b);
    // GIF, WebP, BMP, SVG: whatever the browser can show
    const svg = /\.svg$/i.test(path), url = URL.createObjectURL(new Blob([b], { type: svg ? 'image/svg+xml' : '' }));
    try { const im = new Image(); im.src = url; await im.decode(); const k = svg ? 3 : 1, c = document.createElement('canvas'); c.width = Math.max(1, Math.min(3000, (im.naturalWidth || 300) * k)); c.height = Math.max(1, Math.round(c.width * (im.naturalHeight || 300) / (im.naturalWidth || 300))); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); const png = await new Promise(ok => c.toBlob(ok, 'image/png')); c.width = 0; return await doc.embedPng(new Uint8Array(await png.arrayBuffer())); } finally { URL.revokeObjectURL(url); }
  } catch {}
  return null;                           // Windows drawings (EMF, WMF) are skipped
}

/* ---------------- Fonts ---------------- */

// Fonts with the same letter widths as Calibri, Cambria and Georgia, so lines break where they did in Office. Loaded only for files that use them.
const TWINS = { cal: ['carlito', /calibri|carlito/i], cam: ['caladea', /cambria|caladea/i], geo: ['gelasio', /georgia|gelasio/i] }, WEIGHT = { reg: '400-normal', ital: '400-italic', bold: '700-normal', boldital: '700-italic' }, twinFiles = {};
/** Adds every font family to f: '' = Arial, s = Times, m = Courier, cal, cam, geo. */
export async function lettersFor(doc, f, sample) {
  const SF = PDFLib.StandardFonts;
  for (const [k, n] of Object.entries({ sreg: 'TimesRoman', sbold: 'TimesRomanBold', sital: 'TimesRomanItalic', sboldital: 'TimesRomanBoldItalic', mreg: 'Courier', mbold: 'CourierBold', mital: 'CourierOblique', mboldital: 'CourierBoldOblique' })) f[k] ||= await doc.embedFont(SF[n]);
  for (const [k, [name, re]] of Object.entries(TWINS)) for (const [st, file] of Object.entries(WEIGHT)) {
    let font = null; if (re.test(sample)) try {
      await loadScript('vendor/letters/fontkit.min.js'); doc.registerFontkit(window.fontkit); const url = `${name}-latin-${file}`;
      twinFiles[url] ||= fetch(new URL(`../vendor/letters/${url}.woff`, import.meta.url)).then(r => { if (!r.ok) throw new Error('font'); return r.arrayBuffer(); }); font = await doc.embedFont(await twinFiles[url], { subset: true, features: { liga: false, kern: false, clig: false, calt: false } }); font.evHas = new Set(font.getCharacterSet());
    } catch (e) { delete twinFiles[`${name}-latin-${file}`]; console.warn('font', name, e); font = null; }
    f[k + st] = font || f[(k === 'cal' ? '' : 's') + st];
  }
}
/** The text tools the drawing code needs, for files without a Word page around them. */
export async function textTools(doc, sample) {
  const SF = PDFLib.StandardFonts, f = { reg: await doc.embedFont(SF.Helvetica), bold: await doc.embedFont(SF.HelveticaBold), ital: await doc.embedFont(SF.HelveticaOblique), boldital: await doc.embedFont(SF.HelveticaBoldOblique) }; await lettersFor(doc, f, sample + ' calibri');
  let theme = {}; const seen = new Map(), w = { doc, f, exact: true, L: await Letters.make(doc, sample), setTheme: t => { theme = t || {}; seen.clear(); }, st: { famOf: n => { if (!seen.has(n)) seen.set(n, family(n?.[0] === '@' ? theme[n.slice(1)] || 'Calibri' : n || 'Arial')); return seen.get(n); } } }; return w;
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
  const fn = kid(rPr, W, 'rFonts'), th = fn && attr(fn, W, 'asciiTheme'), nm = fn && attr(fn, W, 'ascii');
  if (th) o.font = /^major/.test(th) ? '@major' : '@minor'; else if (nm) o.font = nm;
  const c = kid(rPr, W, 'color') && attr(kid(rPr, W, 'color'), W, 'val'); if (c) o.color = hexOk(c) ? c : null;
  const va = kid(rPr, W, 'vertAlign') && attr(kid(rPr, W, 'vertAlign'), W, 'val'); if (va) o.va = va === 'superscript' ? 1 : va === 'subscript' ? -1 : 0;
  const hl = kid(rPr, W, 'highlight') && attr(kid(rPr, W, 'highlight'), W, 'val'), sh = kid(rPr, W, 'shd') && attr(kid(rPr, W, 'shd'), W, 'fill');
  if (hl) o.bg = HILITE[hl] || null; else if (sh) o.bg = hexOk(sh) && !/^f{6}$/i.test(sh) ? sh : null;
  return o;
}
const cellFill = tcPr => { const v = tcPr && attr(kid(tcPr, W, 'shd'), W, 'fill'); return hexOk(v) ? v : undefined; };
/** The parts of a table style we draw: lines, cell color, and the looks of special rows and columns. */
function tableStyle(s) {
  if (attr(s, W, 'type') !== 'table') return {};
  const tp = kid(s, W, 'tblPr'), b = tp && kid(tp, W, 'tblBorders'), cond = {};
  for (const c of kids(s, W, 'tblStylePr')) cond[attr(c, W, 'type')] = { fill: cellFill(kid(c, W, 'tcPr')), r: rprOf(kid(c, W, 'rPr')) };
  return { lines: b ? [...b.children].some(x => !/^(nil|none)$/.test(attr(x, W, 'val') || '')) : undefined, fill: cellFill(kid(s, W, 'tcPr')), cond };
}
/** Which built-in font family stands in for a font name, and how tall its single line is. */
export function family(name) {
  const n = name || '';
  const fam = /calibri|carlito/i.test(n) ? 'cal' : /cambria(?! math)|caladea/i.test(n) ? 'cam' : /georgia|gelasio/i.test(n) ? 'geo' : /courier|consolas|mono|menlo|monaco|lucida console|typewriter/i.test(n) ? 'm' : /sans/i.test(n) ? '' :
    /times|serif|georgia|garamond|cambria|antiqua|bookman|palatino|century(?! gothic)|constantia|baskerville|caslon|didot|bodoni|minion|roman|rockwell|sylfaen|perpetua|goudy|cochin|charter|literata|merriweather|lora/i.test(n) ? 's' : '';
  const nat = /calibri|carlito/i.test(n) ? 1.22 : /aptos/i.test(n) ? 1.28 : /cambria/i.test(n) ? 1.17 : /georgia/i.test(n) ? 1.14 : /garamond/i.test(n) ? 1.125 : fam === 'm' ? 1.133 : 1.15;
  return { fam, nat };
}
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
export function lineH(w, sp, size, nat = 1.15) {
  if (sp.old) return size * 1.35;
  const single = size * nat;
  if (!sp.line) return single;
  return sp.rule === 'auto' ? single * sp.line / 240 : sp.rule === 'exact' ? sp.line / 20 : Math.max(single, sp.line / 20);
}
/** How far below the top of its line the letters sit. */
const baseAt = (sp, size, h) => sp.rule === 'exact' ? Math.min(size * 0.92, h * 0.8) : size * 0.92;

const roman = n => { let o = ''; for (const [v, t] of [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]) while (n >= v) { o += t; n -= v; } return o; };
const letters = n => n < 1 ? '' : String.fromCharCode(97 + (n - 1) % 26).repeat(Math.floor((n - 1) / 26) + 1);   // …y, z, aa, bb like Word
const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' '), TENS = '  twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const words = n => n > 999 || n < 0 ? String(n) : n < 20 ? ONES[n] : n < 100 ? TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '') : ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' ' + words(n % 100) : '');
const wordsTh = n => { const t = words(n), m = /[a-z]+$/.exec(t); if (!m) return t; const x = m[0]; return t.slice(0, -x.length) + ({ one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' }[x] || (x.endsWith('y') ? x.slice(0, -1) + 'ieth' : x + 'th')); };
const cap1 = t => t[0].toUpperCase() + t.slice(1);
function numText(n, fmt) {
  switch (fmt) {
    case 'lowerLetter': return letters(n);
    case 'upperLetter': return letters(n).toUpperCase();
    case 'lowerRoman': return roman(n);
    case 'upperRoman': return roman(n).toUpperCase();
    case 'decimalZero': return String(n).padStart(2, '0');
    case 'ordinal': return n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
    case 'cardinalText': return cap1(words(n));
    case 'ordinalText': return cap1(wordsTh(n));
    case 'numberInDash': return `- ${n} -`;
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
  const f = zip.file('word/styles.xml'), map = {}, done = {}; let base = {}, def = null, sp = {};
  if (f) {
    const root = xml(await f.async('string')).documentElement;
    const dd = kid(root, W, 'docDefaults'), rd = dd && kid(dd, W, 'rPrDefault'); base = rprOf(rd && kid(rd, W, 'rPr'));
    const pd = dd && kid(dd, W, 'pPrDefault'); sp = spOf(pd && kid(pd, W, 'pPr'));
    for (const s of kids(root, W, 'style')) {
      const id = attr(s, W, 'styleId'), pPr = kid(s, W, 'pPr'); map[id] = s;
      if (attr(s, W, 'type') === 'paragraph' && /^(1|true)$/.test(attr(s, W, 'default') || '')) def = id;
      done[id] = null; map[id] = { r: rprOf(kid(s, W, 'rPr')), num: numPrOf(pPr), ind: indOf(pPr), sp: spOf(pPr), keep: on(pPr && kid(pPr, W, 'keepNext')), whole: on(pPr && kid(pPr, W, 'keepLines')), lone: on(pPr && kid(pPr, W, 'widowControl')), ...tableStyle(s), jc: pPr && attr(kid(pPr, W, 'jc'), W, 'val'), tabs: tabsOf(pPr), up: attr(kid(s, W, 'basedOn'), W, 'val'), name: attr(kid(s, W, 'name'), W, 'val') || '' };
    }
  }
  const get = (id, depth = 0) => {
    if (!id || !map[id] || depth > 12) return { r: {}, name: '' };
    if (done[id]) return done[id];
    const s = map[id], up = get(s.up, depth + 1);
    return (done[id] = { r: { ...up.r, ...s.r }, jc: s.jc || up.jc, tabs: s.tabs || up.tabs, num: s.num || up.num, ind: { ...up.ind, ...s.ind }, sp: { ...up.sp, ...s.sp }, keep: s.keep ?? up.keep, whole: s.whole ?? up.whole, lone: s.lone ?? up.lone, lines: s.lines ?? up.lines, fill: s.fill ?? up.fill, cond: s.cond || up.cond ? { ...up.cond, ...s.cond } : undefined, numHere: s.num ? id : up.numHere, name: s.name, found: true });
  };
  const th = zip.file('word/theme/theme1.xml'), theme = {};
  if (th) { const t = xml(await th.async('string')); for (const k of ['minor', 'major']) { const m = t.getElementsByTagNameNS(A, k + 'Font')[0]; theme['@' + k] = m && kid(m, A, 'latin')?.getAttribute('typeface'); } }
  const fams = new Map(), famOf = name => { if (!fams.has(name)) fams.set(name, family(name?.[0] === '@' ? theme[name] || (theme['@minor'] ?? 'Calibri') : name || (f ? 'Times New Roman' : 'Arial'))); return fams.get(name); };
  return { base, def, get, sp, famOf, some: !!f };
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
  let sample = ''; for (const f of zip.file(/^word\/(document|header\d*|footer\d*|numbering|styles|fontTable|theme\/theme1|charts\/chart\d*|diagrams\/drawing\d*)\.xml$/)) sample += await f.async('string');
  await lettersFor(w.doc, w.f, sample);
  await w.letters(sample + (/<w:sym /.test(sample) ? Object.values(SYM).join('') : ''));
  w.zip = zip; w.theme = await readTheme(zip, 'word/theme/theme1.xml'); w.rels = await relsOf(zip, 'word/document.xml'); w.zones = []; w.rl = rl;
  w.st = await wordStyles(zip); w.nums = await wordNumbers(zip, w.st);
  const body = dom.getElementsByTagNameNS(W, 'body')[0];
  const hf = await headersFooters(w, zip, rl, body);
  const els = [...blocks(body)], starts = [0]; let sec = 0;  // starts = first page of each section
  // columns: "next page" first means the next column
  const column = c => { const s = hf.sections[sec], k = s.cols[c]; w.ci = c; w.m = k.x; w.mr = w.size[0] - k.x - k.w; w.bottom = w.limit && c < s.cols.length - 1 ? Math.max(w.limit, s.bottom) : s.bottom; };
  const begin = i => { sec = i; hf.use(i); w.sheetBottom = w.bottom; w.limit = 0; column(0); };
  w.hard = () => { w.limit = 0; column(0); Writer.prototype.newPage.call(w); w.colTop = w.low = w.y; };
  w.newPage = () => { w.low = Math.min(w.low, w.y); if (w.ci < hf.sections[sec].cols.length - 1) { column(w.ci + 1); w.y = w.colTop; } else w.hard(); };
  /** Measures blocks without drawing: total height, and the height of the start of the last one. */
  const dry = async list => {
    const keep = [w.page, w.y, w.last, w.need, w.newPage, w.hard, w.bottom, w.colTop], back = w.nums.save(); let total = 0, first = 0;
    w.page = new Proxy({}, { get: () => () => {} }); w.need = w.newPage = w.hard = () => {}; w.y = w.colTop = 1e6; w.bottom = 0;
    for (const el of list) { const y = w.y; w.marks = []; if (el.localName === 'tbl') await wordTable(w, zip, rl, el); else await wordPara(w, zip, rl, el); total = 1e6 - w.y; first = y - (w.marks[Math.min(el.localName === 'tbl' ? 0 : 1, w.marks.length - 1)] ?? w.y); }
    const lastH = total; w.marks = null; [w.page, w.y, w.last, w.need, w.newPage, w.hard, w.bottom, w.colTop] = keep; back();
    return { total: lastH, first };
  };
  const ends = el => { const pr = kid(el, W, 'pPr'); return !!(el.localName === 'p' && pr && kid(pr, W, 'sectPr')); };
  const keeps = el => { if (!el || el.localName !== 'p') return false; const pr = kid(el, W, 'pPr'); return (on(pr && kid(pr, W, 'keepNext')) ?? w.st.get(attr(kid(pr || el, W, 'pStyle'), W, 'val') || w.st.def).keep) === true; };
  const joined = i => hf.sections[i]?.type === 'continuous' && String(hf.sections[i].size) === String(hf.sections[i - 1].size);   // new paper size always means a new page
  const level = async from => {                            // short columns that end mid-page are made even
    const n = hf.sections[sec].cols.length; if (n < 2 || !joined(sec + 1)) return;
    let to = from; while (to < els.length && !ends(els[to])) to++;
    const { total } = await dry(els.slice(from, to + 1)), each = total / n;
    if (each + 20 < w.y - w.bottom) { w.limit = w.y - each - 12; column(0); }
  };
  begin(0); w.page.setSize(...w.size); w.y = w.colTop = w.low = w.size[1] - w.top; await level(0);
  for (const [i, el] of els.entries()) {
    if (keeps(el) && !(i && keeps(els[i - 1]) && !ends(els[i - 1])) && w.y < w.colTop - 1) {   // a heading stays with the text under it
      let to = i; while (to < els.length - 1 && to - i < 12 && keeps(els[to]) && !ends(els[to])) to++;
      if (to > i) { const most = w.colTop - w.bottom, head = (await dry(els.slice(i, to))).total, both = await dry(els.slice(i, to + 1)), need = Math.min(both.total, head + both.first); if (need > w.y - w.bottom && need <= most) w.newPage(); }
    }
    if (el.localName === 'tbl') { w.last = null; passBy(w, true); await wordTable(w, zip, rl, el); continue; }
    await wordPara(w, zip, rl, el);
    if (ends(el) && hf.sections[sec + 1]) {
      const cont = joined(sec + 1); w.low = Math.min(w.low, w.y);
      begin(sec + 1); if (cont) { w.y = w.colTop = w.low; } else w.hard();
      starts.push(w.doc.getPageCount() - (cont ? 0 : 1)); w.last = null;
      await level(i + 1);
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
  const ce = s && kid(s, W, 'cols'), own = ce && attr(ce, W, 'equalWidth') === '0' ? kids(ce, W, 'col').map(c => [num(c, 'w') || 0, num(c, 'space') || 0]) : [], wide = size[0] - l - r;
  let count = own.length || Math.max(1, Math.min(12, +(ce && attr(ce, W, 'num')) || 1)); const space = Math.min(num(ce, 'space') ?? 36, wide / count / 2);
  const cols = []; let x = l;
  for (let i = 0; i < count; i++) { const cw = own.length ? own[i][0] : (wide - space * (count - 1)) / count; cols.push({ x, w: cw }); x += cw + (own.length ? own[i][1] : space); }
  if (cols.some(c => c.w < 24) || x - (own.length ? own[count - 1][1] : space) > size[0] - r + 3) cols.splice(0, 99, { x: l, w: wide });
  return { cols, size, l, r, t, b, hd: Math.max(0, num(mar, 'header') ?? 28), ft: Math.max(0, num(mar, 'footer') ?? 28) };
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
    sections.push({ ...paperOf(s), refs, title: on(kid(s, W, 'titlePg')) === true, type: attr(kid(s, W, 'type'), W, 'val'), start: start === null ? null : +start, fmt: attr(kid(s, W, 'pgNumType'), W, 'fmt') });
    prev = refs;
  }
  const render = async (part, page, y, fields) => {        // borrows the normal paragraph/table drawing
    const keep = [w.page, w.y, w.last, w.need, w.newPage], back = w.nums.save(); let ink = false;
    w.page = page || new Proxy({}, { get: () => () => { ink = true; } });
    w.y = y; w.last = null; w.hf = fields; w.hfRels = part.rels; w.need = w.newPage = () => {};
    try { for (const el of blocks(part.root)) { if (el.localName === 'tbl') await wordTable(w, zip, part.rl, el); else await wordPara(w, zip, part.rl, el); } }
    finally { w.hf = null; back(); }
    const h = y - w.y; [w.page, w.y, w.last, w.need, w.newPage] = keep; return ink ? h : 0;
  };
  if (!sections.length) sections.push({ ...paperOf(null), refs: {}, title: false, start: null });
  const use = i => { const s = sections[i]; w.size = s.size; w.m = s.l; w.mr = s.r; w.top = s.top; w.bottom = s.bottom; };
  for (const [n, s] of sections.entries()) { s.top = s.t; s.bottom = s.b; s.high = {}; use(n); for (const [key, target] of Object.entries(s.refs)) {
    if (!target) continue;
    const path = resolve('word', target), f = zip.file(path); if (!f) continue;
    const part = parts[target] ||= { root: xml(await f.async('string')).documentElement, rl: await rels(zip, path.replace(/([^/]+)$/, '_rels/$1.rels')), rels: await relsOf(zip, path) };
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
        const target = s.refs[kind + ':' + which], part = parts[target], h = s.high[target]; if (!part || !h) continue; pages[i].contentStream = undefined;
        await render(part, pages[i], kind === 'header' ? w.size[1] - s.hd : s.ft + h, { page: numText(num, s.fmt), pages: pages.length });
        const c = pages[i].node.Contents(); if (pages[i].contentStream && c?.size?.() > 1) { const last = c.get(c.size() - 1); c.remove(c.size() - 1); c.insert(0, last); }   // headers and watermarks lie behind the page's own words
      }
    }
  };
  return { sections, use, draw };
}

function paraInfo(w, p, cell) {
  const pPr = kid(p, W, 'pPr');
  const id = attr(kid(pPr || p, W, 'pStyle'), W, 'val') || '', st = w.st.get(id || w.st.def);
  const style = id.toLowerCase();
  const jc = attr(kid(pPr || p, W, 'jc'), W, 'val') || st.jc;
  const own = numPrOf(pPr), num = own?.id != null ? own : st.num ? { id: st.num.id, lvl: own?.lvl ?? st.num.lvl ?? w.nums.levelFor(st.num.id, st.numHere) } : own;
  const item = num?.id != null && num.id !== '0' ? w.nums.next(num.id, num.lvl || 0) : null;
  const plain = !item && ((num && num.id !== '0') || (!num && !st.found && /list|bullet/.test(style)));   // list we can't look up: use a dot
  const ind = item ? (own?.id != null ? { ...st.ind, ...item.ind, ...indOf(pPr) } : { ...item.ind, ...st.ind, ...indOf(pPr) })
    : plain ? { left: 25 + (num?.lvl || 0) * 18, first: -11 } : { ...st.ind, ...indOf(pPr) };
  const bidi = on(pPr && kid(pPr, W, 'bidi')) === true, side = (jc === 'right' || jc === 'end') !== bidi ? 'right' : 'left';   // right-to-left paragraphs flip sides
  const align = jc === 'center' ? 'center' : side;
  const h = /^(title)$/.test(style) ? 24 : /heading1|^1$/.test(style) ? 18 : /heading2/.test(style) ? 15 : /heading[3-9]|subtitle/.test(style) ? 13 : 0;
  const look = { size: w.st.some ? 10 : 11, ...w.st.base, ...cell?.r, ...st.r };
  if (h && !st.r.size) look.size = h;                      // heading with no size of its own
  if (h && st.r.b === undefined && !st.r.size) look.b = true;
  const mark = item?.t || (plain ? '•' : '');
  const label = mark ? { ...look, ...rprOf(pPr && kid(pPr, W, 'rPr')), ...(item?.r || {}), u: false, s: false, va: 0, bg: null, hide: false, t: mark } : null;
  // files with no style sheet keep a simple, readable spacing
  const sp = w.st.some ? { before: 0, after: 0, ...w.st.sp, ...cell?.sp, ...st.sp, ...spOf(pPr) } : { old: true, before: h ? 4 : 0, after: cell ? 0 : h ? 8 : 6, ...spOf(pPr) };
  if (sp.line) sp.old = false;
  const own1 = n => on(pPr && kid(pPr, W, n));
  return { id: id || w.st.def, whole: own1('keepLines') ?? st.whole ?? false, lone: own1('widowControl') ?? st.lone ?? true, sp, mark: { ...look, ...rprOf(pPr && kid(pPr, W, 'rPr')) }, align, label, ind, h, look, tabs: tabsOf(pPr) || st.tabs, before: on(pPr && kid(pPr, W, 'pageBreakBefore')) === true };
}

/** Common Word symbols (Wingdings and Symbol fonts) as normal letters. */
const SYM = { FEw: '\u2611', A8w: '\u2610', '6Fw': '\u2610', '71w': '\u2751', FDw: '\u2612', '78w': '\u2612', FCw: '\u2713', FBw: '\u2717', D8w: '\u27A2', E0w: '\u2192', DFw: '\u2190', '4Aw': '\u263A', A7w: '\u25AA', '6Cw': '\u25CF', '6Ew': '\u25A0', B7s: '\u2022', AEs: '\u2192', ACs: '\u2190', B0s: '\u00B0', B1s: '\u00B1', A3s: '\u2264', B3s: '\u2265', B9s: '\u2260', B4s: '\u00D7', B8s: '\u00F7', D6s: '\u221A', A5s: '\u221E', '61s': '\u03B1', '62s': '\u03B2', '67s': '\u03B3', '64s': '\u03B4', '44s': '\u0394', '6Ds': '\u03BC', '70s': '\u03C0', '71s': '\u03B8', '73s': '\u03C3', '53s': '\u03A3', '57s': '\u03A9', '77s': '\u03C9', D2s: '\u00AE', D3s: '\u00A9', D4s: '\u2122' };
/** Every piece of text in a paragraph with its own look. {pb:true} marks a page break, {tab:true} a tab. */
function runsOf(w, p, look) {
  const out = [], push = (t, o) => { if (t && !o.hide) out.push({ ...o, t: o.caps ? t.toUpperCase() : t }); };
  let fld = null;                                          // page-number field being read
  const value = code => { const m = /^\s*(PAGE|NUMPAGES|SECTIONPAGES)\b/i.exec(code); return m && w.hf ? String(m[1].toUpperCase() === 'PAGE' ? w.hf.page : w.hf.pages) : null; };
  for (const r of all(p, W, 'r')) {
    let up = r.parentNode, simple = null, skip = false;
    for (; up && up !== p; up = up.parentNode) { if (up.localName === 'Fallback' || up.localName === 'txbxContent') skip = true; if (up.localName === 'fldSimple') simple = up; }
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
      else if (k === 'sym') push(SYM[(attr(n, W, 'char') || '').toUpperCase().replace(/^F0/, '').padStart(2, '0') + (/wingdings/i.test(attr(n, W, 'font') || '') ? 'w' : 's')] || '', o);
      else if (k === 'cr') push('\n', o);
      else if (k === 'br') { if (/^(page|column)$/.test(attr(n, W, 'type') || '')) out.push({ pb: attr(n, W, 'type') }); else push('\n', o); }
    }
  }
  return out;
}

const fontOf = (w, s) => w.f[w.st.famOf(s.font).fam + (s.b ? (s.i ? 'boldital' : 'bold') : s.i ? 'ital' : 'reg')];
const drawSize = s => Math.max(4, Math.min(s.size || 11, 400)) * (s.va ? 0.65 : 1);
/** Width of text the way it is drawn (letter by letter, no kerning), so mixed pieces line up. */
function textW(w, font, t, size) {
  w.cw ||= new Map(); let m = w.cw.get(font); if (!m) w.cw.set(font, m = new Map());
  if (font.pic) return font.widthOfTextAtSize(t, size);
  let sum = 0;
  for (const ch of t) { let v = m.get(ch); if (v === undefined) m.set(ch, v = font.widthOfTextAtSize(ch, 1000) / 1000); sum += v; }
  return sum * size;
}

/** Where a paragraph starts: list number or first-line indent, then the text. Gives {left, hang, right, segs}. */
function startOf(w, info, segs, maxW) {
  const cap = maxW * 0.6, L = Math.max(0, Math.min(info.ind.left || 0, cap)), right = Math.max(0, Math.min(info.ind.right || 0, maxW * 0.3));
  const first = Math.max(-L, Math.min(info.ind.first || 0, cap)), left = L + Math.min(0, first), hang = L - left;
  if (info.label) {
    const t = info.label.caps ? info.label.t.toUpperCase() : info.label.t, f = w.L.runs(fontOf(w, info.label), t)[0]?.f || fontOf(w, info.label), need = textW(w, f, t, drawSize(info.label)) + 5;
    const at = Math.max(0, first);
    return { left: left + at, right, hang: at ? -at : hang || 0, segs: [{ ...info.label, t, lf: f, label: true, min: Math.max(hang, need) }, ...segs] };
  }
  return { left, right, hang, segs: first > 0 ? [{ ...info.look, u: false, s: false, bg: null, t: '', label: true, min: first }, ...segs] : segs };
}

/** Splits styled text into lines that fit. A word can change style halfway without being broken apart. */
export function richLines(w, segs, maxW, hang = 0) {
  const lines = []; let line = [], x = 0, word = [], ww = 0;
  const lineSize = l => Math.max(0, ...l.map(s => Math.max(4, Math.min(s.size || 11, 400))));
  const endLine = last => {
    while (line.length && !line[line.length - 1].t.trim() && !line[line.length - 1].label) line.pop();
    const out = [];                                        // join neighbours with the same look, so text stays searchable
    for (const [i, s] of line.entries()) {
      const q = out[out.length - 1], after = line[i + 1];
      const gap = q?.f.pic && RTL.test(q.t) && !s.t.trim() && after?.f.pic && RTL.test(after.t);   // spaces inside a right-to-left phrase
      if (q && (q.k === s.k || gap)) { q.t += s.t; q.w += s.w; } else out.push({ ...s });
    }
    lines.push({ segs: out, w: out.reduce((a, s) => a + s.w, 0), size: lineSize(line) || Math.max(4, Math.min(last?.size || 11, 400)), nat: Math.max(...(line.length ? line : [last || {}]).map(s => w.st.famOf(s.font).nat)), x: lines.length ? hang : 0 });
    line = []; x = 0;
  };
  const room = () => (typeof maxW === 'function' ? maxW(lines.length) : maxW) - (lines.length ? hang : 0);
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
    if (s.label) { const f = s.lf || fontOf(w, s); line.push({ ...s, f, k: 'label', w: s.min }); x += s.min; continue; }
    const f = fontOf(w, s), k = [s.b, s.i, s.u, s.s, s.size, s.color, s.bg, s.va, w.st.famOf(s.font).fam].join('|');
    for (const piece of s.t.split(/(\n| +)/)) {
      if (!piece) continue;
      if (piece === '\n') { endWord(); endLine(s); continue; }
      if (piece[0] === ' ') { endWord(); if (x || !lines.length) { const sw = textW(w, f, piece, drawSize(s)); line.push({ ...s, t: piece, f, k, w: sw }); x += sw; } continue; }
      for (const r of w.L.runs(f, piece)) {
        const each = r.f.pic && CJK.test(r.t) ? [...r.t] : [r.t];   // Chinese and Japanese may break between any two letters
        for (const t of each) { const q = { ...s, t, f: r.f, k: r.f === f ? k : k + r.f.name, w: textW(w, r.f, t, drawSize(s)) }; if (each.length > 1) endWord(); word.push(q); ww += q.w; if (each.length > 1) endWord(); }
      }
    }
  }
  endWord(); if (line.length || !lines.length) endLine(segs[segs.length - 1]);
  return lines;
}

/** Draws one laid-out line with its baseline at y. */
export function drawLine(w, line, x, y, shade) {
  const ink = PDFLib.rgb(0, 0, 0);
  for (const s of line.segs) {
    if (!s.t) { x += s.w; continue; }
    const size = drawSize(s), by = y + (s.va > 0 ? s.size * 0.33 : s.va < 0 ? -s.size * 0.12 : 0);
    const back = s.bg || shade;
    const color = w.exact ? (hexOk(s.color) ? rgbHex(s.color) : ink) : hexOk(s.color) && !(light(s.color) && !(back && !light(back))) ? rgbHex(s.color) : back && !light(back) ? PDFLib.rgb(1, 1, 1) : ink;   // never pale text on white
    if (s.bg) w.page.drawRectangle({ x, y: by - size * 0.22, width: s.w, height: size * 1.15, color: rgbHex(s.bg) });
    if (!s.f.pic) w.page.drawText(s.t, { x, y: by, size, font: s.f, color });
    else if (w.page.stub) w.page.drawImage(); else w.L.pic(w.page, s.t, { x, y: by, w: s.w, size, f: s.f, color });
    const rule = dy => w.page.drawLine({ start: { x, y: by + dy }, end: { x: x + s.w, y: by + dy }, thickness: Math.max(0.5, size * 0.055), color });
    if (s.u) rule(-size * 0.13);
    if (s.s) rule(size * 0.27);
    x += s.w;
  }
}
const shift = (align, room) => align === 'center' ? room / 2 : align === 'right' ? room : 0;

/** The pictures in a paragraph, sized to fit maxW × maxH. Each file is stored once, even when used on every page. */
async function picsOf(w, zip, rl, p, maxW, maxH, cell = true) {
  const out = []; w.pics ||= new Map();
  for (const blip of all(p, A, 'blip')) {
    let box = blip.parentNode, skip = false;
    while (box && box !== p && !/^(inline|anchor)$/.test(box.localName)) { if (box.localName === 'Fallback') skip = true; box = box.parentNode; }
    for (let q = blip.parentNode; q && q !== p; q = q.parentNode) if (q.localName === 'txbxContent' || (!cell && /^(anchor|wgp|wsp)$/.test(q.localName))) skip = true;   // those are drawn in their own place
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

/* ----- text boxes, shapes, charts and pictures that sit in their own place ----- */

const own = (p, re) => [...p.getElementsByTagNameNS('*', 'drawing'), ...p.getElementsByTagNameNS(W, 'pict')].filter(d => { for (let q = d.parentNode; q && q !== p; q = q.parentNode) if (q.localName === 'Fallback' || q.localName === 'txbxContent') return false; return true; });
/** Moves below boxes that leave no room beside them. */
function passBy(w, all = false) {
  if (w.hf || w.page.stub) return; for (const z of [...(w.zones || [])].sort((a, b) => b.y0 - a.y0)) if (z.page === w.page && w.y <= z.y0 + 11 && w.y > z.y1 && (z.wide || (all && z.x1 > w.m && z.x0 < w.m + w.width))) w.y = z.y1;
}
/** How much room a box takes away on the left and right of a line. */
function besideAt(w, y, h) {
  let l = 0, r = 0; const a = w.m, b = w.m + w.width;
  for (const z of w.zones || []) { if (z.page !== w.page || z.wide || z.y1 >= y || z.y0 <= y - h || z.x1 <= a || z.x0 >= b) continue; if (z.x0 - a > b - z.x1) r = Math.max(r, b - z.x0); else l = Math.max(l, z.x1 - a); }
  return { l, r };
}
/** Draws the floating things tied to a paragraph, and puts inline charts and shapes in the text. Gives how many were inline. */
async function drawFloats(w, p, align) {
  let inline = 0; if (w.page.stub) { for (const d of own(p)) { const i = sub(d, 'inline'); if (i && !sub(i, 'graphic', 'graphicData', 'pic')) { w.y -= +(sub(i, 'extent')?.getAttribute('cy') || 0) / EMU; inline++; } else if (w.hf) w.page.mark(); } return inline; }
  const list = own(p); if (!list.length) return 0;
  const pen = new Pen(w.doc, w.page, w.size[1]), map = {}, d = new Drawing({ doc: w.doc, zip: w.zip, w: { ...w, exact: true, page: w.page }, pen, theme: w.theme, map, rels: w.hf ? w.hfRels || w.rels : w.rels, pics: w.pics2 ||= new Map(), wordText: (el, b, o) => boxText(w, el, b, o) });
  for (const g of list) {
    const a = sub(g, 'anchor'), i = sub(g, 'inline'), node = a || i;
    if (!node) { await oldBox(w, g, d); continue; }
    const data = sub(node, 'graphic', 'graphicData'), what = data?.firstElementChild, ext = sub(node, 'extent'); if (!what || (i && what.localName === 'pic')) continue;
    const b = { x: w.m, y: w.size[1] - w.y, w: +ext.getAttribute('cx') / EMU, h: +ext.getAttribute('cy') / EMU };
    if (i) { if (!w.hf) { const k = Math.min(1, w.width / b.w); b.w *= k; b.h *= k; w.need(b.h); pen.page = w.page; pen.gs = null; } b.x = w.m + shift(align, w.width - b.w); b.y = w.size[1] - w.y; w.y -= b.h; inline++; }
    else {
      const num = (e, k) => +(e?.getAttribute(k) || 0) / EMU, side = (e, horiz) => {
        const from = e?.getAttribute('relativeFrom') || '', page = horiz ? w.size[0] : w.size[1], lo = horiz ? w.m : w.top ?? w.m, hi = horiz ? w.mr ?? w.m : w.sheetBottom ?? w.bottom ?? w.m, len = horiz ? b.w : b.h, off = sub(e, 'posOffset'), al = sub(e, 'align')?.textContent.trim(), pct = [...(e?.children || [])].find(c => /^pctPos/.test(c.localName));
        const [s, z] = from === 'page' ? [0, page] : /^(left|inside|top)Margin$/.test(from) ? [0, lo] : /^(right|outside|bottom)Margin$/.test(from) ? [page - hi, page] : horiz || from === 'margin' ? [lo, page - hi] : [w.size[1] - w.y, w.size[1] - w.y + len];
        if (pct) return s + (z - s) * (+pct.textContent || 0) / 100000; if (al) return al === 'center' ? (s + z - len) / 2 : /right|bottom|outside/.test(al) ? z - len : s; return s + (+(off?.textContent || 0)) / EMU;
      };
      b.x = side(sub(node, 'positionH'), true); b.y = side(sub(node, 'positionV'), false); if (!w.hf) b.y = Math.max(0, Math.min(w.size[1] - 10, b.y));
      const wrap = [...node.children].find(c => /^wrap/.test(c.localName))?.localName, top = w.size[1] - b.y;
      if (!w.hf && wrap && wrap !== 'wrapNone') { const x0 = b.x - num(node, 'distL'), x1 = b.x + b.w + num(node, 'distR'), lr = Math.max(x0 - w.m, w.m + w.width - x1); w.zones.push({ page: w.page, x0, x1, y0: top + num(node, 'distT'), y1: top - b.h - num(node, 'distB'), wide: wrap === 'wrapTopAndBottom' || lr < 72 }); }
    }
    const k = what.localName, xf = sub(what, 'spPr', 'xfrm') || sub(what, 'grpSpPr', 'xfrm'), q = { ...b, turn: +(xf?.getAttribute('rot') || 0) / 60000, fh: xf?.getAttribute('flipH') === '1', fv: xf?.getAttribute('flipV') === '1' };
    try { if (k === 'wsp') await d.shape(what, null, q); else if (k === 'wgp') await d.group(what, null, () => false, q); else if (k === 'pic') await d.pic(what, null, q); else if (k === 'wpc') await d.tree(what, { x: b.x, y: b.y, kx: 1 / EMU, ky: 1 / EMU }); else await d.frame({ children: [data] }, null, b); } catch (e) { console.warn('drawing skipped', e); }
  }
  return inline;
}
/** Paragraphs and tables inside a text box, laid out like a tiny page. */
async function boxText(w, el, b, { anchor = 't', back = null } = {}) {
  const keep = { page: w.page, y: w.y, m: w.m, mr: w.mr, last: w.last, need: w.need, newPage: w.newPage, hard: w.hard, bottom: w.bottom, colTop: w.colTop, marks: w.marks, zones: w.zones, shade: w.shade }, list = [...blocks(el)];
  const run = async (y, dry) => { w.last = null; w.marks = null; w.y = w.colTop = y; w.bottom = -1e6; w.m = b.x; w.mr = w.size[0] - b.x - b.w; w.need = w.newPage = w.hard = () => {}; w.zones = []; w.shade = back; if (dry) w.page = new Proxy({}, { get: () => () => {} }); for (const n of list) { if (n.localName === 'tbl') await wordTable(w, w.zip, w.rl, n); else await wordPara(w, w.zip, w.rl, n); } const h = y - w.y; w.page = keep.page; return h; };
  try { const top = w.size[1] - b.y; let start = top; if (anchor !== 't') { const back2 = w.nums.save(), h = await run(top, true); back2(); start = anchor === 'ctr' ? top - (b.h - h) / 2 : top - (b.h - h); } await run(start, false); } finally { Object.assign(w, keep); }
}
/** Text boxes from old Word versions (VML). */
async function oldBox(w, g, d) {
  for (const s of g.getElementsByTagNameNS('urn:schemas-microsoft-com:vml', '*')) {
    if (!/^(shape|rect|roundrect|oval)$/.test(s.localName)) continue; const st = Object.fromEntries((s.getAttribute('style') || '').split(';').map(v => v.split(':').map(t => t.trim()))), pt = v => (v ? parseFloat(v) * (/in$/.test(v) ? 72 : /mm$/.test(v) ? 2.835 : /cm$/.test(v) ? 28.35 : /px$/.test(v) ? .75 : 1) : 0), t = s.getElementsByTagNameNS(W, 'txbxContent')[0], wd = pt(st.width), hg = pt(st.height), tp = s.getElementsByTagNameNS('urn:schemas-microsoft-com:vml', 'textpath')[0]?.getAttribute('string');
    if (tp && wd && hg) {   // a watermark like DRAFT
      const f = w.f.reg, size = Math.min(hg * .95, wd / f.widthOfTextAtSize(tp, 1)), tw = f.widthOfTextAtSize(tp, size), a = -(+st.rotation || 0) * Math.PI / 180, cx = w.size[0] / 2, cy = (w.size[1] - w.top + w.bottom) / 2, c = /^#?([0-9a-f]{6})/i.exec(s.getAttribute('fillcolor') || '')?.[1] || 'C0C0C0';
      w.page.drawText(tp, { x: cx - Math.cos(a) * tw / 2 + Math.sin(a) * size * .35, y: cy - Math.sin(a) * tw / 2 - Math.cos(a) * size * .35, size, font: f, color: rgbHex(c), opacity: .5, rotate: PDFLib.radians(a) }); continue;
    }
    if (!t || !wd || !hg) continue;
    const abs = st.position === 'absolute', b = { x: w.m + (abs ? pt(st['margin-left']) : 0), y: w.size[1] - w.y + (abs ? pt(st['margin-top']) : 0), w: wd, h: hg }, hex = c => /^#?([0-9a-f]{6})/i.exec(c || '')?.[1] || ({ white: 'FFFFFF', black: '000000', yellow: 'FFFF00', red: 'FF0000' })[c?.split(' ')[0]], fill = s.getAttribute('filled') !== 'f' && hex(s.getAttribute('fillcolor')), line = s.getAttribute('stroked') !== 'f';
    d.pen.shape([['M', b.x, b.y], ['L', b.x + b.w, b.y], ['L', b.x + b.w, b.y + b.h], ['L', b.x, b.y + b.h], ['Z']], { fill: fill ? { hex: fill } : null, line: line ? { hex: hex(s.getAttribute('strokecolor')) || '000000', w: pt(s.getAttribute('strokeweight')) || .75 } : null }); await boxText(w, t, { x: b.x + 7.2, y: b.y + 3.6, w: b.w - 14.4, h: b.h - 7.2 }, { back: fill || null });
    if (!abs) w.y -= hg;
  }
}

async function wordPara(w, zip, rl, p) {
  const info = paraInfo(w, p), { align, sp, look } = info;
  const segs = runsOf(w, p, look);
  const jump = kind => kind === 'column' ? w.newPage() : (w.hard || w.newPage).call(w), how = []; let broke = false;
  if (info.before && !w.hf) jump('page');
  const parts = [[]];
  for (const s of segs) { if (s.pb) { if (!w.hf) { parts.push([]); how.push(s.pb); } } else parts[parts.length - 1].push(s); }
  while (parts.length > 1 && !parts[0].some(s => s.t.trim())) { parts.shift(); jump(how.shift()); broke = true; }   // break before the text
  // space above; "no space between same style" removes the gap on both sides
  const near = w.last && w.last.id === info.id && w.last.page === w.page;
  if (near && w.last.ctx) w.y += w.last.after;
  w.y -= near && sp.ctx ? 0 : sp.before;
  passBy(w);   // text goes under a box that takes the whole width
  // pictures in this paragraph
  const found = await picsOf(w, zip, rl, p, w.width, w.hf ? 110 : w.size[1] - (w.top ?? w.m) - (w.bottom ?? w.m) - 6, false), pics = found.length + await drawFloats(w, p, align); passBy(w);
  for (const { img, iw, ih } of found) {
    w.need(ih); w.y -= ih;
    w.page.drawImage(img, { x: w.m + shift(align, w.width - iw), y: w.y, width: iw, height: ih }); w.y -= 2;
  }
  for (const [n, part] of parts.entries()) {
    if (n) jump(how[n - 1]);
    if (!part.some(s => s.t.trim()) && !(info.label && !n && !pics)) { if (broke && parts.length === 1 && !pics) return; if (!pics && parts.length === 1) { const hh = lineH(w, sp, Math.max(5, Math.min(info.mark.size || 11, 72)), w.st.famOf(info.mark.font).nat); w.need(hh); w.y -= hh; w.marks?.push(w.y); } continue; }
    if (w.hf && part.some(s => s.tab) && tabLine(w, part, info.tabs, sp)) continue;
    const at = startOf(w, n ? { ...info, label: null, ind: { left: info.ind.left, right: info.ind.right } } : info, part, w.width), room = w.width - at.left - at.right;
    const each = lineH(w, sp, Math.max(4, Math.min((part.find(s => s.t.trim()) || info.look).size || 11, 400)), w.st.famOf(info.look.font).nat), y0 = w.y, beside = i => besideAt(w, y0 - i * each, each), tight = !w.hf && w.zones?.some(z => z.page === w.page && z.y1 < y0 && z.y0 > y0 - 400);
    const lines = richLines(w, at.segs, tight ? i => Math.max(40, room - beside(i).l - beside(i).r) : room, at.hang).map((ln, i) => ({ ln, hh: lineH(w, sp, ln.size, ln.nat), z: tight ? beside(i) : null }));
    let go = 0, fresh = w.y + sp.before >= (w.colTop ?? w.y) - 0.5;   // go = lines to draw before the next page
    for (const [i, { ln, hh, z }] of lines.entries()) {
      while (!go && !w.hf) {
        const rest = lines.length - i; let fit = 0, h = w.y - (w.bottom ?? w.m);
        while (fit < rest && h >= lines[i + fit].hh - 0.01) h -= lines[i + fit++].hh;
        go = fit;
        if (fit < rest) {                                  // no lone line at the bottom or top of a page
          if (info.lone && rest - go === 1) go--;
          if (!i && ((info.lone && go < 2) || info.whole)) go = 0;
          if (fresh) go = Math.max(1, i || fit > 2 ? go || fit : fit);
        }
        fresh = false;
        if (!go) { w.newPage(); fresh = true; }
      }
      go--;
      drawLine(w, ln, w.m + at.left + ln.x + (z?.l || 0) + shift(align, room - (z ? z.l + z.r : 0) - ln.x - ln.w), w.y - baseAt(sp, ln.size, hh), w.shade); w.y -= hh; w.marks?.push(w.y);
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
  const size = Math.max(...laid.map(c => c.ln[0]?.size || 0)), hh = lineH(w, sp, size, Math.max(...laid.map(c => c.ln[0]?.nat || 1))), by = w.y - baseAt(sp, size, hh);
  for (const c of laid) if (c.ln[0]) drawLine(w, c.ln[0], w.m + shift(c.al === 'end' ? 'right' : c.al, w.width - c.ln[0].w), by);
  w.y -= hh; return true;
}

/** Colors and bold that a Word table style gives a cell (heading row, stripes, first column…). */
function tableLook(w, tbl) {
  const tp = kid(tbl, W, 'tblPr'), id = tp && attr(kid(tp, W, 'tblStyle'), W, 'val'), st = w.st.get(id), look = tp && kid(tp, W, 'tblLook');
  const bits = parseInt((look && attr(look, W, 'val')) || '04A0', 16), flag = (n, bit) => { const v = look && attr(look, W, n); return v == null ? !!(bits & bit) : v === '1' || v === 'true'; };
  const use = { firstRow: flag('firstRow', 0x20), lastRow: flag('lastRow', 0x40), firstCol: flag('firstColumn', 0x80), lastCol: flag('lastColumn', 0x100), rows: !flag('noHBand', 0x200), cols: !flag('noVBand', 0x400) };
  const has = b => !!b && [...b.children].some(x => !/^(nil|none)$/.test(attr(x, W, 'val') || ''));
  const tb = tp && kid(tp, W, 'tblBorders');
  const lined = !w.st.some || (tb ? has(tb) : !!st.lines) || all(tbl, W, 'tcBorders').some(has);
  const cond = st.cond || {}, nHead = use.firstRow ? 1 : 0, nSide = use.firstCol ? 1 : 0;
  const cell = (r, c, rows, cols) => {
    const k = ['wholeTable'];
    if (use.cols && c >= nSide) k.push((c - nSide) % 2 ? 'band2Vert' : 'band1Vert');
    if (use.rows && r >= nHead) k.push((r - nHead) % 2 ? 'band2Horz' : 'band1Horz');
    if (use.firstCol && c === 0) k.push('firstCol'); if (use.lastCol && c === cols - 1) k.push('lastCol');
    if (use.firstRow && r === 0) k.push('firstRow'); if (use.lastRow && r === rows - 1) k.push('lastRow');
    return k.reduce((o, n) => cond[n] ? { fill: cond[n].fill ?? o.fill, r: { ...o.r, ...cond[n].r } } : o, { fill: st.fill || null, r: { ...st.r } });
  };
  return { sp: st.sp || {}, lined, cell };
}

const PAD = 5.4, PADV = 0.7,  // Word's own cell margins
  tall = l => l.up + l.h + l.down, cellH = lines => lines.reduce((a, l) => a + tall(l), 0);
const rowH = row => Math.max(0, ...row.cells.map(c => cellH(c.lines))) + PADV * 2;

/** Lays out a table for this width. A table inside a cell becomes rows drawn inside that cell. */
async function layTable(w, zip, rl, tbl, avail, full) {
  const look = tableLook(w, tbl), pageH = full - 30;
  const rows = kids(tbl, W, 'tr').map(tr => ({ head: on(kid(kid(tr, W, 'trPr') || tr, W, 'tblHeader')) === true, tcs: kids(tr, W, 'tc').map(tc => {
    const pr = kid(tc, W, 'tcPr'), fill = pr && attr(kid(pr, W, 'shd'), W, 'fill');
    return { tc, span: +(pr && attr(kid(pr, W, 'gridSpan'), W, 'val')) || 1, fill: hexOk(fill) ? fill : null };
  }) }));
  const n = Math.max(1, ...rows.map(r => r.tcs.reduce((a, c) => a + c.span, 0)));
  const grid = kid(tbl, W, 'tblGrid'), g = grid ? kids(grid, W, 'gridCol').map(c => +attr(c, W, 'w') || 0) : [];
  const total = g.reduce((a, b) => a + b, 0), ok = g.length === n && g.every(v => v > 0);
  const cw = ok ? g.map(v => v / total * avail) : Array(n).fill(avail / n), out = [];
  for (const [ri, row] of rows.entries()) {
    let col = 0; const cells = [];
    for (const c of row.tcs) {
      const way = look.cell(ri, col, rows.length, n), width = cw.slice(col, col += c.span).reduce((a, b) => a + b, 0), lines = [], inner = Math.max(10, width - PAD * 2);
      let last = null; const fill = c.fill ?? way.fill;
      for (const p of blocks(c.tc)) {
        if (p.localName === 'tbl') {
          const sub = await layTable(w, zip, rl, p, inner, full); last = null;
          for (const r of sub.rows) { if (rowH(r) > pageH) for (const x of r.cells) lines.push(...x.lines); else lines.push({ row: r, lined: sub.lined, up: 0, h: rowH(r), down: 0, segs: [], w: inner, x: 0, rx: 0 }); }
          continue;
        }
        const info = paraInfo(w, p, { sp: look.sp, r: way.r }), sp = info.sp, from = lines.length, segs = runsOf(w, p, info.look).filter(s => !s.pb);
        const finish = () => { const same = last && last.id === info.id; if (same && last.ctx) lines[from - 1].down -= last.after; lines[from].up = same && sp.ctx ? 0 : sp.before; lines[lines.length - 1].down += sp.after; last = { id: info.id, ctx: sp.ctx, after: sp.after }; };
        const pics = await picsOf(w, zip, rl, p, inner, w.hf ? 110 : pageH);
        for (const pic of pics) lines.push({ pic, up: 0, h: pic.ih + 2, down: 0, segs: [], w: pic.iw, x: 0, rx: 0, align: info.align });
        if (pics.length && !segs.some(s => s.t.trim())) { finish(); continue; }
        const at = startOf(w, info, segs.length ? segs : [{ ...info.mark, t: '' }], inner), room = Math.max(10, inner - at.left - at.right);
        for (const ln of richLines(w, at.segs, room, at.hang)) { const hh = lineH(w, sp, ln.size, ln.nat); lines.push({ ...ln, up: 0, h: hh, down: 0, base: baseAt(sp, ln.size, hh), x: ln.x + at.left, rx: at.right, align: info.align }); }
        finish();
      }
      cells.push({ width, lines, fill: fill && !/^f{6}$/i.test(fill) ? fill : null });
    }
    out.push({ head: row.head, cells });
  }
  return { rows: out, lined: look.lined };
}

function drawRow(w, cells, lined, x, top, h) {
  for (const c of cells) {
    if (c.fill) w.page.drawRectangle({ x, y: top - h, width: c.width, height: h, color: rgbHex(c.fill) });
    if (lined) w.page.drawRectangle({ x, y: top - h, width: c.width, height: h, borderColor: PDFLib.rgb(0.55, 0.55, 0.55), borderWidth: 0.6 });
    let y = top - PADV;
    for (const ln of c.lines) {
      y -= ln.up;
      const at = x + PAD + ln.x + shift(ln.align, c.width - PAD * 2 - ln.x - ln.rx - ln.w);
      if (ln.pic) w.page.drawImage(ln.pic.img, { x: at, y: y - ln.pic.ih, width: ln.pic.iw, height: ln.pic.ih });
      else if (ln.row) drawRow(w, ln.row.cells, ln.lined, x + PAD, y, ln.h);
      else drawLine(w, ln, at, y - ln.base, c.fill);
      y -= ln.h + ln.down;
    }
    x += c.width;
  }
}

async function wordTable(w, zip, rl, tbl) {
  const full = w.size[1] - (w.top ?? w.m) - (w.sheetBottom ?? w.bottom ?? w.m), { rows, lined } = await layTable(w, zip, rl, tbl, w.width, full);
  const left = () => w.hf ? Infinity : w.y - (w.bottom ?? w.m);
  let k = 0; while (k < rows.length && rows[k].head) k++;
  const head = k < rows.length ? rows.slice(0, k) : [], headH = head.reduce((a, r) => a + rowH(r), 0);
  for (const [ri, { cells }] of rows.entries()) {
    const next = () => { w.newPage(); if (ri >= k && headH < full / 3) for (const r of head) { const h = rowH(r); drawRow(w, r.cells, lined, w.m, w.y, h); w.y -= h; } };   // heading rows repeat
    const high = rowH({ cells }); let more = true;
    if (high > left() && (high <= full - headH || left() < 60)) next();
    while (more) {                                         // a row taller than a page carries on to the next one
      const space = left() - PADV * 2;
      const now = cells.map(c => { let h = 0, n = 0; while (n < c.lines.length && (h + tall(c.lines[n]) <= space || (!n && space > full - headH - 20))) h += tall(c.lines[n++]); return { ...c, lines: ri < k ? c.lines.slice(0, n) : c.lines.splice(0, n) }; });
      if (ri >= k && cells.some(c => c.lines.length) && !now.some(c => c.lines.length)) { next(); continue; }   // nothing fits here
      const h = rowH({ cells: now });
      drawRow(w, now, lined, w.m, w.y, h);
      w.y -= h; w.marks?.push(w.y); more = ri >= k && cells.some(c => c.lines.length); if (more) next();
    }
  }
  w.gap(w.hf ? 2 : 4);
}

/** Draws a table of text with wrapped cells, starting new pages as needed. */
function drawGrid(w, rows, size, { header = false, widths = null } = {}) {
  const n = Math.max(1, ...rows.map(r => r.length));
  const cw = widths || Array(n).fill(w.width / n);
  const f = w.f.reg, fb = w.f.bold, pad = 3, lead = size * 1.25;
  const black = PDFLib.rgb(0, 0, 0), grey = PDFLib.rgb(0.55, 0.55, 0.55), shade = PDFLib.rgb(0.9, 0.92, 0.96);
  const lay = (row, bold) => cw.map((cwid, i) => {
    const font = bold ? fb : f;
    return String(row[i] ?? '').split('\n').flatMap(t => wrap(t, w.L.ruler(font), size, Math.max(10, cwid - pad * 2)));
  });
  const drawRow = (row, bold) => {
    const cells = lay(row, bold), h = Math.max(1, ...cells.map(c => c.length)) * lead + pad * 2;
    if (w.y - h < w.m) { w.newPage(); if (header && rows[0] && row !== rows[0]) drawRow(rows[0], true); }
    let x = w.m;
    cells.forEach((lines, i) => {
      if (bold) w.page.drawRectangle({ x, y: w.y - h, width: cw[i], height: h, color: shade });
      w.page.drawRectangle({ x, y: w.y - h, width: cw[i], height: h, borderColor: grey, borderWidth: 0.6 });
      lines.forEach((ln, k) => ln && w.L.text(w.page, ln, { x: x + pad, y: w.y - pad - size - k * lead + 1, size, font: bold ? fb : f, color: black }));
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
  try {
    let text = null;
    if (ext === 'csv') { try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); } }
    book = text === null ? XLSX.read(bytes, { type: 'array' }) : XLSX.read(text.replace(/^\uFEFF/, ''), { type: 'string', raw: false });
  }
  catch { throw new Error('Could not read this spreadsheet'); }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && ext !== 'csv') {   // new Excel files: with their own look
    const zip = await zipOf(bytes); if (zip.file('xl/workbook.xml')) try { return await (await import('./sheets.js')).workbookToPdf(zip, book); } catch (e) { console.warn('plain table instead', e); }
  }
  const w = await Writer.create([792, 612], 36);           // landscape
  await w.letters(book.SheetNames.join(' ') + book.SheetNames.map(n => XLSX.utils.sheet_to_csv(book.Sheets[n])).join(' '));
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
    const width = i => Math.min(200, Math.max(30, ...rows.slice(0, 300).map(r => w.L.width(w.f.reg, (r[i] || '').split('\n')[0], size) + 8)));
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
