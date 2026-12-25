// A page's words the way it looks right now: the PDF's own words, plus form answers and words typed on top,
// minus words that were covered or changed. Used by the exports (js/convert.js), Reading mode and the AI Assistant.
import { S } from './app.js';
import { openItems, openWords, placeOf, boxesOn, touch } from './redact.js';
import { hiddenSpots, shownAnswers } from './fields.js';

/** Words from the Text tool on one page, one entry per line, without any that sit under a black box. */
function typedBits(P) {
  const out = [], black = boxesOn(P.num);
  for (const a of S.annots) {
    if (a.page !== P.num || a.type !== 'text' || !a.text.trim()) continue;
    a.text.split('\n').forEach((text, i) => text.trim() && out.push({ text, x: a.x, y: a.y + i * a.size * 1.2, w: text.length * a.size * .5, h: a.size, size: a.size }));
  }
  return out.filter(e => !black.some(b => touch(e, b)));
}

/** For scanned pages: the words read from the picture that still show, and what was typed on top (as plain text). */
export const scanWords = P => (openWords(P.num, S.ocr[P.num]) || []).filter(w => !coversOn(P).some(c => touch(w, c)));
export const typedOn = P => typedBits(P).map(e => e.text).join('\n');
export const coversOn = P => S.annots.filter(a => a.page === P.num && a.type === 'whiteout');

const pen = document.createElement('canvas').getContext('2d');
/** Splits a level piece of text into words with their places (guessed from letter widths). */
export function wordSpots(at, str) {
  pen.font = '100px Helvetica,Arial,sans-serif'; const full = pen.measureText(str).width || 1;
  return [...str.matchAll(/\S+/g)].map(m => ({ i: m.index, str: m[0], x: at.x + at.w * pen.measureText(str.slice(0, m.index)).width / full, w: at.w * pen.measureText(m[0]).width / full, y: at.y, h: at.h }));
}
/** Returns text pieces in the same shape as pdf.js gives them, so paragraphs() and tableFromText() can read them.
 *  answers: false leaves out the form boxes (the AI Assistant gets those as a list of its own). */
export async function wordsNow(P, { answers = true } = {}) {
  const raw = (P.text || await P.page.getTextContent()).items, own = openItems(P, raw);
  if (!raw.some(i => i.str?.trim())) return own;   // a scan: it gets read from its picture, answers and all
  const black = boxesOn(P.num), covers = coversOn(P);
  const add = answers ? shownAnswers(P, (await hiddenSpots()).names).map(a => ({ ...a, field: true })) : [];
  add.push(...typedBits(P));
  const extra = add.filter(e => !black.some(b => touch(e, b))).sort((a, b) => a.y - b.y || a.x - b.x);
  if (!extra.length && !covers.length) return own;

  // lines of pieces, in the PDF's own reading order
  const lines = []; let line = null;
  for (const it of own) {
    if (!('str' in it)) continue;
    if (!line) lines.push(line = { bits: [], apart: false });
    const at = placeOf(P.vp, it), size = at.w * at.h || 1;
    const gone = it.str.trim() && covers.some(c => Math.max(0, Math.min(at.x + at.w, c.x + c.w) - Math.max(at.x, c.x)) * Math.max(0, Math.min(at.y + at.h, c.y + c.h) - Math.max(at.y, c.y)) > size * .55);
    let str = gone ? '' : it.str;
    if (str.trim() && Math.abs(Math.sin(at.angle)) < .02) for (const w of wordSpots(at, str).reverse()) {   // only some words of a longer piece are covered
      const hid = covers.some(c => Math.min(w.x + w.w, c.x + c.w) - Math.max(w.x, c.x) > w.w / 2 && Math.min(at.by, c.y + c.h) - Math.max(at.by - at.size * .7, c.y) > at.size * .35);
      if (hid) str = str.slice(0, w.i) + str.slice(w.i + w.str.length).replace(/^\s/, '');
    }
    line.bits.push({ it: { ...it, str, hasEOL: false }, at, real: !!it.str.trim(), gone });
    if (it.hasEOL) line = null;
  }

  const piece = (e, text, like) => {
    const [px, py] = P.vp.convertToPdfPoint(e.x, e.y + e.h * .75), s = e.size || Math.min(12, e.h * .7);
    const t = like ? [...like.it.transform] : [s, 0, 0, s, px, py]; t[4] = px;
    return { it: { str: text, width: text.length * s * .5, height: s, transform: t, hasEOL: false }, at: { x: e.x, y: e.y, w: e.w, h: e.h }, real: true, extra: true };
  };
  for (const e of extra) {
    const [text, ...more] = e.text.split('\n').filter(t => t.trim()), mid = e.y + e.h / 2;
    let best = null, home = null;
    for (const l of lines) l.bits.forEach((b, i) => {
      if (!b.real || b.at.y - 3 > mid || b.at.y + b.at.h + 3 < mid) return;
      const left = e.x - b.at.x - b.at.w, right = b.at.x - e.x - e.w;
      const over = b.gone && touch(e, b.at), gap = over ? -99 : e.mark ? (right > -4 && right < 40 ? right : left > -4 && left < 250 ? left + 1000 : NaN) : left > -4 && left < 250 ? left : NaN;
      if (gap < (best?.gap ?? Infinity)) best = { gap, l, i, b, before: e.mark && right > -4 && right < 40 };
    });
    if (best) {
      const { l, i, b, before } = best, near = l.bits[i].it.str;
      l.bits.splice(before ? i : i + 1, 0, piece(e, before ? text + ' ' : (/\s$/.test(near) || b.gone ? '' : ' ') + text, b));
      if (e.field) l.apart = true;
      home = l;
    } else {   // no words beside it: its own line, below the closest words above
      let low = -Infinity;
      for (const l of lines) for (const b of l.bits) if (b.real && b.at.y + b.at.h / 2 < mid && b.at.y > low) { low = b.at.y; home = l; }
      const l = { bits: [piece(e, text)], apart: true }; lines.splice(home ? lines.indexOf(home) + 1 : 0, 0, l); home = l;
    }
    more.forEach((t, i) => { const l = { bits: [piece({ ...e, y: e.y + (i + 1) * 13 }, t)], apart: true }; lines.splice(lines.indexOf(home) + 1, 0, l); home = l; });
  }

  const out = [], blank = l => ({ ...l.bits[0].it, str: '', width: 0, hasEOL: true });
  for (const l of lines) {
    if (l.bits.some(b => b.gone) && !l.bits.some(b => b.it.str.trim())) continue;   // everything on this line was covered
    if (l.apart) out.push(blank(l));
    l.bits.forEach((b, i) => out.push({ ...b.it, ...(b.extra ? { extra: true } : {}), hasEOL: i === l.bits.length - 1 }));
    if (l.apart) out.push(blank(l));
  }
  return out;
}
