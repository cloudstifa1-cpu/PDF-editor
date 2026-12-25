// Takes words out for real: letters under a White-out or Edit text cover are removed from the page's own drawing
// instructions, so they can't be searched or copied from the saved file. The rest of the page stays real text.
// Pictures under a White-out (scans), and pages this can't take apart safely, are rebuilt as a picture instead.
import { S, pdfjsLib } from './app.js';
import { placeOf, touch, dropUnused } from './redact.js';
import { wordSpots, coversOn as coversOf } from './pagewords.js';
import { openLib } from './export.js';
import { hiddenText } from './ghost.js';
import { Path, cutPath, wipePicture, inverse } from './wipe.js';

const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const toStr = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)); return s; };
const toBytes = s => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };
const num = v => String(+v.toFixed(4));
const toHex = s => { let h = ''; for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(2, '0'); return `<${h}>`; };

/* ---------------- Reading drawing instructions ---------------- */

const WS = /[\0\t\n\f\r ]/, END = /[\0\t\n\f\r ()<>[\]{}/%]/;

/** Calls onOp(name, args, start, end) for every instruction. args = [{t, v, s, e}] with s/e = where they sit in the text. */
function readOps(src, onOp) {
  let i = 0;
  const space = () => { for (;;) { while (i < src.length && WS.test(src[i])) i++; if (src[i] !== '%') return; while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++; } };
  const token = () => {
    space(); if (i >= src.length) return null;
    const s = i, c = src[i];
    if (c === '(') {
      let out = '', deep = 1; i++;
      while (i < src.length) {
        const d = src[i++];
        if (d === '\\') {
          const n = src[i++], esc = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[n];
          if (esc) out += esc;
          else if (n >= '0' && n <= '7') { let o = n; while (o.length < 3 && src[i] >= '0' && src[i] <= '7') o += src[i++]; out += String.fromCharCode(parseInt(o, 8) & 255); }
          else if (n === '\r') { if (src[i] === '\n') i++; } else if (n !== '\n') out += n ?? '';
        } else if (d === '(') { deep++; out += d; }
        else if (d === ')') { if (!--deep) break; out += d; }
        else if (d === '\r') { if (src[i] === '\n') i++; out += '\n'; } else out += d;
      }
      return { t: 'str', v: out, s, e: i };
    }
    if (c === '<' && src[i + 1] !== '<') {
      const z = src.indexOf('>', i); if (z < 0) throw new Error('bad text');
      let h = src.slice(i + 1, z).replace(/[^0-9a-f]/gi, ''); if (h.length % 2) h += '0'; i = z + 1;
      return { t: 'str', v: h.replace(/../g, x => String.fromCharCode(parseInt(x, 16))), s, e: i };
    }
    if (c === '[' || c === '<') {
      const end = c === '[' ? ']' : '>>', v = []; i += c === '[' ? 1 : 2;
      for (;;) { const k = token(); if (!k) throw new Error('bad list'); if (k.t === end) break; v.push(k); }
      return { t: c === '[' ? 'arr' : 'dict', v, s, e: i };
    }
    if (c === ']' || c === '{' || c === '}' || c === ')') { i++; return { t: c, s, e: i }; }
    if (c === '>') { i += 2; return { t: '>>', s, e: i }; }
    i++; while (i < src.length && !END.test(src[i])) i++;
    const w = src.slice(s, i);
    if (c === '/') return { t: 'name', v: w.slice(1).replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), s, e: i };
    return /^[+-]*[\d.]/.test(w) ? { t: 'num', v: parseFloat(w.replace(/^[+-]*(?=[+-])/, '')) || 0, s, e: i } : { t: 'op', v: w, s, e: i };
  };
  let args = [], k;
  while ((k = token())) {
    if (k.t !== 'op' || /^(true|false|null)$/.test(k.v)) { args.push(k); continue; }
    if (k.v === 'BI') {   // a small picture written right inside the instructions
      while ((k = token()) && !(k.t === 'op' && k.v === 'ID'));
      const m = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g; m.lastIndex = i; const z = m.exec(src); if (!z) throw new Error('bad picture');
      i = z.index + 3; onOp('BI', [], z.index, i); args = []; continue;
    }
    onOp(k.v, args, args.length ? args[0].s : k.s, k.e); args = [];
  }
}

/* ---------------- Letter widths ---------------- */

let plainFonts = null;   // widths of the fonts every PDF reader has
async function standardWidths(base) {
  const F = PDFLib.StandardFonts, b = /bold|black|heavy/i.test(base), i = /ital|obli/i.test(base);
  const name = /courier|mono/i.test(base) ? (b ? i ? F.CourierBoldOblique : F.CourierBold : i ? F.CourierOblique : F.Courier)
    : /times|serif|roman|georgia/i.test(base) && !/sans/i.test(base) ? (b ? i ? F.TimesRomanBoldItalic : F.TimesRomanBold : i ? F.TimesRomanItalic : F.TimesRoman)
    : (b ? i ? F.HelveticaBoldOblique : F.HelveticaBold : i ? F.HelveticaOblique : F.Helvetica);
  if (/symbol|dingbat/i.test(base)) throw new Error('symbol font');
  plainFonts ||= await PDFLib.PDFDocument.create();
  const font = await plainFonts.embedFont(name), win = new TextDecoder('windows-1252');
  return Array.from({ length: 256 }, (_, c) => { try { return font.widthOfTextAtSize(win.decode(new Uint8Array([c])), 1); } catch { return 0; } });
}

async function fontInfo(dict) {
  const L = PDFLib, N = L.PDFName.of, get = (d, k) => d.lookup(N(k)), n = v => (v instanceof L.PDFNumber ? v.asNumber() : 0), kind = get(dict, 'Subtype')?.decodeText?.() ?? String(get(dict, 'Subtype')).slice(1);
  if (kind === 'Type0') {
    const enc = get(dict, 'Encoding'); if (enc !== N('Identity-H')) throw new Error('unusual letter codes');
    const d = get(dict, 'DescendantFonts').lookup(0), W = get(d, 'W'), map = new Map(), dw = d.has(N('DW')) ? n(get(d, 'DW')) : 1000;
    if (W) for (let i = 0; i < W.size();) {
      const c = n(W.lookup(i)), next = W.lookup(i + 1);
      if (next instanceof L.PDFArray) { next.asArray().forEach((_, j) => map.set(c + j, n(next.lookup(j)))); i += 2; }
      else { const w = n(W.lookup(i + 2)); for (let j = c; j <= Math.min(n(next), c + 65535); j++) map.set(j, w); i += 3; }
    }
    return { bytes: 2, wide: c => (map.get(c) ?? dw) / 1000, em: 1 };
  }
  const widths = get(dict, 'Widths'), first = n(get(dict, 'FirstChar'));
  if (kind === 'Type3') { const m = get(dict, 'FontMatrix').asArray().map((_, i) => n(get(dict, 'FontMatrix').lookup(i))); return { bytes: 1, wide: c => (c >= first && c - first < widths.size() ? n(widths.lookup(c - first)) : 0) * m[0], em: Math.abs(m[3]) * 1000 || 1 }; }
  if (!widths) { const w = await standardWidths(String(get(dict, 'BaseFont'))); return { bytes: 1, wide: c => w[c] || 0, em: 1 }; }
  const miss = n(get(dict, 'FontDescriptor')?.lookup(N('MissingWidth')));
  return { bytes: 1, wide: c => (c >= first && c - first < widths.size() ? n(widths.lookup(c - first)) : miss) / 1000, em: 1 };
}

/* ---------------- Taking letters out ---------------- */

export const decodeStream = st => decode(st);
const decode = st => st instanceof PDFLib.PDFRawStream ? toStr(PDFLib.decodePDFRawStream(st).decode()) : toStr(st.getUnencodedContents());

/** Finds every font a set of instructions uses, so the main pass can run without waiting. */
async function fontsOf(src, res, cache) {
  const N = PDFLib.PDFName.of, all = res?.lookup(N('Font')), out = new Map(), names = new Set();
  readOps(src, (op, a) => { if (op === 'Tf' && a[0]?.t === 'name') names.add(a[0].v); });
  for (const n of names) {
    const d = all?.lookup(N(n)); if (!d) continue;
    if (!cache.has(d)) cache.set(d, await fontInfo(d).catch(e => ({ bad: e.message })));
    out.set(n, cache.get(d));
  }
  return out;
}

/** job = {doc, covers (in the PDF's own coordinates), cache, removed, picture}. Returns new instructions, or null if nothing changed. */
async function strip(job, src, res, ctm, deep = 0) {
  const L = PDFLib, N = L.PDFName.of, ctx = job.doc.context, fonts = await fontsOf(src, res, job.cache), edits = [], forms = [], pics = [], marked = [], solid = job.covers.filter(c => !c.words); let path = null, clip = false;
  let g = { ctm, font: null, size: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0, mode: 0 }, tm = [1, 0, 0, 1, 0, 0], tlm = tm; const stack = [];
  const v = (a, i) => (a[i]?.t === 'num' ? a[i].v : 0), mat = a => [0, 1, 2, 3, 4, 5].map(i => v(a, i));
  const under = (m, w, y0, y1) => {   // how much of a box is covered: tested on a small grid, so slanted text works too
    let best = null;
    for (const c of job.covers) { let hits = 0; for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) { const [x, y] = apply(m, w * (i + .5) / 5, y0 + (y1 - y0) * (j + .5) / 5); if (x > c.x0 && x < c.x1 && y > c.y0 && y < c.y1) hits++; } if (hits > (best?.hits || 0)) best = { hits, c }; }
    return best;
  };
  const line = (x, y) => { tlm = mul([1, 0, 0, 1, x, y], tlm); tm = tlm; };
  const show = (parts, s, e, lead = '') => {
    const f = g.font; let out = '', keep = '', skip = 0, cut = false;
    if (!f || f.bad) { const at = apply(mul(tm, g.ctm), 0, 0); job.unsure = f?.bad || 'no font'; return at; }
    const put = () => { if (keep) { out += toHex(keep); keep = ''; } }, unit = g.size * g.th;
    const gap = () => { if (skip) { put(); out += ' ' + num(-skip * 1000 / unit) + ' '; skip = 0; } };
    for (const p of parts) {
      if (p.t === 'num') { const t = -p.v / 1000 * unit; tm = mul([1, 0, 0, 1, t, 0], tm); skip += t; continue; }
      if (p.t !== 'str') continue;
      for (let i = 0; i < p.v.length; i += f.bytes) {
        const code = f.bytes === 2 ? (p.v.charCodeAt(i) << 8) | (p.v.charCodeAt(i + 1) || 0) : p.v.charCodeAt(i), w = f.wide(code);
        const go = (w * g.size + g.tc + (f.bytes === 1 && code === 32 ? g.tw : 0)) * g.th;
        const hit = under(mul([unit, 0, 0, g.size * f.em, 0, g.rise], mul(tm, g.ctm)), w || .3, 0, .7);
        if (hit?.hits >= 13 && unit) { skip += go; cut = true; job.removed++; if (hit.c.words && g.mode === 3) job.ghost = true; } else { gap(); keep += p.v.substr(i, f.bytes); }
        tm = mul([1, 0, 0, 1, go, 0], tm);
      }
    }
    if (!cut) return;
    if (skip) gap(); put();
    edits.push([s, e, `${lead}[${out}] TJ`]); marked.forEach(m => (m.cut = true));
  };
  const paint = (how, s, e) => {   // a drawn shape: its covered part is cut away
    const p = path, wasClip = clip; path = null; clip = false; if (!p || !solid.length || !how) return;
    if (how.close) p.close(); const text = cutPath(p, g.ctm, solid, how); if (text === null) return;
    job.drawn = true; edits.push([p.at, e, text + (wasClip ? src.slice(p.at, s) + ' n ' : '')]);
  };
  readOps(src, (op, a, s, e) => {
    if (/^(m|re)$/.test(op) && !path) path = new Path(s);
    switch (op) {
      case 'm': path.move(v(a, 0), v(a, 1)); break;
      case 'l': path?.line(v(a, 0), v(a, 1)); break;
      case 'c': path?.curve(...mat(a)); break;
      case 'v': path?.curve(...path.now, ...mat(a).slice(0, 4)); break;
      case 'y': path?.curve(...mat(a).slice(0, 4), v(a, 2), v(a, 3)); break;
      case 'h': path?.close(); break;
      case 're': path.rect(...mat(a).slice(0, 4)); break;
      case 'W': case 'W*': clip = true; break;
      case 'n': paint(null, s, e); break;
      case 'S': paint({ stroke: true }, s, e); break;
      case 's': paint({ stroke: true, close: true }, s, e); break;
      case 'f': case 'F': case 'f*': paint({ fill: true, evenOdd: op === 'f*' }, s, e); break;
      case 'B': case 'B*': paint({ fill: true, stroke: true, evenOdd: op === 'B*' }, s, e); break;
      case 'b': case 'b*': paint({ fill: true, stroke: true, close: true, evenOdd: op === 'b*' }, s, e); break;
      case 'q': stack.push({ ...g }); break;
      case 'Q': if (stack.length) g = stack.pop(); break;
      case 'cm': g.ctm = mul(mat(a), g.ctm); break;
      case 'BT': tm = tlm = [1, 0, 0, 1, 0, 0]; break;
      case 'Tc': g.tc = v(a, 0); break;
      case 'Tw': g.tw = v(a, 0); break;
      case 'Tz': g.th = v(a, 0) / 100; break;
      case 'TL': g.tl = v(a, 0); break;
      case 'Ts': g.rise = v(a, 0); break;
      case 'Tr': g.mode = v(a, 0); break;
      case 'Tf': g.font = fonts.get(a[0]?.v) || null; g.size = v(a, 1); break;
      case 'gs': if (res?.lookup(N('ExtGState'))?.lookup(N(a[0]?.v || ''))?.has?.(N('Font'))) job.unsure = 'font from settings'; break;
      case 'Td': line(v(a, 0), v(a, 1)); break;
      case 'TD': g.tl = -v(a, 1); line(v(a, 0), v(a, 1)); break;
      case 'Tm': tm = tlm = mat(a); break;
      case 'T*': line(0, -g.tl); break;
      case 'Tj': show(a.slice(-1), s, e); break;
      case 'TJ': show(a[a.length - 1]?.v || [], s, e); break;
      case "'": line(0, -g.tl); show(a.slice(-1), s, e, 'T* '); break;
      case '"': g.tw = v(a, 0); g.tc = v(a, 1); line(0, -g.tl); show(a.slice(-1), s, e, `${num(g.tw)} Tw ${num(g.tc)} Tc T* `); break;
      case 'BMC': marked.push({}); break;
      case 'BDC': marked.push({ s, e, a, all: true }); break;
      case 'EMC': { const m = marked.pop(); if (m?.cut && m.a) edits.push([m.s, m.e, plainTag(src, m)]); break; }
      case 'BI': { const h = under(g.ctm, 1, 0, 1); if (h && !h.c.words) job.picture = true; if (job.covers.some(c => touches(g.ctm, c) && !c.words)) job.picture = true; break; }
      case 'Do': {
        const st = res?.lookup(N('XObject'))?.lookup(N(a[0]?.v || '')); if (!st?.dict) break;
        if (st.dict.lookup(N('Subtype')) === N('Image')) { let hit = false; for (const c of job.covers) if (touches(g.ctm, c)) { if (c.words) c.onPicture = true; else hit = true; } if (hit) pics.push({ st, ctm: g.ctm, s: a[0].s, e: a[0].e, name: a[0].v }); }
        else if (deep < 8) forms.push({ st, ctm: g.ctm, s: a[0].s, e: a[0].e, name: a[0].v });
      }
    }
  });
  for (const f of forms) {   // reusable pieces: changed copies are made, so other pages that use the same piece stay as they are
    const m = f.st.dict.lookup(N('Matrix')), own = f.st.dict.lookup(N('Resources')), arr = m instanceof L.PDFArray ? m.asArray().map((_, i) => m.lookup(i).asNumber()) : [1, 0, 0, 1, 0, 0];
    const inner = own instanceof L.PDFDict ? own.clone(ctx) : res, text = await strip(job, decode(f.st), inner, mul(arr, f.ctm), deep + 1);
    if (text == null) continue;
    const st = ctx.flateStream(toBytes(text));
    for (const [k, val] of f.st.dict.entries()) if (![N('Length'), N('Filter'), N('DecodeParms'), N('PieceInfo')].includes(k)) st.dict.set(k, val);
    if (inner !== res) st.dict.set(N('Resources'), inner);
    const list = res.lookup(N('XObject')).clone(ctx); let n = 1; while (list.has(N('EvX' + n))) n++;
    list.set(N('EvX' + n), ctx.register(st)); res.set(N('XObject'), list); edits.push([f.s, f.e, '/EvX' + n]); f.done = true;
  }
  for (const f of pics) {   // photos: a copy with white under the covers
    const back = inverse(f.ctm), areas = solid.filter(c => touches(f.ctm, c)).map(c => [[c.x0, c.y0], [c.x1, c.y0], [c.x1, c.y1], [c.x0, c.y1]].map(([x, y]) => { const [u, w] = apply(back || f.ctm, x, y); return [u, 1 - w]; }));
    const ref = back && await wipePicture(job.doc, f.st, areas); if (!ref) { job.picture = true; continue; }
    const list = res.lookup(N('XObject')).clone(ctx); let n = 1; while (list.has(N('EvP' + n))) n++;
    list.set(N('EvP' + n), ref); res.set(N('XObject'), list); edits.push([f.s, f.e, '/EvP' + n]); f.done = true; job.drawn = true;
  }
  if (!edits.length) return null;
  const all = [...forms, ...pics], gone = new Set(all.filter(f => f.done).map(f => f.name)); all.filter(f => !f.done).forEach(f => gone.delete(f.name)); if (src) readOps(src, (op, a) => { if (op === 'Do' && !all.some(f => f.s === a[0]?.s)) gone.delete(a[0]?.v); });
  if (gone.size) { const list = res.lookup(N('XObject')); gone.forEach(n => list.delete(N(n))); }
  edits.sort((x, y) => x[0] - y[0]);
  let out = '', at = 0; for (const [s, e, t] of edits) { out += src.slice(at, s) + t; at = e; }
  return out + src.slice(at);
}
const touches = (m, c) => { const p = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => apply(m, x, y)), X = p.map(q => q[0]), Y = p.map(q => q[1]); return Math.min(...X) < c.x1 && Math.max(...X) > c.x0 && Math.min(...Y) < c.y1 && Math.max(...Y) > c.y0; };
/** A tag can carry a hidden spelled-out copy of its words. */
function plainTag(src, { a }) {
  const tag = src.slice(a[0].s, a[0].e), d = a[1];
  if (d?.t !== 'dict') return `${tag} BMC`;
  let out = ''; for (let i = 0; i + 1 < d.v.length; i += 2) if (!['ActualText', 'Alt', 'E'].includes(d.v[i].v)) out += ' ' + src.slice(d.v[i].s, d.v[i + 1].e);
  return `${tag} <<${out} >> BDC`;
}

/* ---------------- Whole document ---------------- */

/** Gives back a document whose covered words are gone. Called before the new words are drawn. */
export async function takeOut(doc) {
  const L = PDFLib, N = L.PDFName.of, list = S.pages.filter(P => coversOf(P).length); if (!list.length) return doc;
  const ctx = doc.context, pages = doc.getPages(), cache = new Map(), redo = new Set(), changed = new Set();
  for (const P of list) {
    const node = pages[P.num - 1].node;
    const covers = coversOf(P).map(a => { const p = [P.vp.convertToPdfPoint(a.x, a.y), P.vp.convertToPdfPoint(a.x + a.w, a.y + a.h)]; return { x0: Math.min(p[0][0], p[1][0]), x1: Math.max(p[0][0], p[1][0]), y0: Math.min(p[0][1], p[1][1]), y1: Math.max(p[0][1], p[1][1]), words: !!a.words }; });
    const job = { doc, covers, cache, removed: 0 };
    try {
      const c = node.lookup(N('Contents')), streams = c instanceof L.PDFArray ? c.asArray().map((_, i) => c.lookup(i)) : c ? [c] : [];
      const res = (node.Resources() || ctx.obj({})).clone(ctx), text = await strip(job, streams.filter(Boolean).map(decode).join('\n'), res, [1, 0, 0, 1, 0, 0]);
      if (text != null && !job.unsure) {   // unsure = a font whose letters can't be measured: the double-check below decides
        node.set(N('Contents'), ctx.register(ctx.flateStream(toBytes(text)))); node.set(N('Resources'), res);
        for (const k of ['Thumb', 'PieceInfo']) node.delete(N(k)); changed.add(pages[P.num - 1].ref.toString());
      }
    } catch (e) { console.warn('take out words, page', P.num, e); redo.add(P.num); }
    if (job.picture || (job.drawn && job.unsure) || (job.ghost && covers.some(c => c.words && c.onPicture))) redo.add(P.num);
  }
  if (changed.size) for (const [, o] of ctx.enumerateIndirectObjects()) {   // spelled-out copies kept for screen readers
    if (o instanceof L.PDFDict && o.has(N('S')) && (o.has(N('ActualText')) || o.has(N('E'))) && (!o.has(N('Pg')) || changed.has(String(o.get(N('Pg')))))) { o.delete(N('ActualText')); o.delete(N('E')); }
  }
  dropUnused(doc);
  const bytes = await doc.save({ updateFieldAppearances: false });
  const shown = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
  try {
    for (const P of list) if (!redo.has(P.num) && await leftOver(await shown.getPage(P.num), P)) redo.add(P.num);   // double-check with a second reader
    const out = await openLib(bytes); out.evClean = new Set(list.filter(P => !redo.has(P.num)).map(P => P.num));   // words are really gone there, so Edit text needs no cover
    if (!redo.size) return out;
    for (const P of list) if (redo.has(P.num)) await asPicture(out, await shown.getPage(P.num), P);
    dropUnused(out);
    return out;
  } finally { shown.destroy(); }
}

async function leftOver(page, P) {
  const covers = coversOf(P);
  for (const it of (await page.getTextContent()).items) {
    if (!it.str?.trim()) continue;
    const at = placeOf(P.vp, it), words = Math.abs(Math.sin(at.angle)) < .02 ? wordSpots(at, it.str) : [at];
    for (const w of words) for (const c of covers) {
      const ox = Math.min(w.x + w.w, c.x + c.w) - Math.max(w.x, c.x), oy = Math.min(at.by, c.y + c.h) - Math.max(at.by - at.size * .7, c.y);
      if (words[0] === at ? touch(at, { x: c.x + c.w * .3, y: c.y + c.h * .3, w: c.w * .4, h: c.h * .4 }) : ox > w.w * .75 && oy > at.size * .5) return true;
    }
  }
  return false;
}

/** Rebuilds one page as a picture with the covered spots painted white. Form boxes, links and the page's shape stay. */
export async function asPicture(doc, page, P, { covers = coversOf(P), k = 0, quality = .88 } = {}) {
  const { PDFName, StandardFonts, degrees } = PDFLib, v1 = P.vp, base = page.getViewport({ scale: 1 }); k = Math.min(k || 99, 200 / 72, Math.sqrt(8e6 / (base.width * base.height))); const vp = page.getViewport({ scale: k });
  const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: g, viewport: vp, annotationMode: 0 }).promise;
  g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; 
  for (const b of covers) { g.fillStyle = b.fill || '#fff'; g.fillRect(b.x * k, b.y * k, b.w * k, b.h * k); }
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality)); c.width = 0;
  const img = await doc.embedJpg(new Uint8Array(await blob.arrayBuffer())), font = await doc.embedFont(StandardFonts.Helvetica), pg = doc.getPages()[P.num - 1], node = pg.node, N = s => PDFName.of(s);
  node.delete(N('Contents')); node.set(N('Resources'), doc.context.obj({})); for (const n of ['Thumb', 'PieceInfo', 'Group']) node.delete(N(n));
  const fresh = PDFLib.PDFPage.of(node, pg.ref, doc), at = (x, y) => v1.convertToPdfPoint(x, y);
  const [x0, y0] = at(0, v1.height), [x1, y1] = at(v1.width, v1.height), turn = Math.atan2(y1 - y0, x1 - x0);
  for (const it of (await page.getTextContent()).items) {   // words that stay, invisible, so search still works
    if (!it.str?.trim()) continue;
    const o = placeOf(v1, it), level = Math.abs(Math.sin(o.angle)) < .02, keep = level ? wordSpots(o, it.str).filter(w => !covers.some(b => touch(w, b))) : covers.some(b => touch(o, b)) ? [] : [{ str: it.str, x: o.bx, w: 0 }];
    for (const w of keep) { const [px, py] = at(w.x, o.by); hiddenText(doc, fresh, w.str, { x: px, y: py, size: o.size, w: w.w, font, angle: turn + o.angle }); }
  }
  fresh.drawImage(img, { x: x0, y: y0, width: Math.hypot(x1 - x0, y1 - y0), height: Math.hypot(at(0, 0)[0] - x0, at(0, 0)[1] - y0), rotate: degrees(turn * 180 / Math.PI) });
  await doc.flush();
}
