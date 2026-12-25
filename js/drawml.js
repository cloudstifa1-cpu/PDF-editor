// Draws the shapes, text boxes, pictures, tables and SmartArt of Word, PowerPoint and Excel files (they share one drawing language).
// Everything is worked out from the top left in points; `Pen` turns that into PDF drawing instructions.
import { richLines, drawLine, embedPic, resolve } from './office.js';
import { drawChart } from './charts.js';

const A = 'http://schemas.openxmlformats.org/drawingml/2006/main', R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', EMU = 12700;
export const xml = s => new DOMParser().parseFromString(s, 'application/xml');
export const sub = (el, ...names) => { for (const n of names) { el = el && [...el.children].find(c => c.localName === n); if (!el) return null; } return el || null; };
export const subs = (el, name) => (el ? [...el.children].filter(c => c.localName === name) : []);
export const val = (el, name = 'val') => el?.getAttribute(name) ?? null;
const n = (el, name, or = 0) => { const v = parseFloat(val(el, name)); return isNaN(v) ? or : v; };
export const relsOf = async (zip, path) => { const f = zip.file(path.replace(/([^/]+)$/, '_rels/$1.rels')), out = {}, dir = path.replace(/\/[^/]+$/, ''); if (f) for (const r of xml(await f.async('string')).getElementsByTagName('Relationship')) out[r.getAttribute('Id')] = { path: r.getAttribute('TargetMode') === 'External' ? null : resolve(dir, r.getAttribute('Target')), type: r.getAttribute('Type') || '' }; return out; };

/* ---------------- Colors ---------------- */

const NAMED = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', grey: '808080', orange: 'FFA500', purple: '800080', navy: '000080', teal: '008080', silver: 'C0C0C0', maroon: '800000', lime: '00FF00', aqua: '00FFFF', fuchsia: 'FF00FF', olive: '808000', ltGray: 'D3D3D3', dkGray: 'A9A9A9', darkBlue: '00008B', darkRed: '8B0000', darkGreen: '006400', lightBlue: 'ADD8E6', pink: 'FFC0CB', gold: 'FFD700', brown: 'A52A2A' };
const OFFICE = { dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5', accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72' };
const toHsl = ([r, g, b]) => { const M = Math.max(r, g, b), m = Math.min(r, g, b), l = (M + m) / 2, d = M - m; if (!d) return [0, 0, l]; const s = d / (1 - Math.abs(2 * l - 1)); return [(M === r ? ((g - b) / d + 6) % 6 : M === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60, s, l]; };
const fromHsl = ([h, s, l]) => { const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2, i = Math.floor(h / 60) % 6; return [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][i].map(v => v + m); };
const hex2 = h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255), hexOf = c => c.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
const lit = v => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4), dim = v => (v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055);   // Office mixes light, not numbers
/** theme = {colors, fonts}; map = which theme color plays which part ("tx1" → "dk1"). */
export function colorOf(box, theme, map = {}, ph = null) {   // ph = the color a style passes in
  const c = box && [...box.children].find(e => /Clr$/.test(e.localName)); if (!c) return null;
  const v = val(c); let h = c.localName === 'srgbClr' ? v : c.localName === 'sysClr' ? val(c, 'lastClr') || (/window$/i.test(v) ? 'FFFFFF' : '000000') : c.localName === 'prstClr' ? NAMED[v] || NAMED[v?.replace(/^(lt|dk|med)/, '')] || '808080'
    : c.localName === 'schemeClr' ? v === 'phClr' ? ph?.hex : (k => theme.colors[k] || OFFICE[k])(map[v] || { tx1: 'dk1', bg1: 'lt1', tx2: 'dk2', bg2: 'lt2' }[v] || v) : c.localName === 'scrgbClr' ? hexOf(['r', 'g', 'b'].map(k => n(c, k) / 100000)) : null;
  if (!/^[0-9a-f]{6}$/i.test(h || '')) return null; let rgb = hex2(h), alpha = 1;
  for (const m of c.children) {
    const x = n(m, 'val') / 100000, k = m.localName;
    if (k === 'alpha') alpha = x; else if (k === 'shade') rgb = rgb.map(v => dim(lit(v) * x)); else if (k === 'tint') rgb = rgb.map(v => dim(lit(v) * x + (1 - x)));
    else if (/^(lumMod|lumOff|satMod|satOff|hueMod|hueOff|lum)$/.test(k)) { const q = toHsl(rgb); if (k === 'lumMod') q[2] *= x; if (k === 'lumOff') q[2] += x; if (k === 'lum') q[2] = x; if (k === 'satMod') q[1] = Math.min(1, q[1] * x); if (k === 'satOff') q[1] += x; if (k === 'hueOff') q[0] = (q[0] + n(m, 'val') / 60000 + 360) % 360; q[2] = Math.min(1, Math.max(0, q[2])); q[1] = Math.min(1, Math.max(0, q[1])); rgb = fromHsl(q); }
    else if (k === 'inv') rgb = rgb.map(v => 1 - v); else if (k === 'gray') { const g = .3 * rgb[0] + .59 * rgb[1] + .11 * rgb[2]; rgb = [g, g, g]; }
  }
  return { hex: hexOf(rgb), alpha };
}
export async function readTheme(zip, path) {
  const f = path && zip.file(path), out = { colors: { ...OFFICE }, fonts: {}, fills: [], lines: [] }; if (!f) return out;
  const root = xml(await f.async('string')), scheme = root.getElementsByTagNameNS(A, 'clrScheme')[0];
  if (scheme) for (const c of scheme.children) { const v = colorOf(c, out); if (v) out.colors[c.localName] = v.hex; }
  for (const k of ['major', 'minor']) out.fonts[k] = val(sub(root.getElementsByTagNameNS(A, k + 'Font')[0], 'latin'), 'typeface');
  const fmt = root.getElementsByTagNameNS(A, 'fmtScheme')[0]; out.fills = [...(sub(fmt, 'fillStyleLst')?.children || [])]; out.lines = [...(sub(fmt, 'lnStyleLst')?.children || [])]; out.backs = [...(sub(fmt, 'bgFillStyleLst')?.children || [])];
  return out;
}

/* ---------------- Drawing on a PDF page, measured from the top left ---------------- */

export class Pen {
  constructor(doc, page, high) { this.doc = doc; this.page = page; this.H = high; }
  op(...o) { this.page.pushOperators(...o); }
  /** Everything drawn inside fn is turned (degrees, clockwise) and mirrored around the middle of a box. */
  turned({ x, y, w, h }, angle, flipH, flipV, fn) {
    if (!angle && !flipH && !flipV) return fn(); const L = PDFLib, cx = x + w / 2, cy = this.H - y - h / 2, a = -angle * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), fx = flipH ? -1 : 1, fy = flipV ? -1 : 1;
    this.op(L.pushGraphicsState(), L.concatTransformationMatrix(c * fx, s * fx, -s * fy, c * fy, cx - c * fx * cx + s * fy * cy, cy - s * fx * cx - c * fy * cy)); fn(); this.op(L.popGraphicsState());
  }
  trace(path) {
    const L = PDFLib, H = this.H, ops = []; let at = [0, 0];
    for (const [k, ...v] of path) {
      if (k === 'M') ops.push(L.moveTo(v[0], H - v[1])); else if (k === 'L') ops.push(L.lineTo(v[0], H - v[1])); else if (k === 'C') ops.push(L.appendBezierCurve(v[0], H - v[1], v[2], H - v[3], v[4], H - v[5]));
      else if (k === 'Q') { const [cx, cy, x, y] = v; ops.push(L.appendBezierCurve(at[0] + 2 / 3 * (cx - at[0]), H - (at[1] + 2 / 3 * (cy - at[1])), x + 2 / 3 * (cx - x), H - (y + 2 / 3 * (cy - y)), x, H - y)); } else ops.push(L.closePath());
      if (v.length) at = v.slice(-2);
    }
    return ops;
  }
  see(alpha) { if (alpha >= .995) return []; this.gs ||= new Map(); const k = alpha.toFixed(2); if (!this.gs.has(k)) this.gs.set(k, this.page.node.newExtGState('EvA', this.doc.context.obj({ Type: 'ExtGState', ca: +k, CA: +k }))); return [PDFLib.setGraphicsState(this.gs.get(k))]; }
  /** fill = {hex, alpha} or {stops: [[at, hex]], angle, round}; line = {hex, alpha, w, dash} */
  shape(path, { fill, line, even } = {}) {
    const L = PDFLib, rgb = (h, f) => f(...hex2(h)), ops = this.trace(path);
    if (fill?.stops) this.blend(path, fill); else if (fill) this.op(L.pushGraphicsState(), ...this.see(fill.alpha ?? 1), rgb(fill.hex, L.setFillingRgbColor), ...ops, even ? L.fillEvenOdd() : L.fill(), L.popGraphicsState());
    if (line) this.op(L.pushGraphicsState(), ...this.see(line.alpha ?? 1), rgb(line.hex, L.setStrokingRgbColor), L.setLineWidth(line.w ?? 1), L.setLineJoin(1), ...(line.dash ? [L.setDashPattern(line.dash, 0)] : []), ...ops, L.stroke(), L.popGraphicsState());
  }
  blend(path, { stops, angle = 0, round }) {   // a smooth change of color
    const L = PDFLib, ctx = this.doc.context, X = path.flatMap(p => p.slice(1).filter((_, i) => !(i % 2))), Y = path.flatMap(p => p.slice(1).filter((_, i) => i % 2)), x0 = Math.min(...X), x1 = Math.max(...X), y0 = Math.min(...Y), y1 = Math.max(...Y), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const fns = stops.slice(1).map(([, h], i) => ({ FunctionType: 2, Domain: [0, 1], C0: hex2(stops[i][1]), C1: hex2(h), N: 1 })), a = angle * Math.PI / 180, r = (Math.abs(Math.cos(a)) * (x1 - x0) + Math.abs(Math.sin(a)) * (y1 - y0)) / 2;
    const sh = ctx.register(ctx.obj({ ShadingType: round ? 3 : 2, ColorSpace: 'DeviceRGB', Extend: [true, true], Coords: round ? [cx, this.H - cy, 0, cx, this.H - cy, Math.hypot(x1 - x0, y1 - y0) / 2] : [cx - Math.cos(a) * r, this.H - (cy - Math.sin(a) * r), cx + Math.cos(a) * r, this.H - (cy + Math.sin(a) * r)],
      Function: fns.length === 1 ? fns[0] : { FunctionType: 3, Domain: [0, 1], Functions: fns, Bounds: stops.slice(1, -1).map(s => s[0]), Encode: fns.flatMap(() => [0, 1]) } }));
    const res = this.page.node.normalizedEntries().Resources, N = L.PDFName.of; let list = res.lookup(N('Shading')); if (!(list instanceof L.PDFDict)) res.set(N('Shading'), list = ctx.obj({})); let k = 1; while (list.has(N('EvS' + k))) k++; list.set(N('EvS' + k), sh);
    this.op(L.pushGraphicsState(), ...this.trace(path), L.clip(), L.endPath(), L.PDFOperator.of('sh', [N('EvS' + k)]), L.popGraphicsState());
  }
  image(img, { x, y, w, h }, { path = null, crop = null, alpha = 1 } = {}) {
    const L = PDFLib, c = crop || { l: 0, t: 0, r: 0, b: 0 }, fw = w / Math.max(.01, 1 - c.l - c.r), fh = h / Math.max(.01, 1 - c.t - c.b), clip = path || (crop && rect(x, y, w, h));
    if (clip) this.op(L.pushGraphicsState(), ...this.trace(clip), L.clip(), L.endPath()); this.page.drawImage(img, { x: x - fw * c.l, y: this.H - (y - fh * c.t) - fh, width: fw, height: fh, opacity: alpha }); if (clip) this.op(L.popGraphicsState());
  }
}
export const rect = (x, y, w, h) => [['M', x, y], ['L', x + w, y], ['L', x + w, y + h], ['L', x, y + h], ['Z']];
const K = .5523;
export const oval = (x, y, w, h) => { const a = w / 2, b = h / 2, cx = x + a, cy = y + b; return [['M', x, cy], ['C', x, cy - b * K, cx - a * K, y, cx, y], ['C', cx + a * K, y, x + w, cy - b * K, x + w, cy], ['C', x + w, cy + b * K, cx + a * K, y + h, cx, y + h], ['C', cx - a * K, y + h, x, cy + b * K, x, cy], ['Z']]; };
/** Part of an oval, angles in degrees, clockwise from the right. */
export function arc(cx, cy, rx, ry, from, sweep) {
  const out = [], steps = Math.max(1, Math.ceil(Math.abs(sweep) / 60)), d = sweep / steps * Math.PI / 180, k = 4 / 3 * Math.tan(d / 4);
  for (let i = 0, t = from * Math.PI / 180; i < steps; i++, t += d) { const p = [Math.cos(t), Math.sin(t)], q = [Math.cos(t + d), Math.sin(t + d)]; out.push(['C', cx + rx * (p[0] - k * p[1]), cy + ry * (p[1] + k * p[0]), cx + rx * (q[0] + k * q[1]), cy + ry * (q[1] - k * q[0]), cx + rx * q[0], cy + ry * q[1]]); }
  return out;
}

/** The outline of a ready-made shape, by its Office name. Unknown ones are drawn as a plain box. */
function outline(name, x, y, w, h, adj) {
  const m = Math.min(w, h), a = (i, d) => (adj['adj' + (i || '')] ?? adj[i ? 'adj' + i : 'adj1'] ?? d) / 100000, poly = (...p) => [...p.map(([u, v], i) => [i ? 'L' : 'M', x + u, y + v]), ['Z']];
  switch (name) {
    case 'ellipse': case 'flowChartConnector': return oval(x, y, w, h);
    case 'roundRect': case 'flowChartAlternateProcess': case 'round2SameRect': case 'flowChartTerminator': case 'wedgeRoundRectCallout': {
      const r = Math.min(m / 2, name === 'flowChartTerminator' ? m / 2 : name === 'wedgeRoundRectCallout' ? m * .1667 : m * a(0, 16667)), q = r * (1 - K), low = name === 'round2SameRect' ? 0 : r, lq = low * (1 - K);
      return [['M', x + r, y], ['L', x + w - r, y], ['C', x + w - q, y, x + w, y + q, x + w, y + r], ['L', x + w, y + h - low], ['C', x + w, y + h - lq, x + w - lq, y + h, x + w - low, y + h], ['L', x + low, y + h], ['C', x + lq, y + h, x, y + h - lq, x, y + h - low], ['L', x, y + r], ['C', x, y + q, x + q, y, x + r, y], ['Z']];
    }
    case 'triangle': case 'flowChartExtract': return poly([w * a(0, 50000), 0], [w, h], [0, h]);
    case 'rtTriangle': return poly([0, 0], [w, h], [0, h]);
    case 'diamond': case 'flowChartDecision': return poly([w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]);
    case 'parallelogram': case 'flowChartInputOutput': { const s = name[0] === 'f' ? w / 5 : m * a(0, 25000); return poly([s, 0], [w, 0], [w - s, h], [0, h]); }
    case 'trapezoid': { const s = m * a(0, 25000); return poly([s, 0], [w - s, 0], [w, h], [0, h]); }
    case 'hexagon': case 'flowChartPreparation': { const s = m * a(0, 25000); return poly([s, 0], [w - s, 0], [w, h / 2], [w - s, h], [s, h], [0, h / 2]); }
    case 'octagon': { const s = m * a(0, 29289); return poly([s, 0], [w - s, 0], [w, s], [w, h - s], [w - s, h], [s, h], [0, h - s], [0, s]); }
    case 'homePlate': { const s = m * a(0, 50000); return poly([0, 0], [w - s, 0], [w, h / 2], [w - s, h], [0, h]); }
    case 'chevron': { const s = m * a(0, 50000); return poly([0, 0], [w - s, 0], [w, h / 2], [w - s, h], [0, h], [s, h / 2]); }
    case 'pentagon': return poly([w / 2, 0], [w, h * .382], [w * .81, h], [w * .19, h], [0, h * .382]);
    case 'plus': { const s = m * a(0, 25000); return poly([s, 0], [w - s, 0], [w - s, s], [w, s], [w, h - s], [w - s, h - s], [w - s, h], [s, h], [s, h - s], [0, h - s], [0, s], [s, s]); }
    case 'rightArrow': case 'leftArrow': case 'upArrow': case 'downArrow': case 'leftRightArrow': case 'upDownArrow': {
      const tall = /^(up|down)/.test(name), W = tall ? h : w, H = tall ? w : h, t = H * (1 - a(1, 50000)) / 2, s = Math.min(H * (adj.adj2 ?? 50000) / 100000, W / (/Right|Down/.test(name.slice(2)) && /^(left|up)/.test(name) ? 2 : 1));
      let p = /^(leftRight|upDown)/.test(name) ? [[0, H / 2], [s, 0], [s, t], [W - s, t], [W - s, 0], [W, H / 2], [W - s, H], [W - s, H - t], [s, H - t], [s, H]] : [[0, t], [W - s, t], [W - s, 0], [W, H / 2], [W - s, H], [W - s, H - t], [0, H - t]];
      if (/^(leftArrow|upArrow)$/.test(name)) p = p.map(([u, v]) => [W - u, v]); return poly(...(tall ? p.map(([u, v]) => [v, u]) : p));
    }
    case 'star4': case 'star5': case 'star6': case 'star8': case 'star10': case 'star12': { const k = +name.slice(4), inner = { 4: .38, 5: .382, 6: .577, 8: .75, 10: .85, 12: .75 }[k]; return poly(...Array.from({ length: k * 2 }, (_, i) => { const t = -Math.PI / 2 + i * Math.PI / k, r = i % 2 ? inner : 1; return [w / 2 + Math.cos(t) * r * w / 2, h / 2 + Math.sin(t) * r * h / 2]; })); }
    case 'wedgeRectCallout': { const tx = w / 2 + w * (adj.adj1 ?? -20833) / 100000, ty = h / 2 + h * (adj.adj2 ?? 62500) / 100000; return ty > h ? poly([0, 0], [w, 0], [w, h], [w * (tx > w / 2 ? .92 : .42), h], [tx, ty], [w * (tx > w / 2 ? .58 : .17), h], [0, h]) : ty < 0 ? poly([0, 0], [w * .17, 0], [tx, ty], [w * .42, 0], [w, 0], [w, h], [0, h]) : poly([0, 0], [w, 0], [w, h], [0, h]); }
    case 'pie': case 'arc': case 'chord': { const s = (adj.adj1 ?? (name === 'arc' ? 16200000 : 0)) / 60000, e = (adj.adj2 ?? (name === 'arc' ? 0 : 16200000)) / 60000, sw = ((e - s) % 360 + 360) % 360, cx = x + w / 2, cy = y + h / 2, st = [cx + Math.cos(s * Math.PI / 180) * w / 2, cy + Math.sin(s * Math.PI / 180) * h / 2]; return [['M', ...st], ...arc(cx, cy, w / 2, h / 2, s, sw), ...(name === 'pie' ? [['L', cx, cy], ['Z']] : name === 'chord' ? [['Z']] : [])]; }
    case 'donut': { const s = m * a(0, 25000), o = oval(x + s, y + s, w - s * 2, h - s * 2); return Object.assign([...oval(x, y, w, h), ...o], { even: true }); }
    case 'blockArc': { const s = (adj.adj1 ?? 10800000) / 60000, e = (adj.adj2 ?? 0) / 60000, t = m * (adj.adj3 ?? 25000) / 100000, sw = ((e - s) % 360 + 360) % 360 || 360, cx = x + w / 2, cy = y + h / 2, p = (d, q) => [cx + Math.cos(d * Math.PI / 180) * (w / 2 - q), cy + Math.sin(d * Math.PI / 180) * (h / 2 - q)]; return [['M', ...p(s, 0)], ...arc(cx, cy, w / 2, h / 2, s, sw), ['L', ...p(e, t)], ...arc(cx, cy, w / 2 - t, h / 2 - t, e, -sw), ['Z']]; }
    case 'can': case 'flowChartMagneticDisk': { const r = m * .125, k = r * K * 2; return [['M', x, y + r], ['C', x, y + r - k, x + w, y + r - k, x + w, y + r], ['L', x + w, y + h - r], ['C', x + w, y + h - r + k, x, y + h - r + k, x, y + h - r], ['Z']]; }
    case 'heart': return [['M', x + w / 2, y + h / 4], ['C', x + w * .708, y - h / 3, x + w * 1.53, y + h / 4, x + w / 2, y + h], ['C', x - w * .53, y + h / 4, x + w * .292, y - h / 3, x + w / 2, y + h / 4], ['Z']];
    case 'line': case 'straightConnector1': return [['M', x, y], ['L', x + w, y + h]];
    case 'bentConnector2': return [['M', x, y], ['L', x + w, y], ['L', x + w, y + h]];
    case 'bentConnector3': { const c = w * a(1, 50000); return [['M', x, y], ['L', x + c, y], ['L', x + c, y + h], ['L', x + w, y + h]]; }
    case 'curvedConnector3': { const c = w * a(1, 50000); return [['M', x, y], ['C', x + c / 2, y, x + c, y + h / 4, x + c, y + h / 2], ['C', x + c, y + h * .75, x + c + (w - c) / 2, y + h, x + w, y + h]]; }
    case 'leftBracket': case 'rightBracket': case 'leftBrace': case 'rightBrace': { const f = /^left/.test(name) ? u => x + u : u => x + w - u; return [['M', f(w), y], ['C', f(w * .3), y, f(0), y + m * .05, f(0), y + m * .1], ['L', f(0), y + h - m * .1], ['C', f(0), y + h - m * .05, f(w * .3), y + h, f(w), y + h]]; }
    default: return rect(x, y, w, h);
  }
}
/** An outline the author drew point by point. */
function ownOutline(geom, x, y, w, h) {
  const out = [];
  for (const p of subs(sub(geom, 'pathLst'), 'path')) {
    const kx = w / (n(p, 'w') || w * EMU), ky = h / (n(p, 'h') || h * EMU), at = e => [x + n(e, 'x') * kx, y + n(e, 'y') * ky]; let now = [x, y];
    for (const c of p.children) {
      const pts = subs(c, 'pt').map(at), k = c.localName;
      if (k === 'moveTo') out.push(['M', ...(now = pts[0])]); else if (k === 'lnTo') out.push(['L', ...(now = pts[0])]); else if (k === 'cubicBezTo') { out.push(['C', ...pts.flat()]); now = pts[2]; } else if (k === 'quadBezTo') { out.push(['Q', ...pts.flat()]); now = pts[1]; } else if (k === 'close') out.push(['Z']);
      else if (k === 'arcTo') { const rx = n(c, 'wR') * kx, ry = n(c, 'hR') * ky, s = n(c, 'stAng') / 60000, sw = n(c, 'swAng') / 60000, t = s * Math.PI / 180, cx = now[0] - rx * Math.cos(t), cy = now[1] - ry * Math.sin(t), z = arc(cx, cy, rx, ry, s, sw); out.push(...z); now = z.at(-1).slice(-2); }
    }
  }
  return out.length ? out : rect(x, y, w, h);
}

/* ---------------- Shapes, groups, pictures, text ---------------- */

const DASH = { dash: [4, 3], sysDash: [3, 1], dot: [1, 3], sysDot: [1, 1], lgDash: [8, 3], dashDot: [4, 3, 1, 3], lgDashDot: [8, 3, 1, 3], sysDashDot: [3, 1, 1, 1], lgDashDotDot: [8, 3, 1, 3, 1, 3] };

/** ctx = {doc, zip, w (text tools: f, L, st), pen, theme, map, rels, pics, from (looks up inherited boxes), wordText} */
export class Drawing {
  constructor(ctx) { Object.assign(this, ctx); this.pics ||= new Map(); }
  color(box, ph) { return colorOf(box, this.theme, this.map, ph); }
  async picture(id) { const r = this.rels[id]; if (!r?.path) return null; if (!this.pics.has(r.path)) this.pics.set(r.path, await embedPic(this.doc, this.zip, r.path)); return this.pics.get(r.path); }
  /** Reads a fill: a color, a blend, a picture, false for "none", or undefined when nothing is said. */
  async fill(pr, ph) {
    for (const e of pr?.children || []) {
      if (e.localName === 'noFill') return false; if (e.localName === 'solidFill') return this.color(e, ph) || undefined; if (e.localName === 'pattFill') return this.color(sub(e, 'bgClr'), ph) || undefined;
      if (e.localName === 'gradFill') { const s = subs(sub(e, 'gsLst'), 'gs').map(g => [n(g, 'pos') / 100000, this.color(g, ph)]).filter(g => g[1]).sort((a, b) => a[0] - b[0]); if (s.length < 2) return s[0]?.[1]; if (s[0][0] > 0) s.unshift([0, s[0][1]]); if (s.at(-1)[0] < 1) s.push([1, s.at(-1)[1]]); return { stops: s.map(([a, c]) => [a, c.hex]), angle: n(sub(e, 'lin'), 'ang') / 60000, round: !!sub(e, 'path'), hex: s[s.length >> 1][1].hex }; }
      if (e.localName === 'blipFill') { const b = sub(e, 'blip'), img = b && await this.picture(b.getAttributeNS(R, 'embed')), c = sub(e, 'srcRect'); return img ? { img, crop: c && { l: n(c, 'l') / 1e5, t: n(c, 't') / 1e5, r: n(c, 'r') / 1e5, b: n(c, 'b') / 1e5 }, alpha: sub(b, 'alphaModFix') ? n(sub(b, 'alphaModFix'), 'amt', 1e5) / 1e5 : 1 } : undefined; }
    }
    return undefined;
  }
  async line(ln, ref, k = 1) {
    let base = null; if (ref && +val(ref, 'idx') > 0) { const c = this.color(ref), l = this.theme.lines[+val(ref, 'idx') - 1]; if (c) base = { ...c, w: n(l, 'w', 9525) / EMU }; }
    if (!ln) return base; const f = await this.fill(ln); if (f === false) return null; const c = f || base; if (!c) return null;
    const w = Math.max(.25, (val(ln, 'w') !== null ? n(ln, 'w') / EMU : base?.w || .75) * k), d = DASH[val(sub(ln, 'prstDash'))]; return { hex: c.hex, alpha: c.alpha, w, dash: d && d.map(v => v * w), head: sub(ln, 'headEnd'), tail: sub(ln, 'tailEnd') };
  }
  arrow(kind, tip, from, l) {
    if (!kind || val(kind, 'type') === 'none' || !val(kind, 'type')) return; const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]), s = Math.max(5, l.w * 3.2), p = (d, o) => [tip[0] - Math.cos(a) * d + Math.sin(a) * o, tip[1] - Math.sin(a) * d - Math.cos(a) * o];
    if (val(kind, 'type') === 'oval') return this.pen.shape(oval(tip[0] - s / 2, tip[1] - s / 2, s, s), { fill: l }); this.pen.shape([['M', ...tip], ['L', ...p(s, s / 2)], ['L', ...p(s, -s / 2)], ['Z']], { fill: l });
  }
  /** m = {x, y, kx, ky}: where a group's own measurements land on the page. */
  boxOf(xf, m) { const o = sub(xf, 'off'), e = sub(xf, 'ext'); if (!e) return null; return { x: m.x + n(o, 'x') * m.kx, y: m.y + n(o, 'y') * m.ky, w: n(e, 'cx') * m.kx, h: n(e, 'cy') * m.ky, turn: n(xf, 'rot') / 60000, fh: /^(1|true)$/.test(val(xf, 'flipH') || ''), fv: /^(1|true)$/.test(val(xf, 'flipV') || '') }; }
  async tree(root, m, skip = () => false) {
    for (const el of root.children) {
      const k = el.localName; if (skip(el)) continue;
      try {
        if (k === 'AlternateContent') { const c = sub(el, 'Choice') || sub(el, 'Fallback'); if (c) await this.tree(c, m, skip); }
        else if (k === 'grpSp' || k === 'wgp') await this.group(el, m, skip); else if (k === 'sp' || k === 'wsp' || k === 'cxnSp') await this.shape(el, m); else if (k === 'pic') await this.pic(el, m); else if (k === 'graphicFrame') await this.frame(el, m);
      } catch (e) { console.warn('shape skipped', e); }
    }
  }
  async group(el, m, skip, box = null) {
    const xf = sub(sub(el, 'grpSpPr'), 'xfrm'), b = box || this.boxOf(xf, m); if (!b) return this.tree(el, m, skip);
    const o = sub(xf, 'chOff'), e = sub(xf, 'chExt'), cw = n(e, 'cx') || b.w * EMU, ch = n(e, 'cy') || b.h * EMU, kx = b.w / cw, ky = b.h / ch, inner = { x: b.x - n(o, 'x') * kx, y: b.y - n(o, 'y') * ky, kx, ky };
    return b.turn || b.fh || b.fv ? this.turn(b, () => this.tree(el, inner, skip)) : this.tree(el, inner, skip);
  }
  async turn(b, fn) { const L = PDFLib, cx = b.x + b.w / 2, cy = this.pen.H - b.y - b.h / 2, a = -(b.turn || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), fx = b.fh ? -1 : 1, fy = b.fv ? -1 : 1; this.pen.op(L.pushGraphicsState(), L.concatTransformationMatrix(c * fx, s * fx, -s * fy, c * fy, cx - c * fx * cx + s * fy * cy, cy - s * fx * cx - c * fy * cy)); try { await fn(); } finally { this.pen.op(L.popGraphicsState()); } }
  async pic(el, m, at = null) {
    const pr = sub(el, 'spPr'), b = at || this.boxOf(sub(pr, 'xfrm'), m) || this.from?.(el)?.box; if (!b) return; const f = await this.fill(el) , line = await this.line(sub(pr, 'ln'));
    const path = this.outlineOf(pr, b), plain = !sub(pr, 'prstGeom') || val(sub(pr, 'prstGeom'), 'prst') === 'rect'; await this.turn(b, async () => { if (f?.img) this.pen.image(f.img, b, { crop: f.crop, path: plain ? null : path, alpha: f.alpha }); if (line) this.pen.shape(path, { line }); });
  }
  outlineOf(pr, b) {
    const g = sub(pr, 'prstGeom'), c = sub(pr, 'custGeom'); if (c) return ownOutline(c, b.x, b.y, b.w, b.h);
    const adj = {}; for (const d of subs(sub(g, 'avLst'), 'gd')) adj[val(d, 'name')] = +(val(d, 'fmla') || '').replace('val ', '') || 0; return outline(val(g, 'prst') || 'rect', b.x, b.y, b.w, b.h, adj);
  }
  async shape(el, m, at = null) {
    const pr = sub(el, 'spPr'), up = this.from?.(el), b = at || this.boxOf(sub(pr, 'xfrm'), m) || up?.box; if (!b) return; const style = sub(el, 'style');
    const fr = sub(style, 'fillRef'), lr = sub(style, 'lnRef'); let fill = await this.fill(pr); for (const q of up?.prs || []) if (fill === undefined) fill = await this.fill(q);
    if (fill === undefined && +val(fr, 'idx') > 0) { const c = this.color(fr), t = this.theme.fills[+val(fr, 'idx') - 1]; fill = t && t.localName !== 'solidFill' ? await this.fill({ children: [t] }, c) || c : c; }
    let ln = sub(pr, 'ln'); for (const q of up?.prs || []) ln ||= sub(q, 'ln'); const line = await this.line(ln, lr), path = this.outlineOf(sub(pr, 'prstGeom') || sub(pr, 'custGeom') ? pr : up?.prs.find(q => sub(q, 'prstGeom') || sub(q, 'custGeom')) || pr, b), open = !path.some(p => p[0] === 'Z');
    await this.turn(b, async () => {
      if (fill?.img) this.pen.image(fill.img, b, { path, crop: fill.crop, alpha: fill.alpha }); this.pen.shape(path, { fill: open || fill?.img ? null : fill || null, line, even: path.even });
      if (line && open && path.length > 1) { const end = path.at(-1).slice(-2), pre = path.at(-1).length > 4 ? path.at(-1).slice(-4, -2) : path.at(-2).slice(-2), st = path[0].slice(1), nx = path[1].slice(1, 3); this.arrow(line.tail, end, pre, line); this.arrow(line.head, st, nx, line); }
    });
    const dark = fill?.hex || null, tone = this.color(sub(style, 'fontRef'));
    if (sub(el, 'txBody')) { const tb = sub(sub(el, 'txXfrm') ? el : null, 'txXfrm'), box = tb ? this.boxOf(tb, m) : b; await this.turn({ ...box, fh: false, fv: false }, () => this.text(sub(el, 'txBody'), box, { up, tone, shape: val(sub(pr, 'prstGeom'), 'prst') })); }
    const wt = sub(el, 'txbx', 'txbxContent'); if (wt && this.wordText) await this.turn({ ...b, fh: false, fv: false }, () => this.wordText(wt, this.inner(b, sub(el, 'bodyPr'), val(sub(pr, 'prstGeom'), 'prst')), { anchor: val(sub(el, 'bodyPr'), 'anchor') || 't', back: dark, tone }));
  }
  inner(b, bp, shape = '') {
    const l = n(bp, 'lIns', 91440) / EMU, r = n(bp, 'rIns', 91440) / EMU, t = n(bp, 'tIns', 45720) / EMU, d = n(bp, 'bIns', 45720) / EMU, q = { ellipse: [.146, .146], diamond: [.25, .25], flowChartDecision: [.25, .25], triangle: [.25, .5, 0], hexagon: [.12, .08], roundRect: [.02, .02], chevron: [.2, 0], star5: [.3, .35] }[shape] || [0, 0];
    return { x: b.x + b.w * q[0] + l, y: b.y + b.h * q[1] + t, w: Math.max(4, b.w * (1 - q[0] * 2) - l - r), h: Math.max(2, b.h * (1 - q[1] - (q[2] ?? q[1])) - t - d) };
  }
  /** Lays out the paragraphs of a text body: gives lines with their places, and the total height. */
  layout(tx, width, { up, tone, bold, hex, shrink = 1 } = {}) {
    const bps = [sub(tx, 'bodyPr'), ...(up?.bodies || []).map(t => sub(t, 'bodyPr'))].filter(Boolean), fit = sub(bps[0], 'normAutofit'), scale = n(fit, 'fontScale', 100000) / 100000 * shrink, less = n(fit, 'lnSpcReduction') / 100000;
    const lists = [...(up?.styles || []), ...(up?.bodies || []).map(t => sub(t, 'lstStyle')).reverse(), sub(tx, 'lstStyle')].filter(Boolean), nowrap = bps.map(b => val(b, 'wrap')).find(Boolean) === 'none', rows = [], count = []; let high = 0;
    for (const p of subs(tx, 'p')) {
      const pr = sub(p, 'pPr'), lvl = n(pr, 'lvl'), steps = [...lists.map(l => sub(l, `lvl${lvl + 1}pPr`) || (lvl ? null : sub(l, 'defPPr'))), pr].filter(Boolean), get = k => steps.map(s => val(s, k)).filter(v => v !== null).at(-1), kidOf = (...ks) => steps.map(s => [...s.children].find(c => ks.includes(c.localName))).filter(Boolean).at(-1);
      let look = { size: 18, color: tone?.hex || null, font: '@minor', b: !!bold }; if (hex) look.color = hex; const ours = new Set([sub(sub(tx, 'lstStyle'), `lvl${lvl + 1}pPr`), sub(sub(tx, 'lstStyle'), 'defPPr'), pr]); let toned = !tone; for (const s of steps) { if (!toned && ours.has(s)) { look.color = tone.hex; toned = true; } look = this.run(sub(s, 'defRPr'), look); } if (!toned) look.color = tone.hex; if (hex) look.color = hex; if (bold) look.b = true;
      const segs = []; for (const r of p.children) {
        if (r.localName === 'br') { segs.push({ ...this.run(sub(r, 'rPr'), look), t: '\n' }); continue; } if (r.localName !== 'r' && r.localName !== 'fld') continue;
        let t = sub(r, 't')?.textContent || ''; if (r.localName === 'fld' && val(r, 'type') === 'slidenum' && this.num) t = String(this.num); const o = this.run(sub(r, 'rPr'), look); segs.push({ ...o, t: (o.caps ? t.toUpperCase() : t).replace(/[\t\v]/g, m => (m === '\v' ? '\n' : '    ')) });
      }
      for (const s of [look, ...segs]) s.size *= scale; const said = segs.some(s => s.t.trim()), first = segs.find(s => s.t.trim()) || look, end = this.run(sub(p, 'endParaRPr'), { ...look, size: look.size / scale }); if (!said) first.size = end.size * scale;
      const left = (get('marL') ?? 0) / EMU, ind = (get('indent') ?? 0) / EMU, bu = kidOf('buNone', 'buChar', 'buAutoNum', 'buBlip'); let mark = '';
      if (bu && said && bu.localName !== 'buNone') { if (bu.localName === 'buAutoNum') { count.length = lvl + 1; count[lvl] = (count[lvl] ?? n(bu, 'startAt', 1) - 1) + 1; const c = count[lvl], ty = val(bu, 'type') || '', s = /^alphaLc/.test(ty) ? String.fromCharCode(96 + c) : /^alphaUc/.test(ty) ? String.fromCharCode(64 + c) : String(c); mark = /ParenR$/.test(ty) ? s + ')' : /ParenBoth$/.test(ty) ? `(${s})` : /Plain$/.test(ty) ? s : s + '.'; } else { const wd = /wingdings|symbol/i.test(val(kidOf('buFont'), 'typeface') || ''), c = val(bu, 'char') || '•'; mark = bu.localName === 'buBlip' ? '•' : wd ? { '§': '▪', 'Ø': '➢', 'ü': '✓', 'q': '❑', 'v': '❖', 'à': '→' }[c] || '•' : c; } } else if (!bu || bu.localName !== 'buAutoNum') count.length = Math.min(count.length, lvl);
      const buc = kidOf('buClr'), bus = kidOf('buSzPct'), mk = mark ? { ...first, u: false, s: false, t: mark, color: (buc && this.color(buc)?.hex) || first.color, size: first.size * (bus ? n(bus, 'val', 100000) / 100000 : 1), label: true, min: Math.max(-ind, 0) || first.size * .9 } : null;
      const spc = k => { const e = sub(kidOf(k)), q = kidOf(k), pct = sub(q, 'spcPct'), pts = sub(q, 'spcPts'); return pct ? { m: n(pct, 'val', 100000) / 100000 } : pts ? { p: n(pts, 'val') / 100 } : null; }, ls = spc('lnSpc'), gap = s => (s ? s.p ?? s.m * first.size * 1.2 : 0);
      const align = { ctr: 'center', r: 'right' }[get('algn')] || 'left', startX = left + Math.min(0, ind), segs2 = mk ? [mk, ...segs] : ind > 0 ? [{ ...look, t: '', label: true, min: ind }, ...segs] : segs, hang = mk ? Math.max(0, -ind) || mk.min : ind < 0 ? 0 : 0, x0 = mk ? startX : left + (ind < 0 ? ind : 0);
      const before = rows.length ? gap(spc('spcBef')) * (1 - less) : 0, lines = richLines(this.w, segs2.length ? segs2 : [{ ...first, t: '' }], nowrap ? 1e5 : Math.max(8, width - x0), hang + (ind < 0 && !mk ? -ind : 0));
      lines.forEach((ln, i) => { const nat = ln.size * Math.max(1.17, ln.nat || 1.2), h = (ls ? ls.p ?? nat * ls.m : nat) * (1 - less); high += i ? 0 : before; rows.push({ ln, x: x0 + ln.x, y: high, h, base: Math.max(h - ln.size * .24, ln.size * .7), align }); high += h; });
      high += gap(spc('spcAft'));
    }
    return { rows, high };
  }
  run(r, o) {
    o = { ...o }; if (!r) return o; const f = k => { const v = val(r, k); return v === null ? undefined : /^(1|true)$/.test(v); };
    if (val(r, 'sz')) o.size = n(r, 'sz') / 100; o.b = f('b') ?? o.b; o.i = f('i') ?? o.i; const u = val(r, 'u'), s = val(r, 'strike'), c = val(r, 'cap'), base = val(r, 'baseline'); if (u) o.u = u !== 'none'; if (s) o.s = s !== 'noStrike'; if (c) o.caps = c === 'all'; if (base !== null) o.va = Math.sign(+base) || 0;
    const fill = sub(r, 'solidFill') || sub(sub(r, 'gradFill'), 'gsLst', 'gs'), col = fill && this.color(fill); if (col) o.color = col.hex; else if (sub(r, 'hlinkClick') && !o.link) { o.color = this.theme.colors.hlink; o.u = true; } const face = val(sub(r, 'latin'), 'typeface'); if (face) o.font = face === '+mj-lt' ? '@major' : face === '+mn-lt' ? '@minor' : face; return o;
  }
  text(tx, b, opts = {}) {
    const bps = [sub(tx, 'bodyPr'), ...(opts.up?.bodies || []).map(t => sub(t, 'bodyPr'))].filter(Boolean), pick = k => bps.map(q => val(q, k)).find(v => v !== null), bp = { getAttribute: k => pick(k) ?? null };
    const vert = pick('vert'), side = vert === 'vert' || vert === 'vert270' || vert === 'eaVert', box = side ? { x: b.x + b.w / 2 - b.h / 2, y: b.y + b.h / 2 - b.w / 2, w: b.h, h: b.w } : b, inn = this.inner(box, bp, opts.shape), fits = bps.map(q => [...q.children].find(c => /Autofit$|^spAutoFit$/.test(c.localName))).find(Boolean); let { rows, high } = this.layout(tx, inn.w, opts);
    if (fits?.localName === 'normAutofit' && !val(fits, 'fontScale')) for (let s = .95; high > inn.h + 2 && s > .4; s -= .05) ({ rows, high } = this.layout(tx, inn.w, { ...opts, shrink: s }));
    const anchor = pick('anchor') || 't', top = inn.y + (anchor === 'ctr' ? (inn.h - high) / 2 : anchor === 'b' ? inn.h - high : 0); const go = () => { for (const r of rows) drawLine(this.w, r.ln, inn.x + r.x + (r.align === 'center' ? (inn.w - r.x - r.ln.w) / 2 : r.align === 'right' ? inn.w - r.x - r.ln.w : 0), this.pen.H - (top + r.y + r.base)); };
    if (side) this.pen.turned(box, vert === 'vert270' ? 270 : 90, false, false, go); else go();
  }

  /* ----- tables, charts, SmartArt ----- */
  async frame(el, m, at = null) {
    const b = at || this.boxOf(sub(el, 'xfrm'), m) || this.from?.(el)?.box, data = sub(el, 'graphic', 'graphicData') || sub(el, 'graphicData'); if (!b || !data) return;
    const tbl = sub(data, 'tbl'), ch = sub(data, 'chart'), dg = sub(data, 'relIds'); if (tbl) return this.table(tbl, b);
    if (ch) { const r = this.rels[ch.getAttributeNS(R, 'id')], f = r?.path && this.zip.file(r.path); if (f) drawChart(this, xml(await f.async('string')).documentElement, b); return; }
    if (dg) {   // SmartArt: Office keeps a drawn copy next to the data
      const r = this.rels[dg.getAttributeNS(R, 'dm')], f = r?.path && this.zip.file(r.path); if (!f) return; const ext = xml(await f.async('string')).getElementsByTagNameNS('*', 'dataModelExt')[0], d = this.rels[val(ext, 'relId')] || { path: r.path.replace(/data(\d+)\.xml$/, 'drawing$1.xml') }, file = d.path && this.zip.file(d.path); if (!file) return this.smartWords(await f.async('string'), b);
      const tree = xml(await file.async('string')).getElementsByTagNameNS('*', 'spTree')[0], keep = [this.rels, this.from]; this.rels = await relsOf(this.zip, d.path); this.from = null; try { await this.tree(tree, { x: b.x, y: b.y, kx: 1 / EMU, ky: 1 / EMU }); } finally { [this.rels, this.from] = keep; }
    }
  }
  smartWords(s, b) {   // no drawn copy: at least the words, in even boxes
    const pts = [...xml(s).getElementsByTagNameNS('*', 'pt')].filter(p => !val(p, 'type') || val(p, 'type') === 'node').map(p => sub(p, 't')).filter(t => t?.textContent.trim()); const h = b.h / Math.max(1, pts.length);
    pts.forEach((t, i) => { const q = { x: b.x + 4, y: b.y + i * h + 3, w: b.w - 8, h: h - 6 }; this.pen.shape(outline('roundRect', q.x, q.y, q.w, q.h, {}), { fill: { hex: this.theme.colors.accent1 } }); this.text(t, q, { hex: 'FFFFFF' }); });
  }
  async table(tbl, b) {
    const pr = sub(tbl, 'tblPr'), flag = k => /^(1|true)$/.test(val(pr, k) || ''), cols = subs(sub(tbl, 'tblGrid'), 'gridCol').map(c => n(c, 'w') / EMU), k = b.w && cols.length ? b.w / cols.reduce((a, v) => a + v, 0) || 1 : 1, cw = cols.map(c => c * k), styled = !!sub(pr, 'tableStyleId'), acc = this.theme.colors.accent1, soft = t => hexOf(hex2(acc).map(v => v * t + 1 - t));
    const rows = []; let y = b.y;
    for (const [ri, tr] of subs(tbl, 'tr').entries()) {
      const cells = []; let c = 0, high = n(tr, 'h') / EMU;
      for (const tc of subs(tr, 'tc')) {
        const span = n(tc, 'gridSpan', 1), w = cw.slice(c, c + span).reduce((a, v) => a + v, 0), cp = sub(tc, 'tcPr'), x = b.x + cw.slice(0, c).reduce((a, v) => a + v, 0); c++; if (/^(1|true)$/.test(val(tc, 'hMerge') || '')) continue;
        const head = styled && flag('firstRow') && !ri, own = await this.fill(cp), fill = own === undefined ? styled ? { hex: head ? acc : flag('bandRow') ? soft((ri - (flag('firstRow') ? 1 : 0)) % 2 ? .1 : .25) : soft(.1) } : null : own || null;
        const pad = { l: n(cp, 'marL', 91440) / EMU, r: n(cp, 'marR', 91440) / EMU, t: n(cp, 'marT', 45720) / EMU, b: n(cp, 'marB', 45720) / EMU }, body = sub(tc, 'txBody'), lay = body ? this.layout(body, Math.max(8, w - pad.l - pad.r), { up: this.plainText, bold: head || (styled && flag('firstCol') && c === 1), ...(head ? { tone: { hex: 'FFFFFF' } } : {}) }) : { rows: [], high: 0 };
        const cell = { x, w, fill, pad, lay, cp, rows: n(tc, 'rowSpan', 1), gone: /^(1|true)$/.test(val(tc, 'vMerge') || '') }; if (cell.rows === 1 && !cell.gone) high = Math.max(high, lay.high + pad.t + pad.b); cells.push(cell);
      }
      rows.push({ y, h: high, cells }); y += high;
    }
    for (const [i, r] of rows.entries()) for (const c of r.cells) {
      if (c.gone) continue; const h = rows.slice(i, i + c.rows).reduce((a, q) => a + q.h, 0); this.pen.shape(rect(c.x, r.y, c.w, h), { fill: c.fill, line: styled ? { hex: 'FFFFFF', w: 1 } : null });
      for (const [side, p] of [['lnL', [c.x, r.y, c.x, r.y + h]], ['lnR', [c.x + c.w, r.y, c.x + c.w, r.y + h]], ['lnT', [c.x, r.y, c.x + c.w, r.y]], ['lnB', [c.x, r.y + h, c.x + c.w, r.y + h]]]) { const l = sub(c.cp, side) && await this.line(sub(c.cp, side)); if (l) this.pen.shape([['M', p[0], p[1]], ['L', p[2], p[3]]], { line: l }); }
      const a = val(c.cp, 'anchor'), room = h - c.pad.t - c.pad.b, top = r.y + c.pad.t + (a === 'ctr' ? (room - c.lay.high) / 2 : a === 'b' ? room - c.lay.high : 0), iw = c.w - c.pad.l - c.pad.r;
      for (const q of c.lay.rows) drawLine(this.w, q.ln, c.x + c.pad.l + q.x + (q.align === 'center' ? (iw - q.x - q.ln.w) / 2 : q.align === 'right' ? iw - q.x - q.ln.w : 0), this.pen.H - (top + q.y + q.base));
    }
  }
  /** One line of plain text, for charts. at = 'left' | 'center' | 'right' */
  say(t, x, y, { size = 9, hex = '404040', b = false, at = 'left', turn = 0 } = {}) {
    const [ln] = richLines(this.w, [{ t: String(t), size, color: hex, b, font: '@minor' }], 1e5), dx = at === 'center' ? -ln.w / 2 : at === 'right' ? -ln.w : 0; const go = () => drawLine(this.w, ln, x + dx, this.pen.H - y); turn ? this.pen.turned({ x, y, w: 0, h: 0 }, turn, false, false, go) : go(); return ln.w;
  }
  wide(t, size = 9, b = false) { return richLines(this.w, [{ t: String(t), size, b, font: '@minor' }], 1e5)[0].w; }
}
