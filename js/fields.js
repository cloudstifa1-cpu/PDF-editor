// Type straight into a PDF's form boxes on the page. An answer is kept as a mark in S.annots
// ({type:'field', name, kind, value}), so Undo, tabs and "unsaved changes" work; saving puts it in the real form box.
import { S, addAnnots, setAnswer, drawAnnots as redraw } from './app.js';
import { $, openSheet, closeSheet, esc, toast } from './ui.js';
import { chooseSignature } from './signature.js';
import { marksFrom } from './marks.js';
import { boxesOn, touch, placeOf, openItems } from './redact.js';
import { Letters, isRTL } from './letters.js';
import { rulesOf, tidy, lookOf, totals } from './formulas.js';

const NS = 'http://www.w3.org/2000/svg';
const make = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };
const pen = document.createElement('canvas').getContext('2d');
const LINE = 1.39;   // the line spacing saved PDFs get, so the page looks the same before and after saving
const helvWide = (t, size) => { pen.font = '100px Helvetica,Arial,sans-serif'; return pen.measureText(t).width * size / 100; };

/** Finds the form boxes on a page (once) and keeps them in p.fields. */
export async function loadFields(p) {
  if (p.fields) return p.fields;
  const list = [], locked = [], links = [], all = await p.page.getAnnotations(), marks = marksFrom(p, all);   // locked = shown but can't be changed (only the AI Assistant reads those)
  for (const a of all) {
    if (a.subtype === 'Link' && (a.url || a.unsafeUrl || a.dest)) { const [x0, y0, x1, y1] = p.vp.convertToViewportRectangle(a.rect); links.push({ url: a.url || (a.dest ? null : a.unsafeUrl), dest: a.dest, x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }); }
    if (a.subtype !== 'Widget' || !a.fieldName || a.pushButton || a.annotationFlags & 34) continue;   // 34 = hidden or not shown
    const kind = a.fieldType === 'Tx' ? 'text' : a.checkBox ? 'check' : a.radioButton ? 'radio' : a.fieldType === 'Ch' ? 'choice' : a.fieldType === 'Sig' ? 'sign' : null;
    if (!kind) continue;
    const [x0, y0, x1, y1] = p.vp.convertToViewportRectangle(a.rect);
    (a.readOnly ? locked : list).push({ kind, id: a.id, ...rulesOf(a.actions), own: kind === 'choice' && !!(a.fieldFlags & 262144),   /* own = you may type your own answer */ name: a.fieldName, says: (a.alternativeText || '').trim(), secret: kind === 'text' && !!(a.fieldFlags & 8192),   /* 8192 = password box */
      x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0),
      on: a.exportValue || a.buttonValue, multi: !!a.multiLine, many: !!a.multiSelect, max: a.maxLen || 0, align: a.textAlignment || 0,
      turn: (p.vp.rotation - (a.rotation || 0) + 360) % 360,
      size: a.defaultAppearanceData?.fontSize || 0, options: (a.options || []).map(o => o.displayValue),
      was: kind === 'text' ? String(a.fieldValue ?? '') : kind === 'choice'
        ? (v => (a.options || []).find(o => o.exportValue === v)?.displayValue ?? v ?? '')([a.fieldValue].flat()[0]) : a.fieldValue });
  }
  p.locked = locked; p.links = links; p.marks = marks;
  p.fields = list; if ([...list, ...locked].some(f => f.calc)) S.adds ||= true;
  return list;
}

const answerOf = f => S.annots.find(a => a.type === 'field' && a.name === f.name);
const valueOf = f => { const a = answerOf(f); return a ? a.value : f.was; };

/** Boxes that add up others: works them out again after an answer changed. Goes in the same Undo step. */
let adding = Promise.resolve();
export const settled = () => adding;
export function addUp() {
  const work = order => {
    const list = totals(valueOf, order || []); if (!list.length) return;
    for (const { f, page, value } of list) { S.annots = S.annots.filter(a => a.type !== 'field' || a.name !== f.name); S.annots.push({ id: 'sum:' + f.name, type: 'field', ...answerFor(f, value, page) }); }
    redrawForms();
  };
  if (!S.adds && S.pages.every(p => p.fields)) return;
  const pdf = S.pdf, step = S.undo.length, ready = S.pages.every(p => p.fields) && S.sumOrder; if (ready) return work(S.sumOrder);
  adding = (async () => {
    for (const p of S.pages) if (!p.fields) await loadFields(p).catch(() => { p.fields ||= []; });
    S.sumOrder = (await pdf.getCalculationOrderIds().catch(() => null)) || []; if (S.pdf === pdf && S.undo.length === step) work(S.sumOrder);
  })();
}

/** The form box at a spot, or the closest one within a fingertip. */
export function fieldAt(p, x, y) {
  const slop = 12 * p.w / Math.max(1, p.svg.clientWidth || p.el.clientWidth);
  let best = null, near = slop;
  for (const f of p.fields || []) {
    const d = Math.hypot(Math.max(f.x - x, 0, x - f.x - f.w), Math.max(f.y - y, 0, y - f.y - f.h));
    if (d < near) { near = d; best = f; }
  }
  return best;
}

/** Text size and lines that fit the box: long answers get smaller instead of being cut off. */
function fit(f, text) {
  const [w, h] = f.turn % 180 ? [f.h, f.w] : [f.w, f.h];
  let size = f.size || (f.multi ? 12 : Math.min(h * .7, 14));
  if (!f.multi) {
    const s = Math.max(Math.min(5, size), Math.min(size, size * (w - 4) / Math.max(1, helvWide(text, size))));   // never too small to read
    let shown = text; if (helvWide(text, s) > w - 3) shown = text.slice(0, Math.ceil(text.length * (w - 4) / helvWide(text, s)));   // the rest is kept, just not in view
    while (shown.length > 1 && helvWide(shown, s) > w - 3) shown = shown.slice(0, -1);
    return { size: s, lines: [shown], w, h };
  }
  let lines = linesOf(w, text, size);
  while (size > 5 && lines.length * size * LINE > h - 4) lines = linesOf(w, text, size -= .5);
  return { size, lines, w, h };
}
function linesOf(boxW, text, size, wide = helvWide) {
  const out = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const next = line ? line + ' ' + word : word;
      if (line && wide(next, size) > boxW - 6) { out.push(line); line = word; } else line = next;
    }
    out.push(line);
  }
  return out;
}

/** Draws the tappable boxes and the new answers. Returns one group, or null if the page has no boxes. */
export function drawFields(p) {
  const extra = (p.locked || []).filter(f => S.tool === 'boxes' || answerOf(f)); if (!p.fields?.length && !extra.length) return null;
  const g = make('g', { class: 'fields' });
  for (const f of [...p.fields, ...extra]) {
    const a = answerOf(f);
    if (a) g.appendChild(make('rect', { x: f.x + 1, y: f.y + 1, width: Math.max(0, f.w - 2), height: Math.max(0, f.h - 2), fill: '#fff' }));
    g.appendChild(make('rect', { class: 'field-box', x: f.x, y: f.y, width: f.w, height: f.h }));
    if (!a) continue;
    if (f.kind === 'check' || f.kind === 'radio') {
      if (a.value !== f.on) continue;
      const m = Math.min(f.w, f.h), cx = f.x + f.w / 2, cy = f.y + f.h / 2;
      g.appendChild(f.kind === 'radio' ? make('circle', { class: 'field-on', cx, cy, r: m * .28, fill: '#000' })
        : make('polyline', { class: 'field-on', points: `${cx - m * .28},${cy} ${cx - m * .06},${cy + m * .24} ${cx + m * .3},${cy - m * .26}`, fill: 'none', stroke: '#000', 'stroke-width': m * .13 }));
      continue;
    }
    // drawn around the middle of the box, so answers on turned pages lie the same way as the box
    const { size, lines, w, h } = fit(f, a.look ?? a.value), x = f.align === 1 ? 0 : f.align === 2 ? w / 2 - 3 : 3 - w / 2;
    const t = make('text', { class: 'field-value', transform: `translate(${f.x + f.w / 2} ${f.y + f.h / 2}) rotate(${f.turn})`,
      y: f.multi ? 3 - h / 2 + size * .8 : size * .35, 'font-size': size, fill: '#000',
      'font-family': 'Helvetica,Arial,sans-serif', 'text-anchor': ['start', 'middle', 'end'][f.align] || 'start' });
    lines.forEach((l, i) => { const s = make('tspan', { x, dy: i ? size * LINE : 0 }); s.textContent = l || ' '; t.appendChild(s); });
    g.appendChild(t);
  }
  return g;
}

/* ---------------- Typing ---------------- */

let ed = null;   // the open typing box: {box, f, p}

/** Keeps what's in the open typing box. Called before anything else happens (Save, Undo, a tool, another box). */
export function keepTyping() {
  if (!ed) return;
  const { box, f, p } = ed; ed = null;
  const value = box.value; box.remove();
  if (value === valueOf(f)) return;
  setAnswer(textAnswer(f, value, p.num));
}
document.addEventListener('pointerdown', e => { if (ed && e.target !== ed.box) keepTyping(); }, true);

function typeIn(p, f) {
  keepTyping();
  const k = p.el.clientWidth / p.w, box = document.createElement(f.multi ? 'textarea' : 'input');
  box.className = 'field-input'; box.value = valueOf(f);
  if (f.max) box.maxLength = f.max;
  box.setAttribute('aria-label', f.name.split('.').pop());
  box.enterKeyHint = f.multi ? 'enter' : 'next'; box.autocomplete = 'off';
  // never smaller than a finger can use or an eye can read, and never off the screen
  const view = $('#viewer').getBoundingClientRect(), page = p.el.getBoundingClientRect();
  const w = Math.min(Math.max(f.w * k, 200), view.width - 16), h = Math.max(f.h * k, f.multi ? 90 : 38);
  const lo = view.left + 8 - page.left, x = Math.max(lo, Math.min(f.x * k, lo + view.width - 16 - w));
  Object.assign(box.style, { left: x + 'px', top: Math.max(0, f.y * k - (h - f.h * k) / 2) + 'px', width: w + 'px', height: h + 'px',
    fontSize: Math.max(17, Math.min(f.size || 12, 24) * k) + 'px' });
  box.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Escape') { ed = null; box.remove(); }
    else if (e.key === 'Tab' || (e.key === 'Enter' && !f.multi && !e.isComposing)) {
      e.preventDefault(); keepTyping();
      const next = nextText(p, f, e.shiftKey ? -1 : 1); if (next) typeIn(next.p, next.f);
    }
  };
  box.onblur = () => { if (ed?.box === box) keepTyping(); };
  p.el.appendChild(box); ed = { box, f, p };
  box.focus({ preventScroll: true });
  box.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (!f.multi) box.select();
}

function nextText(p, f, step) {
  const all = S.pages.flatMap(q => (q.fields || []).filter(t => t.kind === 'text').map(t => ({ p: q, f: t })));
  return all[all.findIndex(t => t.p === p && t.f === f) + step];
}

/** What a tap on a form box does. */
export async function openField(p, f) {
  if (f.kind === 'text') return typeIn(p, f);
  if (f.kind === 'check') return setAnswer({ name: f.name, kind: 'button', value: valueOf(f) === f.on ? 'Off' : f.on, page: p.num });
  if (f.kind === 'radio') { if (valueOf(f) !== f.on) setAnswer({ name: f.name, kind: 'button', value: f.on, page: p.num }); return; }
  if (f.kind === 'sign') {
    const sig = await chooseSignature(); if (!sig) return;
    const k = Math.min(f.w / sig.w, f.h / sig.h), w = sig.w * k, h = sig.h * k;
    addAnnots([{ type: 'image', page: p.num, x: f.x + (f.w - w) / 2, y: f.y + (f.h - h) / 2, w, h, src: sig.dataUrl }]);
    return toast('Signed. Use Select to move or resize it.');
  }
  if (f.many) return (await import('./forms.js')).openForms();   // several choices at once: use the full list
  const now = valueOf(f);
  const body = openSheet(`<h2>Pick one</h2>${f.own ? `<label for="ownAnswer">Or type your own answer</label><input type="text" id="ownAnswer" value="${esc(f.options.includes(now) ? '' : now)}"><button class="btn" id="useOwn">Use my answer</button>` : ''}${f.options.map((o, i) => `<button class="btn row${o === now ? ' primary' : ''}" data-o="${i}">${esc(o)}</button>`).join('')}
    <div class="actions"><button class="btn" id="none">Leave empty</button><button class="btn" id="cancel">Cancel</button></div>`);
  const pick = value => { closeSheet(); if (value !== now) setAnswer({ name: f.name, kind: 'choice', value, page: p.num }); };
  body.querySelectorAll('[data-o]').forEach(b => (b.onclick = () => pick(f.options[+b.dataset.o])));
  if (f.own) $('#useOwn', body).onclick = () => { const t = $('#ownAnswer', body).value.trim(); t ? pick(f.options.find(o => o.toLowerCase() === t.toLowerCase()) || t) : toast('Type your answer first.'); };
  $('#none', body).onclick = () => pick(''); $('#cancel', body).onclick = closeSheet;
}

/* ---------------- For the AI Assistant ---------------- */

/** The printed words that belong to a box: beside it, or right above it. */
function wordsBy(f, words, title = false) {   // title = the words in front of a row of choices, like "Size"
  const mid = f.y + f.h / 2, level = w => f.multi ? w.y < f.y + f.h && w.y + w.h > f.y : w.y - 3 < mid && w.y + w.h + 3 > mid;   // beside a tall box, the label is often at its top
  const near = (list, gap, most) => list.map(w => [gap(w), w.str]).filter(([d]) => d > -4 && d < most).sort((a, b) => a[0] - b[0])[0]?.[1];
  const left = () => near(words.filter(level), w => f.x - w.x - w.w, 250), right = () => near(words.filter(level), w => w.x - f.x - f.w, 40);
  const above = () => near(words.filter(w => w.x < f.x + f.w && w.x + w.w > f.x), w => f.y - w.y - w.h, 25);
  if (title) return (left() || '').trim().replace(/\s*[:_.]+$/, '');
  const t = f.kind === 'check' || f.kind === 'radio' ? right() || left() : left() || above();
  return (t || '').trim().replace(/\s*[:_.]+$/, '');
}

/** Every spot that must not reach the AI, per page: black boxes, password boxes, and all copies of an answer that is blacked out anywhere. */
export async function hiddenSpots() {
  const names = new Set(), all = [];
  for (const p of S.pages) {
    try { await loadFields(p); } catch { p.fields ||= []; }
    const black = boxesOn(p.num);
    for (const f of [...p.fields, ...(p.locked || [])]) { all.push([p.num, f]); if (f.secret || black.some(b => touch(f, b))) names.add(f.name); }
  }
  const spots = new Map(S.pages.map(p => [p.num, boxesOn(p.num).map(({ x, y, w, h }) => ({ x, y, w, h }))]));
  for (const [n, { name, x, y, w, h }] of all) if (names.has(name)) spots.get(n).push({ x, y, w, h });
  return { names, spots };
}

const redrawForms = () => S.pages.forEach(p => (p.fields?.length || p.locked?.length) && redraw(p));
const wordsIn = t => (t || '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];

/** Every form box once, with a readable label and its answer right now. Password boxes and anything under a black box stay out. */
async function listBoxes(hidden) {
  const seen = new Map(), blacked = new Set();   // blacked = words under black boxes: a box's own description may not repeat them
  for (const p of S.pages) {
    const black = boxesOn(p.num);
    if (black.length) {
      for (const i of (p.text || await p.page.getTextContent()).items) if (i.str?.trim() && black.some(b => touch(placeOf(p.vp, i), b))) wordsIn(i.str).forEach(w => blacked.add(w));
      for (const w of S.ocr[p.num] || []) if (black.some(b => touch(w, b))) wordsIn(w.text).forEach(t => blacked.add(t));
    }
    const all = [...(p.fields || []), ...(p.locked || [])].filter(f => f.kind !== 'sign'); if (!all.length) continue;
    const words = openItems(p, (p.text || await p.page.getTextContent()).items).filter(i => i.str?.trim()).map(i => ({ str: i.str, ...placeOf(p.vp, i) }));
    for (const f of all) {
      if (!seen.has(f.name)) seen.set(f.name, { page: p.num, boxes: [] });
      seen.get(f.name).boxes.push({ f, by: wordsBy(f, words), title: f.kind === 'radio' ? wordsBy(f, words, true) : '' });
    }
  }
  const list = [];
  for (const [name, { page, boxes }] of seen) {
    if (hidden.has(name)) continue;
    const { f, by } = boxes[0], v = valueOf(f), safe = t => !wordsIn(t).some(w => blacked.has(w));
    const says = safe(f.says) ? f.says : '', own = says || by || (safe(name.replace(/[_.-]/g, ' ')) ? name.split('.').pop() : 'a box');
    let label = own, value;
    if (f.kind === 'radio') {
      const opts = [...new Set(boxes.map(b => b.by || b.f.on))]; const title = boxes[0].title; label = (says ? says + ', ' : title && !opts.includes(title) ? title + ': ' : '') + opts.join(' / ');
      const on = boxes.find(b => b.f.on === v); value = on ? on.by || on.f.on : '(nothing picked)';
    } else if (f.kind === 'check') {   // several check boxes can share one name
      const on = boxes.filter(b => b.f.on === v); value = boxes.length > 1 && on.length ? 'checked: ' + on[0].by : on.length ? 'checked' : 'not checked';
    } else value = String(v ?? '').trim().replace(/\s*\n\s*/g, ' / ') || '(empty)';
    list.push({ name, page, boxes, f, label, value });
  }
  return list;
}

/** The form boxes and their answers as plain lines, with what was just typed. */
export async function answersForAI({ names } = { names: new Set() }) {
  let out = '', page = 0;
  for (const b of await listBoxes(names)) {
    if (b.page !== page) { page = b.page; out += `\n[Form boxes on page ${page}]\n`; }
    out += `- ${b.label}: ${b.value}\n`;
  }
  return out;
}

/** The boxes the AI may suggest answers for. info = what the AI is told; read(value) turns its suggestion into
 *  {show, answer} or {why} when it can't go in; an answer that changes nothing gives null. */
export async function boxesToFill({ names } = { names: new Set() }) {
  const out = [];
  for (const { name, page, boxes, f, label, value } of await listBoxes(names)) {
    if (f.many || S.pages[page - 1].locked?.includes(f)) continue;
    const base = { name, page }, now = valueOf(f), ons = new Map(boxes.map(b => [b.f.on, b.by || String(b.f.on)])), info = { id: out.length + 1, label, page, now: value };
    let read; const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
    if (f.kind === 'text') {
      Object.assign(info, { type: 'text' }, f.max ? { max: f.max } : {}, f.multi ? { lines: true } : {});
      read = v => {
        const t = f.multi ? v.trim() : v.trim().replace(/\s*\n\s*/g, ' '); if (!t || t === String(now ?? '')) return null;
        return f.max && t.length > f.max ? { why: `only ${f.max} letters fit` } : { show: t, answer: textAnswer(f, t, page) };
      };
    } else if (f.kind === 'check' && ons.size === 1) {
      info.type = 'checkbox';
      read = v => {
        const yes = /^(true|yes|on|x|checked|1|☑|✓)$/i.test(v.trim()), no = /^(false|no|off|unchecked|0|☐|not checked)$/i.test(v.trim()); if (!yes && !no) return { why: 'not a yes or no' };
        const to = yes ? f.on : 'Off'; return (now === f.on) === yes ? null : { show: yes ? '☑ Checked' : '☐ Not checked', answer: { ...base, kind: 'button', value: to } };
      };
    } else {
      const picks = f.kind === 'choice' ? f.options.map(o => [o, o]) : [...ons];
      Object.assign(info, { type: 'choice', options: picks.map(p => p[1]) });
      read = v => {
        if (!v.trim()) return null;
        const p = picks.find(p => same(p[1], v)) || picks.find(p => same(String(p[0]), v)) || (f.own && [v.trim(), v.trim()]); if (!p) return { why: `"${v}" is not one of the choices` };
        return p[0] === now ? null : { show: p[1], answer: { ...base, kind: f.kind === 'choice' ? 'choice' : 'button', value: p[0] } };
      };
    }
    out.push({ info, read, multi: f.multi, max: f.max, text: f.kind === 'text' });
  }
  return out;
}
/** A typed answer, with smaller letters when it wouldn't fit. */
const textAnswer = (f, text, page) => answerFor(f, f.multi ? text : tidy(f, text), page);
function answerFor(f, value, page) {
  const look = lookOf(f, value), { size } = fit(f, look);
  return { name: f.name, kind: 'text', value, page, ...(look !== value ? { look } : {}), ...(f.size && size < f.size ? { size: Math.floor(size * 2) / 2 } : {}) };
}

/** The answers on one page as text with a place, for the exports. Call hiddenSpots() first: it loads the boxes and says which names to leave out. */
export function shownAnswers(p, hidden) {
  const out = [];
  for (const f of [...(p.fields || []), ...(p.locked || [])]) {
    if (hidden.has(f.name) || f.kind === 'sign') continue;
    const v = valueOf(f), at = { x: f.x, y: f.y, w: f.w, h: f.h };
    if (f.kind === 'check') out.push({ ...at, mark: true, text: v === f.on ? '☑' : '☐' });
    else if (f.kind === 'radio') out.push({ ...at, mark: true, text: v === f.on ? '◉' : '○' });
    else if (String(v ?? '').trim()) out.push({ ...at, text: lookOf(f, v) });
  }
  return out;
}

/* ---------------- Saving ---------------- */

/** Letters no built-in font has (Chinese, Arabic, emoji…): the box shows a sharp picture of the answer, and still holds the real words. */
async function pictureLook(doc, f, a) {
  const { PDFName: N } = PDFLib, multi = f.isMultiline?.() || false, align = f.getAlignment?.() || 0;
  for (const wd of f.acroField.getWidgets()) {
    const r = wd.getRectangle(), mk = wd.dict.lookup(N.of('MK')), turn = mk?.lookup(N.of('R'))?.asNumber() || 0;
    const [w, h] = turn % 180 ? [r.height, r.width] : [r.width, r.height], k = Math.min(4, 2400 / Math.max(w, h, 1));
    const color = key => { const c = mk?.lookup(N.of(key))?.asArray?.().map(n => Math.round(n.asNumber() * 255)); return c?.length === 3 ? `rgb(${c})` : c?.length === 1 ? `rgb(${c[0]},${c[0]},${c[0]})` : null; };
    const { size, lines } = fit({ w, h, turn: 0, multi, size: a.size || 0 }, a.value), c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w * k)); c.height = Math.max(1, Math.ceil(h * k));
    const g = c.getContext('2d'); g.scale(k, k);
    if (color('BG')) { g.fillStyle = color('BG'); g.fillRect(0, 0, w, h); }
    if (color('BC')) { g.strokeStyle = color('BC'); g.strokeRect(.5, .5, w - 1, h - 1); }
    g.fillStyle = '#000'; g.font = size + 'px Helvetica,Arial,sans-serif';
    const right = align === 2 || (!align && isRTL(a.value)); g.textAlign = align === 1 ? 'center' : right ? 'right' : 'left'; g.direction = isRTL(a.value) ? 'rtl' : 'ltr';
    lines.forEach((l, i) => g.fillText(l, align === 1 ? w / 2 : right ? w - 3 : 3, multi ? 3 + size * .8 + i * size * LINE : h / 2 + size * .35));
    const png = await new Promise(ok => c.toBlob(ok, 'image/png')); c.width = 0;
    const img = await doc.embedPng(new Uint8Array(await png.arrayBuffer())), t = turn * Math.PI / 180;
    const look = doc.context.stream(`q ${w} 0 0 ${h} 0 0 cm /Im Do Q`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h],
      Matrix: [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0].map(v => +v.toFixed(5)), Resources: { XObject: { Im: img.ref } } });
    wd.setNormalAppearance(doc.context.register(look));
  }
}

/** Pages copied into a new PDF bring their form boxes but not the form itself, so answers had nowhere to go. This puts the form back together. */
export function adoptForm(doc, from) {
  const L = PDFLib, N = L.PDFName.of, ctx = doc.context, acro = doc.getForm().acroForm, shown = new Set(), roots = new Map();
  const tag = r => r.toString(), nameOf = d => d.lookup(N('T'))?.decodeText?.() ?? '';
  for (const page of doc.getPages()) for (const ref of page.node.Annots()?.asArray() || []) {
    const d = ctx.lookup(ref); if (!(d instanceof L.PDFDict) || d.lookup(N('Subtype')) !== N('Widget') || !(ref instanceof L.PDFRef)) continue;
    shown.add(tag(ref)); let top = ref;
    for (let i = 0; i < 40; i++) { const up = ctx.lookup(top).get(N('Parent')); if (!(up instanceof L.PDFRef) || !ctx.lookup(up)) break; top = up; }
    roots.set(tag(top), top);
  }
  if (!roots.size) return;
  const prune = ref => {   // forget boxes that were on pages left behind
    const kids = ctx.lookup(ref)?.lookup(N('Kids')); if (!(kids instanceof L.PDFArray)) return shown.has(tag(ref));
    for (let i = kids.size() - 1; i >= 0; i--) if (!prune(kids.get(i))) kids.remove(i);
    return kids.size() > 0;
  };
  let list = acro.dict.lookup(N('Fields')); if (!(list instanceof L.PDFArray)) { list = ctx.obj([]); acro.dict.set(N('Fields'), list); }
  const have = new Set(list.asArray().map(tag)), names = new Set(list.asArray().map(r => nameOf(ctx.lookup(r))));
  for (const [key, ref] of roots) {
    if (have.has(key)) continue;
    prune(ref); const d = ctx.lookup(ref), name = nameOf(d) || 'Box'; let n = name;
    for (let i = 2; names.has(n); i++) n = `${name} (${i})`;   // two boxes with one name would share an answer
    if (n !== nameOf(d)) d.set(N('T'), L.PDFHexString.fromText(n));
    names.add(n); list.push(ref);
  }
  const old = from?.catalog.lookup(N('AcroForm')); if (!(old instanceof L.PDFDict)) return;
  const copy = v => L.PDFObjectCopier.for(from.context, ctx).copy(v);
  if (!acro.dict.has(N('DA')) && old.lookup(N('DA'))) acro.dict.set(N('DA'), copy(old.lookup(N('DA'))));
  const dr = old.lookup(N('DR')); if (!(dr instanceof L.PDFDict)) return;
  const mine = acro.dict.lookup(N('DR')); if (!(mine instanceof L.PDFDict)) return void acro.dict.set(N('DR'), copy(dr));
  const mf = mine.lookup(N('Font')), of = dr.lookup(N('Font'));
  if (!(of instanceof L.PDFDict)) return;
  if (!(mf instanceof L.PDFDict)) return void mine.set(N('Font'), copy(of));
  for (const [k, v] of of.entries()) if (!mf.has(k)) mf.set(k, copy(from.context.lookup(v)));
}

/** A list can show one word and store another ("Texas" / "TX"). These read the shown word and store the PDF's own value. */
const optionsOf = f => f.acroField.getOptions().map(o => ({ raw: o.value, value: o.value.decodeText(), shown: (o.display || o.value).decodeText() }));
export function shownChoice(f) { const v = f.getSelected()[0]; return optionsOf(f).find(o => o.value === v)?.shown ?? v; }
export function storeChoice(form, f) {
  const v = f.getSelected()[0], all = optionsOf(f), o = all.find(o => o.shown === v);
  if (!o || o.value === v || f.getSelected().length !== 1) return;
  f.acroField.dict.set(PDFLib.PDFName.of('V'), o.raw); form.markFieldAsClean(f.ref);
}

/** Checks a long answer with the real font, which can be wider or taller than the one on screen. */
function shrink(f, a, font) {
  if (a.kind !== 'text' || !f.isMultiline() || !a.value) return;
  const declared = +/([\d.]+)\s+Tf/.exec(f.acroField.getDefaultAppearance() || '')?.[1] || 0; if (!declared) return;   // 0 = fits itself
  const boxes = f.acroField.getWidgets().map(w => { const r = w.getRectangle(), t = w.getAppearanceCharacteristics()?.getRotation() || 0; return t % 180 ? [r.height, r.width] : [r.width, r.height]; });
  const over = size => boxes.some(([w, h]) => linesOf(w, a.value, size, (t, s) => font.widthOfTextAtSize(t, s)).length * font.heightAtSize(size) * 1.2 > h - 4 - size * .5);
  let size = declared; while (size > 4 && over(size)) size -= .5;
  if (size < declared) f.setFontSize(size);
}

/** Puts the answers typed on the page into the PDF's real form boxes. */
export async function applyAnswers(doc, annots) {
  const answers = annots.filter(a => a.type === 'field'); if (!answers.length) return;
  const L = PDFLib, form = doc.getForm(), missed = [];
  if (answers.some(a => !form.getFieldMaybe(a.name))) adoptForm(doc);
  const letters = await Letters.make(doc, answers.map(a => a.kind === 'button' ? '' : a.value).join(' '));
  const helv = await doc.embedFont(L.StandardFonts.Helvetica);
  for (const a of answers) {
    try {
      const f = form.getField(a.name);
      if (a.kind === 'button') {
        const on = L.PDFName.of(a.value), off = L.PDFName.of('Off'); let hit = false;
        for (const w of f.acroField.getWidgets()) { const mine = a.value !== 'Off' && w.getOnValue() === on; hit ||= mine; w.setAppearanceState(mine ? on : off); }
        if (a.value !== 'Off' && !hit) { if (!f.check) throw new Error('no such choice'); f.check(); } else f.acroField.dict.set(L.PDFName.of('V'), on);
        continue;
      }
      if (a.kind === 'choice') { if (a.value) f.select(a.value); else f.clear(); } else { f.setText(a.look ?? a.value); if (a.size) f.setFontSize(a.size); }
      const runs = letters.runs(helv, a.value), font = runs.every(r => r.f === helv) ? helv : letters.uni.sans;
      if (runs.some(r => r.f.pic) || !font) { await pictureLook(doc, f, a); form.markFieldAsClean(f.ref); } else { shrink(f, a, font); f.updateAppearances(font); }
      if (a.kind === 'choice' && a.value) storeChoice(form, f);
      if (a.look != null) { f.acroField.dict.set(L.PDFName.of('V'), L.PDFHexString.fromText(a.value)); form.markFieldAsClean(f.ref); }   // shows "$5.00", holds 5
    } catch (e) { console.warn('field', a.name, e); missed.push(a.name.split('.').pop()); }
  }
  if (missed.length) setTimeout(() => toast('⚠ These answers could not be saved: ' + missed.join(', '), 9000), 1200);   // after the "Saved" message
}
