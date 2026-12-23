// Type straight into a PDF's form boxes on the page. An answer is kept as a mark in S.annots
// ({type:'field', name, kind, value}), so Undo, tabs and "unsaved changes" work; saving puts it in the real form box.
import { S, addAnnots, setAnswer } from './app.js';
import { $, openSheet, closeSheet, esc, toast } from './ui.js';
import { chooseSignature } from './signature.js';
import { Letters, isRTL } from './letters.js';

const NS = 'http://www.w3.org/2000/svg';
const make = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; };
const pen = document.createElement('canvas').getContext('2d');
const LINE = 1.39;   // the line spacing saved PDFs get, so the page looks the same before and after saving
const helvWide = (t, size) => { pen.font = '100px Helvetica,Arial,sans-serif'; return pen.measureText(t).width * size / 100; };

/** Finds the form boxes on a page (once) and keeps them in p.fields. */
export async function loadFields(p) {
  if (p.fields) return p.fields;
  const list = [];
  for (const a of await p.page.getAnnotations()) {
    if (a.subtype !== 'Widget' || !a.fieldName || a.readOnly || a.pushButton || a.annotationFlags & 34) continue;   // 34 = hidden or not shown
    const kind = a.fieldType === 'Tx' ? 'text' : a.checkBox ? 'check' : a.radioButton ? 'radio' : a.fieldType === 'Ch' ? 'choice' : a.fieldType === 'Sig' ? 'sign' : null;
    if (!kind) continue;
    const [x0, y0, x1, y1] = p.vp.convertToViewportRectangle(a.rect);
    list.push({ kind, name: a.fieldName, x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0),
      on: a.exportValue || a.buttonValue, multi: !!a.multiLine, many: !!a.multiSelect, max: a.maxLen || 0, align: a.textAlignment || 0,
      turn: (p.vp.rotation - (a.rotation || 0) + 360) % 360,
      size: a.defaultAppearanceData?.fontSize || 0, options: (a.options || []).map(o => o.displayValue),
      was: kind === 'text' ? String(a.fieldValue ?? '') : kind === 'choice'
        ? (v => (a.options || []).find(o => o.exportValue === v)?.displayValue ?? v ?? '')([a.fieldValue].flat()[0]) : a.fieldValue });
  }
  return (p.fields = list);
}

const answerOf = f => S.annots.find(a => a.type === 'field' && a.name === f.name);
const valueOf = f => { const a = answerOf(f); return a ? a.value : f.was; };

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
  if (!f.multi) return { size: Math.min(size, size * (w - 4) / Math.max(1, helvWide(text, size))), lines: [text], w, h };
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
  if (!p.fields?.length) return null;
  const g = make('g', { class: 'fields' });
  for (const f of p.fields) {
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
    const { size, lines, w, h } = fit(f, a.value), x = f.align === 1 ? 0 : f.align === 2 ? w / 2 - 3 : 3 - w / 2;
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
  const { size } = fit(f, value);
  setAnswer({ name: f.name, kind: 'text', value, page: p.num, ...(f.size && size < f.size ? { size: Math.floor(size * 2) / 2 } : {}) });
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
  const body = openSheet(`<h2>Pick one</h2>${f.options.map((o, i) => `<button class="btn row${o === now ? ' primary' : ''}" data-o="${i}">${esc(o)}</button>`).join('')}
    <div class="actions"><button class="btn" id="none">Leave empty</button><button class="btn" id="cancel">Cancel</button></div>`);
  const pick = value => { closeSheet(); if (value !== now) setAnswer({ name: f.name, kind: 'choice', value, page: p.num }); };
  body.querySelectorAll('[data-o]').forEach(b => (b.onclick = () => pick(f.options[+b.dataset.o])));
  $('#none', body).onclick = () => pick(''); $('#cancel', body).onclick = closeSheet;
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
      if (a.kind === 'choice') { if (a.value) f.select(a.value); else f.clear(); } else { f.setText(a.value); if (a.size) f.setFontSize(a.size); }
      const runs = letters.runs(helv, a.value), font = runs.every(r => r.f === helv) ? helv : letters.uni.sans;
      if (runs.some(r => r.f.pic) || !font) { await pictureLook(doc, f, a); form.markFieldAsClean(f.ref); } else { shrink(f, a, font); f.updateAppearances(font); }
    } catch (e) { console.warn('field', a.name, e); missed.push(a.name.split('.').pop()); }
  }
  if (missed.length) toast('Could not fill: ' + missed.join(', '), 6000);
}
