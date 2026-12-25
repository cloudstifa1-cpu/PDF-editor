// Keeps the look of a PDF's own text when you change it: color, bold, slant, kind of letters, and the background.
import { decodeStream } from './takeout.js';

export const FACES = { sans: 'Helvetica,Arial,sans-serif', serif: '"Times New Roman",Times,serif', mono: '"Courier New",Courier,monospace' };
export const cssFont = (a, size) => `${a.ital ? 'italic ' : ''}${a.bold ? 'bold ' : ''}${size}px ${FACES[a.face] || FACES.sans}`;
export function standardName(a) {
  const F = PDFLib.StandardFonts, b = !!a.bold, i = !!a.ital;
  return a.face === 'serif' ? (b ? i ? F.TimesRomanBoldItalic : F.TimesRomanBold : i ? F.TimesRomanItalic : F.TimesRoman)
    : a.face === 'mono' ? (b ? i ? F.CourierBoldOblique : F.CourierBold : i ? F.CourierOblique : F.Courier)
      : (b ? i ? F.HelveticaBoldOblique : F.HelveticaBold : i ? F.HelveticaOblique : F.Helvetica);
}

/** What the text in a box looks like: {face, bold, ital, orig, color, bg}. box is in page points. */
export async function styleAt(p, fontName, box) {
  const out = { face: 'sans', bold: false, ital: false, orig: null, color: '#000000', bg: '#ffffff' };
  try {
    if (!p.rendered) await p.page.getOperatorList();
    const f = p.page.commonObjs.has(fontName) ? p.page.commonObjs.get(fontName) : null, n = f?.name || '';
    if (f) { out.orig = n; out.bold = !!(f.bold || f.black) || /bold|black|heavy|semibold|demi/i.test(n); out.ital = !!f.italic || /ital|obli/i.test(n); out.face = f.isMonospace || /courier|mono|consol/i.test(n) ? 'mono' : /sans|arial|helvet|calibri|verdana|tahoma|roboto/i.test(n) ? 'sans' : f.isSerifFont || /times|serif|roman|georgia|garamond|cambria|book|minion/i.test(n) ? 'serif' : 'sans'; }
  } catch (e) { console.warn('font', e); }
  try {
    const k = Math.min(4, 1600 / Math.max(box.w, 1)), c = document.createElement('canvas'); c.width = Math.max(1, Math.ceil(box.w * k)); c.height = Math.max(1, Math.ceil(box.h * k));
    const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    await p.page.render({ canvasContext: g, viewport: p.page.getViewport({ scale: k, offsetX: -box.x * k, offsetY: -box.y * k }), background: 'rgba(0,0,0,0)' }).promise;
    const d = g.getImageData(0, 0, c.width, c.height).data, bins = new Map(); c.width = 0;
    for (let i = 0; i < d.length; i += 4) { const key = (d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4; let b = bins.get(key); if (!b) bins.set(key, b = { n: 0, r: 0, g: 0, b: 0 }); b.n++; b.r += d[i]; b.g += d[i + 1]; b.b += d[i + 2]; }
    const all = [...bins.values()].map(b => ({ n: b.n, c: [b.r / b.n, b.g / b.n, b.b / b.n] })).sort((a, b) => b.n - a.n), bg = all[0], far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), least = d.length / 4 * .004;
    const hex = v => '#' + v.map(x => Math.round(x).toString(16).padStart(2, '0')).join('');
    const ink = all.slice(1).filter(b => b.n > least).sort((a, b) => far(b.c, bg.c) - far(a.c, bg.c))[0];
    out.bg = hex(bg.c); if (ink && far(ink.c, bg.c) > 40) out.color = hex(ink.c);
  } catch (e) { console.warn('color', e); }
  return out;
}

/* ---------------- The PDF's own font, when it has every letter that's needed ---------------- */

const u16 = h => { let s = ''; for (let i = 0; i + 3 < h.length; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); return s; };
function lettersOf(font) {
  const N = PDFLib.PDFName.of, map = new Map(), tu = font.lookup(N('ToUnicode')), two = font.lookup(N('Subtype')) === N('Type0');
  if (two && font.lookup(N('Encoding')) !== N('Identity-H')) return null;
  if (tu?.dict) {
    const t = decodeStream(tu);
    for (const m of t.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const q of m[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi)) { const ch = u16(q[2]); if (!map.has(ch)) map.set(ch, q[1]); }
    for (const m of t.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) for (const q of m[1].matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(?:<([0-9a-f]+)>|\[([^\]]*)\])/gi)) {
      const a = parseInt(q[1], 16), b = parseInt(q[2], 16), len = q[1].length; if (b - a > 65535) continue;
      const list = q[4] ? [...q[4].matchAll(/<([0-9a-f]+)>/gi)].map(x => u16(x[1])) : null, base = q[3] ? u16(q[3]) : '';
      for (let c = a; c <= b; c++) { const ch = list ? list[c - a] : base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + c - a); if (ch && !map.has(ch)) map.set(ch, c.toString(16).padStart(len, '0')); }
    }
    return { map, two };
  }
  if (two) return null;
  const enc = font.lookup(N('Encoding')), whole = !/^\/[A-Z]{6}\+/.test(String(font.get(N('BaseFont'))));   // a full font with everyday letter codes
  if (enc !== N('WinAnsiEncoding') || !whole) return null;
  const win = new TextDecoder('windows-1252'); for (let c = 32; c < 256; c++) map.set(win.decode(new Uint8Array([c])), c.toString(16).padStart(2, '0'));
  return { map, two };
}

/** Draws changed text with the font the page already uses. Returns false when a letter is missing, so a look-alike is used. */
export function drawOriginal(doc, pg, a, spots, angle) {
  if (!a.orig) return false;
  const L = PDFLib, N = L.PDFName.of, res = pg.node.Resources(), list = res?.lookup(N('Font')); if (!(list instanceof L.PDFDict)) return false;
  const plain = s => String(s).replace(/^\//, '').replace(/^[A-Z]{6}\+/, '').toLowerCase(), want = plain(a.orig);
  for (const [key] of list.entries()) {
    const f = list.lookup(key); if (!(f instanceof L.PDFDict) || plain(f.lookup(N('BaseFont'))?.decodeText?.() || '') !== want) continue;
    let k; try { k = lettersOf(f); } catch { k = null; } if (!k) continue;
    const need = [...new Set(a.text.replace(/\s/g, ''))]; if (need.some(c => !k.map.has(c))) continue;
    const n = v => +v.toFixed(3), [r, g, b] = [1, 3, 5].map(i => n(parseInt(a.color.slice(i, i + 2), 16) / 255)), co = Math.cos(angle), si = Math.sin(angle);
    const space = k.map.get(' '), gap = a.face === 'mono' ? -600 : -270;
    const run = t => { let out = '', hex = ''; for (const c of t) { if (c === ' ' && !space) { if (hex) out += `<${hex}>`; hex = ''; out += ` ${gap} `; } else hex += k.map.get(c) || ''; } return `[${out}${hex ? `<${hex}>` : ''}] TJ`; };
    const body = spots.map(s => `${n(co)} ${n(si)} ${n(-si)} ${n(co)} ${n(s.x)} ${n(s.y)} Tm ${run(s.t)}`).join('\n');
    const st = doc.context.register(doc.context.flateStream(`q BT ${r} ${g} ${b} rg 0 Tr 0 Tc 0 Tw 100 Tz 0 Ts ${key.toString()} ${n(a.size)} Tf\n${body} ET Q`));
    pg.node.wrapContentStreams(doc.context.getPushGraphicsStateContentStream(), doc.context.getPopGraphicsStateContentStream()); pg.node.addContentStream(st);
    return true;
  }
  return false;
}
