// Takes covered parts out of drawings and photos: shapes lose only what is under the cover, photos get white there. Used by takeout.js.
import { unpredict } from './pdfimages.js';

const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export const inverse = m => { const d = m[0] * m[3] - m[1] * m[2]; return Math.abs(d) < 1e-12 ? null : [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d]; };
const num = v => String(+v.toFixed(4));

/* ---------------- Drawings ---------------- */

/** Collects one path (in the drawing's own coordinates), curves as short straight steps. */
export class Path {
  constructor(at) { this.at = at; this.subs = []; this.now = [0, 0]; }
  move(x, y) { this.subs.push({ pts: [[x, y]], closed: false }); this.now = [x, y]; }
  line(x, y) { this.last().pts.push([x, y]); this.now = [x, y]; }
  last() { let s = this.subs.at(-1); if (!s || s.closed) { this.subs.push(s = { pts: [this.now], closed: false }); } return s; }
  curve(x1, y1, x2, y2, x3, y3) {
    const [x0, y0] = this.now, p = this.last().pts;
    for (let i = 1; i <= 20; i++) { const t = i / 20, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t; p.push([a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3]); }
    this.now = [x3, y3];
  }
  close() { const s = this.subs.at(-1); if (s) { s.closed = true; this.now = s.pts[0]; } }
  rect(x, y, w, h) { this.move(x, y); this.line(x + w, y); this.line(x + w, y + h); this.line(x, y + h); this.close(); }
}

/** The part of a line inside a cover, as [from, to] between 0 and 1. */
function inside([ax, ay], [bx, by], c) {
  let t0 = 0, t1 = 1; const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax - c.x0], [dx, c.x1 - ax], [-dy, ay - c.y0], [dy, c.y1 - ay]]) {
    if (!p) { if (q <= 0) return null; } else { const r = q / p; if (p < 0) { if (r > t1) return null; t0 = Math.max(t0, r); } else { if (r < t0) return null; t1 = Math.min(t1, r); } }
  }
  return t1 - t0 > 1e-9 ? [t0, t1] : null;
}
function side(pts, axis, limit, below) {   // keeps the part of a shape on one side of a line
  const out = [], ok = p => (below ? p[axis] <= limit : p[axis] >= limit);
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length]; if (ok(p)) out.push(p);
    if (ok(p) !== ok(q)) { const t = (limit - p[axis]) / (q[axis] - p[axis]); out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]); }
  });
  return out;
}

/** New instructions for a painted path without its covered parts, or null when no cover touches it. */
export function cutPath(path, ctm, covers, { fill, stroke, evenOdd }) {
  const back = inverse(ctm); if (!back || !path.subs.length) return null;
  let shapes = path.subs.map(s => ({ closed: s.closed, pts: s.pts.map(p => apply(ctm, ...p)) }));
  const edges = s => s.pts.map((p, i) => [p, s.pts[(i + 1) % s.pts.length]]).slice(0, s.closed || fill ? undefined : -1);
  const near = covers.filter(c => shapes.some(s => s.pts.length > 1 && edges(s).some(([a, b]) => inside(a, b, c)))); if (!near.length) return null;   // a plain background around the cover says nothing about what was there
  const put = (pts, end) => pts.map((p, i) => apply(back, ...p).map(num).join(' ') + (i ? ' l' : ' m')).join(' ') + end; let out = '';
  if (fill) {
    let polys = shapes.map(s => s.pts);
    for (const c of near) polys = polys.flatMap(p => { const mid = side(side(p, 0, c.x0, false), 0, c.x1, true); return [side(p, 0, c.x0, true), side(p, 0, c.x1, false), side(mid, 1, c.y0, true), side(mid, 1, c.y1, false)]; }).filter(p => p.length > 2);
    if (polys.length) out += polys.map(p => put(p, ' h ')).join('') + (evenOdd ? 'f* ' : 'f ');
  }
  if (stroke) {
    const lines = [];
    for (const s of shapes) {
      let now = null; const all = s.pts.map((p, i) => [p, s.pts[(i + 1) % s.pts.length]]).slice(0, s.closed ? undefined : -1);
      for (const [a, b] of all) {
        let keep = [[0, 1]]; for (const c of near) { const hit = inside(a, b, c); if (hit) keep = keep.flatMap(([f, t]) => [[f, Math.min(t, hit[0])], [Math.max(f, hit[1]), t]].filter(([f, t]) => t - f > 1e-9)); }
        const at = t => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        for (const [f, t] of keep) { if (now && f === 0) now.push(at(t)); else lines.push(now = [at(f), at(t)]); if (t < 1) now = null; }
        if (!keep.length) now = null;
      }
    }
    if (lines.length) out += lines.map(l => put(l, ' ')).join('') + 'S ';
  }
  return out;
}

/* ---------------- Photos ---------------- */

/** The dots of one row inside a four-cornered area. */
function rowsOf(corners, W, H, each) {
  const ys = corners.map(p => p[1]), y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(H, Math.ceil(Math.max(...ys)));
  for (let y = y0; y < y1; y++) {
    let lo = Infinity, hi = -Infinity;
    corners.forEach((a, i) => { const b = corners[(i + 1) % 4]; for (const yy of [y, y + .5, y + 1]) if ((a[1] <= yy) !== (b[1] <= yy)) { const x = a[0] + (yy - a[1]) / (b[1] - a[1]) * (b[0] - a[0]); lo = Math.min(lo, x); hi = Math.max(hi, x); } if (a[1] >= y && a[1] <= y + 1) { lo = Math.min(lo, a[0]); hi = Math.max(hi, a[0]); } });
    lo = Math.max(0, Math.floor(lo)); hi = Math.min(W, Math.ceil(hi)); if (hi > lo) each(y, lo, hi);
  }
}

/** A copy of a picture with white where the covers are, or null for a kind that can't be changed safely. areas = corners between 0 and 1, y down. */
export async function wipePicture(doc, st, areas, mask = false) {
  const L = PDFLib, N = L.PDFName.of, ctx = doc.context, d = st.dict, n = k => d.lookup(N(k))?.asNumber?.(), W = n('Width'), H = n('Height'); if (!W || !H || !(st instanceof L.PDFRawStream) || W * H > 30e6) return null;
  const f = d.lookup(N('Filter')), names = f instanceof L.PDFArray ? f.asArray().map(x => String(x)) : f ? [String(f)] : [], spots = areas.map(a => a.map(([x, y]) => [x * W, y * H]));
  const stencil = String(d.lookup(N('ImageMask'))) === 'true', dec = d.lookup(N('Decode'))?.asArray?.().map(v => v.asNumber()); let cs = d.lookup(N('ColorSpace')), bytes, set = {};
  if (names.includes('/DCTDecode')) {
    if (names.length > 1 || dec) return null; const parts = cs instanceof L.PDFArray && cs.lookup(0) === N('ICCBased') ? cs.lookup(1)?.dict?.lookup(N('N'))?.asNumber() : cs === N('DeviceRGB') ? 3 : cs === N('DeviceGray') ? 1 : 0; if (parts !== 1 && parts !== 3) return null;
    let bmp; try { bmp = await createImageBitmap(new Blob([st.contents], { type: 'image/jpeg' }), { imageOrientation: 'none', colorSpaceConversion: 'none' }); } catch { return null; }
    if (bmp.width !== W || bmp.height !== H) return null;
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); if (!g) return null; g.drawImage(bmp, 0, 0); bmp.close(); g.fillStyle = '#fff'; for (const s of spots) rowsOf(s, W, H, (y, a, b) => g.fillRect(a, y, b - a, 1));
    const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', .93)); c.width = 0; if (!blob) return null;
    bytes = new Uint8Array(await blob.arrayBuffer()); set = { Filter: N('DCTDecode'), BitsPerComponent: L.PDFNumber.of(8), ...(parts === 1 ? { ColorSpace: N('DeviceRGB') } : {}) };
  } else {
    if (names.some(x => !['/FlateDecode', '/LZWDecode', '/ASCII85Decode', '/ASCIIHexDecode', '/RunLengthDecode'].includes(x))) return null;
    let raw; try { raw = Uint8Array.from(L.decodePDFRawStream(st).decode()); } catch { return null; }
    const bits = stencil ? 1 : n('BitsPerComponent') || 8; let parts = 1, white, table = null;
    if (!stencil && !mask) {
      if (cs instanceof L.PDFArray) { const kind = String(cs.lookup(0)); if (kind === '/ICCBased') parts = cs.lookup(1)?.dict?.lookup(N('N'))?.asNumber() || 0; else if (kind === '/CalRGB') parts = 3; else if (kind === '/CalGray') parts = 1; else if (kind === '/Indexed') table = cs; else return null; }
      else parts = { '/DeviceRGB': 3, '/DeviceGray': 1, '/DeviceCMYK': 4 }[String(cs)] || 0;
      if (!parts) return null;
    }
    const most = 2 ** Math.min(bits, 8) - 1;
    if (stencil) white = dec?.[0] === 1 ? 0 : 1; else if (mask) white = mask === 'soft' ? most : 0;
    else if (table) {   // the lightest color in the picture's own list
      const base = table.lookup(1), t = table.lookup(3), list = t instanceof L.PDFRawStream ? L.decodePDFRawStream(t).decode() : t?.asBytes?.(), of = base instanceof L.PDFArray ? base.lookup(1)?.dict?.lookup(N('N'))?.asNumber() : { '/DeviceRGB': 3, '/DeviceGray': 1, '/DeviceCMYK': 4 }[String(base)]; if (!list || !of) return null;
      let best = -1; white = 0; for (let i = 0; i * of < list.length && i <= most; i++) { let s = 0; for (let j = 0; j < of; j++) s += of === 4 ? 255 - list[i * of + j] : list[i * of + j]; if (s > best) { best = s; white = i; } }
    } else white = parts === 4 ? 0 : most; if (dec && !stencil && dec[0] > dec[1]) white = most - white;
    const step = Math.max(1, parts * bits >> 3), row = Math.ceil(W * parts * bits / 8), parms = d.lookup(N('DecodeParms')), pd = parms instanceof L.PDFArray ? parms.asArray().map((_, i) => parms.lookup(i)).find(p => p instanceof L.PDFDict) : parms, pred = pd?.lookup?.(N('Predictor'))?.asNumber?.() || 1;
    if (pred >= 10) raw = unpredict(raw, row, step, H); else if (pred !== 1) return null; if (raw.length < row * H) return null;
    for (const s of spots) rowsOf(s, W, H, (y, a, b) => {
      if (bits >= 8) raw.fill(white === most ? 255 : white, y * row + a * step, y * row + b * step);
      else for (let i = a * parts; i < b * parts; i++) { const at = i * bits, shift = 8 - bits - (at & 7), o = y * row + (at >> 3); raw[o] = (raw[o] & ~(most << shift)) | (white << shift); }
    });
    bytes = null; set.raw = raw;
  }
  const fresh = set.raw ? ctx.flateStream(set.raw) : ctx.stream(bytes); delete set.raw;
  for (const [k, v] of d.entries()) if (!['/Length', '/Filter', '/DecodeParms', '/Metadata', '/PieceInfo', '/Alternates', '/OPI'].includes(String(k))) fresh.dict.set(k, v);
  for (const k in set) fresh.dict.set(N(k), set[k]);
  for (const [k, kind] of [['SMask', 'soft'], ['Mask', 'hard']]) { const m = d.lookup(N(k)); if (!m?.dict) continue; const w = await wipePicture(doc, m, areas, kind); if (!w) return null; fresh.dict.set(N(k), w); }
  return ctx.register(fresh);
}
