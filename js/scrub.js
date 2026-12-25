// Black out, second half: the blacked-out words also hide in places you don't see on the page (bookmarks, comments,
// links, form answers, attached files). This cleans them, and reports what it could not decide alone.
import { S } from './app.js';
import { placeOf, boxesOn, touch } from './redact.js';
import { wordSpots } from './pagewords.js';
import { openSheet, closeSheet, esc, $ } from './ui.js';

const COMMON = new Set('the and for with from this that are was were has have had not but you your our his her its their they she him who what when where which will would can could may page name date address phone number case total amount signed signature city state zip code yes no mr mrs ms dr of in on at to by is be or as an'.split(' '));
const flat = t => t.replace(/\s+/g, ' ').trim();
const rx = t => flat(t).split(' ').map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\u00a0]+');

/** Collects the words under the black boxes. phrases = runs of words side by side; words = single telling words (names, numbers). */
export async function blackedWords() {
  const phrases = new Set(), words = new Set();
  const take = run => {
    const t = flat(run.join(' ')).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''); if (t.length < 2) return;
    const each = t.match(/[\p{L}\p{N}][\p{L}\p{N}'’.@/-]*/gu) || [];
    if (each.length > 1) phrases.add(t);
    for (const w0 of each) { const w = w0.replace(/[.'’/-]+$/, ''); if (w.length > 2 && !COMMON.has(w.toLowerCase()) && (each.length === 1 || /\d/.test(w) || /^\p{Lu}/u.test(w))) words.add(w); }
  };
  for (const a of S.annots) if (a.type === 'redact' && a.word) { const t = flat(a.word); if (t.length > 1) phrases.add(t); }
  for (const P of S.pages) {
    const boxes = boxesOn(P.num).filter(b => !b.word); if (!boxes.length) continue;
    const spots = [];
    for (const it of (P.text ||= await P.page.getTextContent()).items) {
      if (!it.str?.trim()) continue;
      const at = placeOf(P.vp, it); spots.push(...(Math.abs(Math.sin(at.angle)) < .02 ? wordSpots(at, it.str) : [{ ...at, str: it.str }]));
    }
    for (const w of S.ocr[P.num] || []) spots.push({ str: w.text, x: w.x, y: w.y, w: w.w, h: w.h });
    for (const b of boxes) {
      let run = [], last = null;
      for (const s of spots) {
        const over = Math.min(s.x + s.w, b.x + b.w) - Math.max(s.x, b.x);
        if (!touch(s, b) || over < s.w * .4) { if (run.length) take(run); run = []; last = null; continue; }
        if (last && Math.abs(last.y - s.y) > Math.max(4, s.h * 1.8)) { take(run); run = []; }
        run.push(s.str); last = s;
      }
      if (run.length) take(run);
    }
    for (const f of [...(P.fields || []), ...(P.locked || [])]) if (boxes.some(b => touch(f, b))) {
      const a = S.annots.find(a => a.type === 'field' && a.name === f.name), v = a ? a.value : f.was;
      if (['text', 'choice'].includes(f.kind)) for (const t of [v, f.was]) if (typeof t === 'string' && t.trim()) take([t]);
    }
  }
  return { phrases: [...phrases].sort((a, b) => b.length - a.length), words: [...words] };
}

function cleaner({ phrases, words }) {
  const edge = '(?<![\\p{L}\\p{N}])', end = '(?![\\p{L}\\p{N}])', list = [...phrases.map(p => new RegExp(edge + rx(p) + end, 'giu')), ...words.map(w => new RegExp(edge + rx(w) + end, 'giu'))];
  return t => { let out = t; for (const r of list) out = out.replace(r, '█████'); return out; };
}

/** Cleans everything outside the page pictures. Returns what was taken out. */
export function scrubDoc(doc, secrets) {
  const L = PDFLib, N = L.PDFName.of, ctx = doc.context, clean = cleaner(secrets), report = { files: 0, places: 0 };
  const fix = (o, put) => {
    let t; try { t = o.decodeText(); } catch { return false; }
    let out = clean(t);
    if (/^[a-z]+:|%[0-9a-f]{2}/i.test(t)) { let d = t; try { d = decodeURIComponent(t.replace(/\+/g, ' ')); } catch {} if (clean(d) !== d) out = 'about:blank'; }   // a web address can spell it as Zelda%20Quimby
    if (out === t) return false;
    put(L.PDFHexString.fromText(out)); report.places++; return true;
  };
  const skip = new Set(['Font', 'FontDescriptor', 'Encoding', 'CMap', 'Sig'].map(n => N(n))), any = secrets.phrases.length || secrets.words.length;
  const text = o => o instanceof L.PDFString || o instanceof L.PDFHexString;
  const walk = (o, deep = 0) => {   // changes strings in place; true when something inside changed
    if (deep > 60) return false; let hit = false;
    if (o instanceof L.PDFArray) { for (let i = 0; i < o.size(); i++) { const v = o.get(i); if (text(v)) hit = fix(v, n => o.set(i, n)) || hit; else if (!(v instanceof L.PDFRef)) hit = walk(v, deep + 1) || hit; } return hit; }
    const d = o instanceof L.PDFDict ? o : o?.dict instanceof L.PDFDict ? o.dict : null; if (!d || skip.has(d.get(N('Type')))) return false;
    for (const [k, v] of d.entries()) { if (text(v)) hit = fix(v, n => d.set(k, n)) || hit; else if (!(v instanceof L.PDFRef)) hit = walk(v, deep + 1) || hit; }
    if (hit && (d.has(N('Subtype')) || d.has(N('FT')))) { d.delete(N('AP')); d.delete(N('RC')); d.delete(N('RV')); }   // the drawn copy of a comment or answer
    return hit;
  };
  if (any) {
    const form = doc.catalog.lookup(N('AcroForm')); let answers = false;
    for (const [, o] of ctx.enumerateIndirectObjects()) {
      const isField = o instanceof L.PDFDict && (o.has(N('FT')) || o.get(N('Subtype')) === N('Widget'));
      if (walk(o) && isField) {
        answers = true; const kids = o.lookup(N('Kids'));
        if (kids instanceof L.PDFArray) kids.asArray().forEach((_, i) => kids.lookup(i)?.delete?.(N('AP')));
      }
      const d = o instanceof L.PDFDict ? o : o?.dict; if (d instanceof L.PDFDict) for (const k of ['Metadata', 'PieceInfo']) d.delete(N(k));
    }
    if (answers && form instanceof L.PDFDict) form.set(N('NeedAppearances'), L.PDFBool.True);
  }
  // attached files can hold anything, so they don't come along
  const names = doc.catalog.lookup(N('Names'));
  if (names instanceof L.PDFDict && names.has(N('EmbeddedFiles'))) {
    const count = t => { const n = t?.lookup?.(N('Names')), k = t?.lookup?.(N('Kids')); return (n instanceof L.PDFArray ? n.size() / 2 : 0) + (k instanceof L.PDFArray ? k.asArray().reduce((s, _, i) => s + count(k.lookup(i)), 0) : 0); };
    report.files += count(names.lookup(N('EmbeddedFiles'))); names.delete(N('EmbeddedFiles'));
  }
  for (const k of ['AF', 'Collection']) doc.catalog.delete(N(k));
  for (const pg of doc.getPages()) {
    pg.node.delete(N('AF')); const an = pg.node.lookup(N('Annots')); if (!(an instanceof L.PDFArray)) continue;
    for (let i = an.size() - 1; i >= 0; i--) { const t = an.lookup(i)?.get?.(N('Subtype')); if ([N('FileAttachment'), N('RichMedia'), N('Screen'), N('Movie'), N('Sound')].includes(t)) { an.remove(i); report.files++; } }
  }
  return report;
}

/** Pages where the same words can still be read, because they have no black box there. */
export async function stillShown(bytes, secrets, open) {
  const out = []; if (!secrets.phrases.length && !secrets.words.length) return out;
  const pdf = await open(bytes);
  try {
    const list = [...secrets.phrases, ...secrets.words.filter(w => !secrets.phrases.some(p => p.includes(w)))].map(t => ({ t, r: new RegExp('(?<![\\p{L}\\p{N}])' + rx(t) + '(?![\\p{L}\\p{N}])', 'iu'), pages: [] }));
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n), t = (await page.getTextContent()).items.map(i => (i.str || '') + (i.hasEOL ? ' ' : '')).join(''); page.cleanup();
      for (const l of list) if (l.r.test(t)) l.pages.push(n);
    }
    out.push(...list.filter(l => l.pages.length).map(({ t, pages }) => ({ t, pages })));
  } finally { pdf.destroy(); }
  return out;
}

/** After saving: says plainly what Black out did. Returns false when a short message is enough. */
export function scrubNews() {
  const r = S.scrub; S.scrub = null; if (!r || (!r.files && !r.still.length)) return false;
  const where = p => (p.length === 1 ? 'page ' : 'pages ') + p.slice(0, 8).join(', ') + (p.length > 8 ? '…' : '');
  const body = openSheet(`<h2>Black out: please read</h2>
    <p>The words under your black boxes are gone from the saved copy. They were also taken out of bookmarks, comments and links. Your original file still has them.</p>
    ${r.files ? `<p><b>${r.files} attached ${r.files === 1 ? 'file was' : 'files were'} left out</b> of the saved copy, because attached files can hold the same private words.</p>` : ''}
    ${r.still.length ? `<p><b>These still show somewhere else:</b></p>${r.still.slice(0, 8).map(s => `<p>“${esc(s.t)}” on ${where(s.pages)}</p>`).join('')}<p>To cover them all, use ⋮ → Black out a word, then save again.</p>` : ''}
    <div class="actions"><button class="btn primary" id="okScrub">OK</button></div>`);
  $('#okScrub', body).onclick = closeSheet; return true;
}
