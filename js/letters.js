// Letters the built-in PDF fonts don't have. Greek, Russian and other European letters use real fonts (searchable).
// Everything else (Chinese, Japanese, Arabic, Hebrew, emoji…) is drawn with the device's own fonts as a sharp picture.
import { loadScript } from './ui.js';
import { ghostText } from './ghost.js';

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
export const CJK = /[\u1100-\u11FF\u2E80-\u9FFF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u{20000}-\u{3FFFF}]/u;
const JOIN = /[\p{M}\u200C\u200D\uFE00-\uFE0F\u{1F3FB}-\u{1F3FF}]/u;
const WIN = new Set('\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178');   // extra letters every built-in font has
const swap = { '\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"', '\u00AD': '', '\u200B': '', '\uFEFF': '', '\u200E': '', '\u200F': '', '\u2028': ' ', '\u2009': ' ', '\u202F': ' ', '\u2002': ' ', '\u2003': ' ', '\u2010': '-', '\u2011': '-', '\u2212': '-' };
const files = {};
const fetchFont = n => files[n] ||= fetch(new URL('../vendor/letters/' + n + '.ttf', import.meta.url)).then(r => { if (!r.ok) throw new Error('font'); return r.arrayBuffer(); }).catch(e => { delete files[n]; throw e; });

export class Letters {
  /** sample = all the text that will be drawn; fonts are only loaded when it needs them. */
  static async make(doc, sample = '') {
    const L = new Letters(); L.doc = doc; L.uni = {}; L.later = []; L.faces = new Map();
    const odd = new Set([...sample].filter(c => c > '~' && !L.std(c)));
    if ([...odd].some(c => /[\u0100-\u058F\u1E00-\u1FFF\u20A0-\u20CF\u2116\u2122]/.test(c))) {
      try {
        await loadScript('vendor/letters/fontkit.min.js'); doc.registerFontkit(window.fontkit);
        const get = async n => doc.embedFont(await fetchFont(n), { subset: true });
        L.uni = { sans: await get('sans'), 'sans-bold': await get('sans-bold'), serif: await get('serif'), 'serif-bold': await get('serif-bold') };
        L.has = new Set(L.uni.sans.getCharacterSet()); const s = new Set(L.uni.serif.getCharacterSet()); for (const c of L.has) if (!s.has(c)) L.has.delete(c);
      } catch (e) { console.warn('letters', e); L.uni = {}; }   // offline the first time: fall back to pictures
    }
    return L;
  }
  std(c) { return (c >= ' ' && c <= '~') || (c >= '\u00A0' && c <= '\u00FF' && c !== '\u00AD') || WIN.has(c); }
  look(font) { const n = font.name || ''; return { serif: /Times|Caladea|Gelasio/.test(n), mono: /Courier/.test(n), bold: /Bold/.test(n), ital: /Oblique|Italic/.test(n) }; }
  uniOf(font) { const l = this.look(font); return this.uni[(l.serif ? 'serif' : 'sans') + (l.bold ? '-bold' : '')]; }
  face(font) {                                             // stand-in "font" that measures letters drawn as pictures
    let f = this.faces.get(font); if (f) return f;
    const l = this.look(font), css = `${l.ital ? 'italic ' : ''}${l.bold ? 'bold ' : ''}100px ${l.serif ? 'serif' : l.mono ? 'monospace' : 'sans-serif'}`;
    this.pen ||= document.createElement('canvas').getContext('2d'); const pen = this.pen;
    f = { pic: true, css, name: 'pic ' + css, widthOfTextAtSize: (t, size) => { pen.font = css; return pen.measureText(t).width * size / 100; } };
    this.faces.set(font, f); return f;
  }
  /** Splits text into runs that share a font: [{t, f}]. */
  runs(font, text) {
    const out = []; let last = null;
    for (const c0 of String(text)) {
      let c = c0, kind;
      if (last && last.kind === 2 && (JOIN.test(c) || (c === ' ' && RTL.test(last.t)))) { last.t += c; continue; }
      if ((c >= ' ' && c <= '~' || this.std(c)) && (!font.evHas || font.evHas.has(c.codePointAt(0)))) kind = 0;
      else if (c in swap && !this.std(c)) { c = swap[c]; kind = 0; if (!c) continue; }
      else if (c < ' ') continue;
      else if (this.has?.has(c.codePointAt(0)) && !RTL.test(c)) kind = 1;
      else kind = 2;
      if (kind === 0 && last?.kind === 1 && /[\s.,;:!?()\-]/.test(c)) kind = 1;   // keep punctuation with the word
      if (last && last.kind === kind) last.t += c; else out.push(last = { kind, t: c, f: kind === 0 ? font : kind === 1 ? this.uniOf(font) : this.face(font) });
    }
    return out;
  }
  width(font, text, size) { return this.runs(font, text).reduce((a, r) => a + r.f.widthOfTextAtSize(r.t, size), 0); }
  /** Something wrap() can measure with. */
  ruler(font) { return { widthOfTextAtSize: (t, s) => this.width(font, t, s) }; }
  text(page, text, { x, y, size, font, color, rotate }) {
    const a = rotate ? rotate.angle * Math.PI / 180 : 0;
    for (const r of this.runs(font, text)) {
      const w = r.f.widthOfTextAtSize(r.t, size);
      if (r.f.pic) this.pic(page, r.t, { x, y, w, size, f: r.f, color, rotate }); else if (r.t) page.drawText(r.t, { x, y, size, font: r.f, color, ...(rotate ? { rotate } : {}) });
      x += Math.cos(a) * w; y += Math.sin(a) * w;
    }
  }
  pic(page, t, o) { if (t.trim()) this.later.push({ page, t, ...o }); }
  /** Draws the waiting picture letters. Call once before saving. */
  async finish() {
    const made = new Map(), { rgb } = PDFLib;
    for (const p of this.later) {
      const c = p.color || rgb(0, 0, 0), css = `rgb(${[c.red, c.green, c.blue].map(v => Math.round(v * 255)).join()})`, k = Math.min(4, 2400 / Math.max(1, p.w), 400 / p.size), key = [p.t, p.f.css, css, Math.round(p.size * 4)].join('|');
      let im = made.get(key);
      if (!im) {
        const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.ceil((p.w + p.size * 0.3) * k)); cv.height = Math.ceil(p.size * 1.6 * k);
        const g = cv.getContext('2d'); g.font = p.f.css.replace('100px', p.size * k + 'px'); g.fillStyle = css; g.direction = RTL.test(p.t) ? 'rtl' : 'ltr'; g.textAlign = 'left'; g.fillText(p.t, p.size * 0.1 * k, p.size * 1.15 * k);
        const blob = await new Promise(r => cv.toBlob(r, 'image/png')); im = { img: await this.doc.embedPng(new Uint8Array(await blob.arrayBuffer())), w: cv.width / k, h: cv.height / k }; cv.width = 0; made.set(key, im);
      }
      const a = p.rotate ? p.rotate.angle * Math.PI / 180 : 0, dx = -p.size * 0.1, dy = p.size * 1.15 - im.h;   // from the text's start to the picture's corner
      p.page.drawImage(im.img, { x: p.x + dx * Math.cos(a) - dy * Math.sin(a), y: p.y + dx * Math.sin(a) + dy * Math.cos(a), width: im.w, height: im.h, ...(p.rotate ? { rotate: p.rotate } : {}) });
      ghostText(this.doc, p.page, p.t, { x: p.x, y: p.y, size: p.size, w: p.w, angle: a });   // so picture letters can be searched and copied
    }
    this.later = [];
  }
}
export const isRTL = t => { const m = /[A-Za-z\u00C0-\u05FF\u0600-\u08FF\uFB1D-\uFDFF]/.exec(t || ''); return !!m && RTL.test(m[0]); };
export { RTL };
