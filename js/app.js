// PDF Editor — main viewer + annotation tools. Everything runs locally in the browser.
import * as pdfjsLib from '../vendor/pdf.min.mjs';
import { $, toast, busy, openSheet, closeSheet, esc, swatchesHtml, wireSwatches,
         downloadBytes, loadImageFile, nativeShare, native } from './ui.js';
import { buildPdf } from './export.js';
import { isOffice, officeToPdf, pdfName } from './office.js';
import { initLock, openVault, isLockedFile, openLockedFile } from './vault.js';
import { openForms } from './forms.js';
import { FACES, cssFont, styleAt } from './textstyle.js';
import { markAt, adopt, markSheet, openComments, goneOn } from './marks.js';
import { openFind, closeFind, openBookmarks, linkAt, followLink, wordLayer, dropWords, copyPicked, copyPage } from './find.js';
import { remember, forget, newId, offerBack, setKeeper } from './autosave.js';
import { loadFields, fieldAt, drawFields, openField, keepTyping, addUp, settled } from './fields.js';
import { openReader } from './reader.js';
import { openOcr } from './ocr.js';
import { openCreate } from './create.js';
import { chooseSignature } from './signature.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
export { pdfjsLib };

const NS = 'http://www.w3.org/2000/svg';
const DPR = Math.min(window.devicePixelRatio || 1, 2);
const MAX_CANVAS_PIXELS = 4e6;          // keeps memory low on 2 GB phones
const MAX_PAGE_CSS_WIDTH = 900;         // readable width on desktop

/** App state. Annotation coords are PDF points, origin top-left of the displayed page. */
export const S = {
  pdf: null, bytes: null, name: '', encrypted: false,
  pages: [], annots: [], ocr: {}, zoom: 1, tool: 'hand',
  selected: null, undo: [], redo: [], id: 0, dirty: false, pending: null,
  style: JSON.parse(localStorage.getItem('style') || 'null') || {
    hl: '#ffeb3b', pen: '#e53935', penW: 2, text: '#000000', textSize: 14,
  },
};
const saveStyle = () => localStorage.setItem('style', JSON.stringify(S.style));
let nextId = 1;

const viewer = $('#viewer'), pagesEl = $('#pages');

/* ---------------- Opening & rendering ---------------- */

/* ---------------- Tabs (desktop only: several PDFs open; only the one you see stays loaded) ---------------- */

export const isDesktop = () => matchMedia('(min-width: 900px)').matches;
const tabs = [];   // saved state of each tab; the active tab's entry is null (its state lives in S)
let active = -1;
const snapshot = () => ({ bytes: S.bytes, name: S.name, password: S.password, annots: S.annots, ocr: S.ocr, undo: S.undo, redo: S.redo, id: S.id, private: S.private,
  dirty: S.dirty, zoom: S.zoom, chat: S.chat, scroll: viewer.scrollTop / Math.max(1, viewer.scrollHeight) });

function renderTabs() {
  const bar = $('#tabs');
  bar.hidden = tabs.length < 2;
  if (bar.hidden) return;
  const info = i => { const t = tabs[i], on = i === active; return { on, name: on ? S.name : t.name, dirty: on ? S.dirty : t.dirty }; };
  const old = bar.querySelectorAll('.tab');
  if (old.length === tabs.length) {   // same tabs: only change the words, so a tap that is under way still lands
    old.forEach((el, i) => { const { on, name, dirty } = info(i); el.classList.toggle('on', on); el.title = name; el.firstElementChild.textContent = (dirty ? '● ' : '') + name; });
    return;
  }
  bar.innerHTML = tabs.map((t, i) => {
    const { on, name, dirty } = info(i);
    return `<div class="tab${on ? ' on' : ''}" data-i="${i}" title="${esc(name)}"><span>${dirty ? '● ' : ''}${esc(name)}</span><button class="tab-x" data-x="${i}" title="Close">✖</button></div>`;
  }).join('') + '<button class="btn icon" id="tabNew" title="Open another PDF">+</button>';
}
async function switchTab(i) {
  if (i === active || !tabs[i]) return;
  tabs[active] = snapshot();
  const t = tabs[i];
  active = i;
  Object.assign(S, { annots: t.annots, ocr: t.ocr, undo: t.undo, redo: t.redo, id: t.id, private: t.private, zoom: t.zoom, chat: t.chat });
  await loadBytes(t.bytes, t.name, { keepAnnots: true, password: t.password });
  S.dirty = t.dirty; tabs[i] = null;
  updateUndo();
  viewer.scrollTop = t.scroll * viewer.scrollHeight;
}
async function closeTab(i) {
  const t = i === active ? { dirty: S.dirty, name: S.name } : tabs[i];
  if (t.dirty && !confirm(`"${t.name}" has unsaved changes. Close it anyway?`)) return;
  forget(i === active ? S.id : t.id);
  if (i === active) await switchTab(i > 0 ? i - 1 : 1);
  tabs.splice(i, 1);
  if (active > i) active--;
  renderTabs();
}
$('#tabs').addEventListener('click', e => {
  if (e.target.id === 'tabNew') return ACTIONS.open();
  const x = e.target.closest('[data-x]'); if (x) return closeTab(+x.dataset.x);
  const t = e.target.closest('[data-i]'); if (t) switchTab(+t.dataset.i);
});

/** Closes the PDF (or its tab) and goes back to the start screen. Returns true if fully closed. */
async function closeDoc() {
  if (!S.pdf) return true;
  if (tabs.length > 1) { await closeTab(active); return false; }
  if (S.dirty && !confirm('You have unsaved changes. Close without saving?')) return false;
  forget(S.id);
  S.pages.forEach(unrender); await S.pdf.destroy();
  Object.assign(S, { pdf: null, bytes: null, name: '', pages: [], annots: [], ocr: {}, undo: [], redo: [], dirty: false,
    chat: [], aiDoc: null, password: null, encrypted: false, selected: null });
  tabs.length = 0; active = -1;
  pagesEl.innerHTML = ''; $('#docName').textContent = 'No file open';
  $('#welcome').hidden = false; $('#tools').hidden = true; $('#pageInfo').hidden = true;
  $('#btnSave').hidden = true; $('#findBar').hidden = true; S.found = null; document.body.classList.remove('has-doc');
  setTool('hand'); updateUndo(); renderTabs();
  return true;
}

// Phone Back button: closes whatever is open first, then the PDF, instead of leaving the app
window.addEventListener('popstate', async () => {
  if (!$('#convertPane').hidden) return closeConvert();
  if (!$('#findBar').hidden && $('#sheet').hidden && $('#menu').hidden) return closeFind();
  if (!$('#sheet').hidden) return closeSheet();
  if (!$('#menu').hidden) return ($('#menu').hidden = true);
  if (!$('#reader').hidden) return $('#readerClose').click();
  if (S.pdf) await closeDoc();
});
// Browsers ignore a "back" step unless it's added during a tap, so add it on taps while something is open.
const armBack = () => {
  if (history.state?.doc) return;
  if (S.pdf || !$('#sheet').hidden || !$('#menu').hidden || !$('#reader').hidden || !$('#convertPane').hidden) history.pushState({ doc: 1 }, '');
};
document.addEventListener('pointerup', () => setTimeout(armBack, 0), true);
document.addEventListener('click', () => setTimeout(armBack, 0), true);

/** Looks for plain letters inside a file. */
function hasWord(bytes, word) {
  const w = [...word].map(c => c.charCodeAt(0));
  for (let i = bytes.indexOf(w[0]); i >= 0; i = bytes.indexOf(w[0], i + 1)) if (w.every((c, j) => bytes[i + j] === c)) return true;
  return false;
}

export async function loadBytes(bytes, name, { keepAnnots = false, newTab = false, password = null, prev = null, id = 0, priv = false } = {}) {   // prev = fileState() from before, so Undo can go back to it
  keepTyping();
  busy('Opening…');
  try {
    let encrypted = !!password, pw = password;
    const task = pdfjsLib.getDocument({ data: bytes.slice(0), ...(password ? { password } : {}) });
    task.onPassword = (cb, reason) => {
      encrypted = true;
      const p = prompt(reason === 2 ? 'Wrong password. Try again:' : 'This PDF is locked. Password:');
      if (p === null) task.destroy(); else { pw = p; cb(p); }
    };
    const pdf = await task.promise;
    if (newTab && S.pdf && isDesktop()) { tabs[active] = snapshot(); active = tabs.length; tabs.push(null); }
    if (active < 0) { active = 0; tabs.push(null); }
    if (S.pdf) { S.pages.forEach(unrender); await S.pdf.destroy(); }
    S.pdf = pdf; S.hasForm = null; S.adds = S.sumOrder = null; const news = S.scrub; S.scrub = null; if (!prev) { S.warned = false; if (!keepAnnots) S.private = priv; }
    S.signed = hasWord(bytes, '/ByteRange'); S.limited = !pw && !!(await pdf.getPermissions());
    S.aiDoc = null;
    S.bytes = bytes; S.name = name; S.encrypted = encrypted; S.password = pw;
    if (!keepAnnots) { S.annots = []; S.ocr = {}; S.undo = []; S.redo = []; S.dirty = false; S.chat = []; if (!prev) { if (!newTab) forget(S.id); S.id = id || newId(); } }
    if (prev) { S.undo = [...prev.undo, prev]; S.redo = []; trimUndo(); S.dirty = true; }
    S.selected = null; if (S.found || !$('#findBar').hidden) { S.found = null; $('#findBar').hidden = true; }
    $('#docName').textContent = name;
    $('#welcome').hidden = true; $('#tools').hidden = false; $('#pageInfo').hidden = false;
    $('#btnSave').hidden = false; document.body.classList.add('has-doc');
    pagesEl.innerHTML = '';
    S.pages = [];
    for (let i = 1; i <= S.pdf.numPages; i++) {
      const page = await S.pdf.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      const el = document.createElement('div');
      el.className = 'page'; el.dataset.num = i;
      el.innerHTML = `<div class="label">Page ${i}</div>`;
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'overlay');
      svg.setAttribute('viewBox', `0 0 ${vp.width} ${vp.height}`);
      svg.setAttribute('preserveAspectRatio', 'none');
      el.appendChild(svg);
      pagesEl.appendChild(el);
      const p = { num: i, page, vp, w: vp.width, h: vp.height, el, svg, canvas: null, rendered: false, task: null, text: null };
      S.pages.push(p);
      wireOverlay(p);
      drawAnnots(p);
    }
    layout();
    viewer.scrollTop = 0;
    updateUndo();
    renderTabs();
    if (news) { S.scrub = news; import('./scrub.js').then(m => m.scrubNews()); }   // another tool built the file with black boxes in it
    if (S.limited) toast('The owner of this PDF set limits on it, like no editing or no copying. Only change it if you are allowed to.', 6000);
    else if (S.signed) toast('This PDF has a digital signature. Changing and saving it will break the signature.', 6000);
    if (encrypted) toast('Locked PDF opened. Saved copies will be unlocked — use 🔒 Password to lock again.', 4500);
  } catch (e) {
    console.error(e);
    toast(e?.name === 'InvalidPDFException' ? 'That file is not a valid PDF.' : 'Could not open: ' + (e.message || e), 4000);
  } finally { busy(false); }
}

function layout() {
  const avail = Math.min(viewer.clientWidth - 16, MAX_PAGE_CSS_WIDTH) * S.zoom;
  for (const p of S.pages) {
    p.el.style.width = avail + 'px';
    p.el.style.height = (avail * p.h / p.w) + 'px';
    unrender(p);
  }
  checkVisible();
}

function unrender(p) {
  if (p.task) { p.task.cancel(); p.task = null; }
  if (p.canvas) { p.canvas.width = 0; p.canvas.remove(); p.canvas = null; }
  if (p.rendered) { p.rendered = false; try { p.page.cleanup(); } catch {} }
}

async function renderPage(p) {
  if (p.rendered || p.task) return;
  if (!p.fields) loadFields(p).then(f => f.length && drawAnnots(p)).catch(e => { p.fields = []; console.warn('form boxes', e); });
  const cssW = p.el.clientWidth;
  let scale = (cssW / p.w) * DPR;
  const px = p.w * p.h * scale * scale;
  if (px > MAX_CANVAS_PIXELS) scale *= Math.sqrt(MAX_CANVAS_PIXELS / px);
  const vp = p.page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  p.task = p.page.render({ canvasContext: c.getContext('2d'), viewport: vp, ...(p.goneKey ? { annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE } : {}) });
  try {
    await p.task.promise;
    p.el.insertBefore(c, p.svg);
    p.canvas = c; p.rendered = true; wordLayer(p);
  } catch { c.width = 0; }
  finally { p.task = null; }
}

/** Marks from the file that were deleted or taken over are left out of the page picture. */
async function hideMarks(p, key) {
  const now = new Set(key.split(',').filter(Boolean)), was = (p.goneKey || '').split(',').filter(Boolean), st = S.pdf.annotationStorage; p.goneKey = key;
  for (const id of was) if (!now.has(id)) st.setValue(id, { noView: false }); for (const id of now) st.setValue(id, { noView: true });
  if (p.task) { p.task.cancel(); await p.task?.promise.catch(() => {}); }
  if (!p.canvas && !p.rendered) return checkVisible();
  const old = p.canvas; p.rendered = false; p.canvas = null; await renderPage(p); if (p.canvas) { old?.remove(); if (old) old.width = 0; } else p.canvas = old;
}

let visRaf = 0;
function checkVisible() {
  if (visRaf) return;
  visRaf = requestAnimationFrame(() => {
    visRaf = 0;
    const vh = viewer.clientHeight, top = viewer.getBoundingClientRect().top;
    let current = 1, best = -1;
    for (const p of S.pages) {
      const r = p.el.getBoundingClientRect();
      const rt = r.top - top, rb = r.bottom - top;
      if (rb > -vh && rt < vh * 2) renderPage(p);          // near the screen: draw
      else if (rb < -vh * 3 || rt > vh * 4) unrender(p);   // far away: free memory
      const visible = Math.min(rb, vh) - Math.max(rt, 0);
      if (visible > best) { best = visible; current = p.num; }
    }
    S.current = current;
    $('#pageNum').textContent = `${current} / ${S.pages.length}`;
  });
}
viewer.addEventListener('scroll', checkVisible, { passive: true });
let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => S.pages.length && layout(), 250); });

function setZoom(z) {
  const frac = viewer.scrollTop / Math.max(1, viewer.scrollHeight);
  const fracX = (viewer.scrollLeft + viewer.clientWidth / 2) / Math.max(1, viewer.scrollWidth);
  S.zoom = Math.max(0.5, Math.min(4, z));
  layout();
  viewer.scrollTop = frac * viewer.scrollHeight;
  viewer.scrollLeft = fracX * viewer.scrollWidth - viewer.clientWidth / 2;
  toast(Math.round(S.zoom * 100) + '%', 900);
}

/* Pinch to zoom: spread two fingers = bigger, pinch together = smaller, centred between your fingers. */
let pinch = null;
const fingerGap = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
viewer.addEventListener('touchstart', e => {
  if (e.touches.length !== 2 || !S.pages.length) return;
  const r = viewer.getBoundingClientRect();
  const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left;
  const my = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
  pinch = { d0: fingerGap(e.touches), z0: S.zoom, mx, my, cx: viewer.scrollLeft + mx, cy: viewer.scrollTop + my, ratio: 1 };
  S.pinching = true;
  pagesEl.style.transformOrigin = `${pinch.cx}px ${pinch.cy}px`;
}, { passive: true });
viewer.addEventListener('touchmove', e => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();   // stop the browser zooming the whole screen
  const z = Math.max(0.5, Math.min(4, pinch.z0 * fingerGap(e.touches) / pinch.d0));
  pinch.ratio = z / pinch.z0;
  pagesEl.style.transform = `scale(${pinch.ratio})`;   // quick preview while fingers move
}, { passive: false });
function endPinch(e) {
  if (!pinch || e.touches.length >= 2) return;
  const p = pinch; pinch = null;
  pagesEl.style.transform = '';
  setTimeout(() => (S.pinching = false), 80);
  if (Math.abs(p.ratio - 1) < 0.03) return;
  S.zoom = p.z0 * p.ratio;
  layout();   // redraw pages sharp at the new size
  viewer.scrollLeft = p.cx * p.ratio - p.mx;
  viewer.scrollTop = p.cy * p.ratio - p.my;
  toast(Math.round(S.zoom * 100) + '%', 900);
}
viewer.addEventListener('touchend', endPinch);
viewer.addEventListener('touchcancel', endPinch);
$('#zoomIn').onclick = () => setZoom(S.zoom * 1.25);
$('#zoomOut').onclick = () => setZoom(S.zoom / 1.25);
$('#pageNum').onclick = () => {
  const n = parseInt(prompt(`Go to page (1–${S.pages.length}):`), 10);
  if (n >= 1 && n <= S.pages.length) S.pages[n - 1].el.scrollIntoView();
};
// Ctrl + mouse wheel zoom on desktop
viewer.addEventListener('wheel', e => {
  if (!e.ctrlKey || !S.pages.length) return;
  e.preventDefault(); setZoom(S.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
}, { passive: false });

/* ---------------- Drawing annotations on screen ---------------- */

function el(tag, attrs) {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}

/** A page's marks, with white cover-ups first so new text and highlights sit on top of them. */
export const pageAnnots = n => {
  const list = S.annots.filter(a => a.page === n);
  return [...list.filter(a => a.type === 'whiteout'), ...list.filter(a => a.type !== 'whiteout' && a.type !== 'redact'), ...list.filter(a => a.type === 'redact')];
};

export function drawAnnots(p) {
  const gone = goneOn(p.num).join(); if (gone !== (p.goneKey || '')) hideMarks(p, gone);
  p.svg.replaceChildren();
  let black = null;   // form answers sit on top of everything except black boxes, same as in the saved file
  // OCR text is invisible in the saved file; show a faint marker so the user knows it exists
  for (const a of pageAnnots(p.num)) {
    let g;
    const common = { 'data-id': a.id, class: 'ann' + (S.selected === a.id ? ' selected' : '') };
    if (a.type === 'highlight') g = el('rect', { ...common, x: a.x, y: a.y, width: a.w, height: a.h, fill: a.color, 'fill-opacity': .4, style: 'mix-blend-mode:multiply' });
    else if (a.type === 'whiteout') g = el('rect', { ...common, x: a.x, y: a.y, width: a.w, height: a.h, fill: a.fill || '#fff' });
    else if (a.type === 'redact') g = el('rect', { ...common, x: a.x, y: a.y, width: a.w, height: a.h, fill: '#000' });
    else if (a.type === 'pen') g = el('polyline', { ...common, points: a.pts.map(q => q.join(',')).join(' '), fill: 'none', stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    else if (a.type === 'image') g = el('image', { ...common, href: a.src, x: a.x, y: a.y, width: a.w, height: a.h, preserveAspectRatio: 'none' });
    else if (a.type === 'note') {
      g = el('g', { ...common, class: common.class + ' ann-note' });
      g.appendChild(el('circle', { cx: a.x, cy: a.y, r: 10 }));
      const t = el('text', { x: a.x, y: a.y + 4.5, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: '#000', 'font-family': 'Arial,sans-serif' });
      t.textContent = '✎'; g.appendChild(t);
    } else if (a.type === 'text') {
      g = el('text', { ...common, x: a.x, y: a.y + a.size * 0.8, 'font-size': a.size, fill: a.color, 'font-family': FACES[a.face] || FACES.sans, ...(a.bold ? { 'font-weight': 700 } : {}), ...(a.ital ? { 'font-style': 'italic' } : {}) });
      a.text.split('\n').forEach((line, i) => {
        const ts = el('tspan', { x: a.x, dy: i ? a.size * 1.2 : 0 });
        ts.textContent = line || ' ';
        g.appendChild(ts);
      });
    }
    if (g) p.svg.appendChild(g);
    if (a.type === 'redact') black ||= g;
  }
  for (const b of S.found?.boxes || []) if (b.page === p.num) p.svg.appendChild(el('rect', { class: 'found' + (b.hit === S.found.at ? ' now' : ''), x: b.x, y: b.y, width: b.w, height: b.h }));
  const boxes = drawFields(p);
  if (boxes) p.svg.insertBefore(boxes, black);
}
const redrawPage = n => drawAnnots(S.pages[n - 1]);

/* ---------------- Undo ---------------- */

// A step is either the marks (text), or the whole file from before a tool rebuilt it (fileState).
export const fileState = () => ({ file: true, bytes: S.bytes, name: S.name, password: S.password, annots: S.annots, ocr: S.ocr, undo: S.undo });
function trimUndo() {
  if (S.undo.length > 60) S.undo.splice(0, S.undo.length - 60);
  let room = 80e6, files = 0;   // old copies of the file take memory: keep the newest ones that fit
  for (let i = S.undo.length - 1; i >= 0; i--) if (S.undo[i].file) { room -= S.undo[i].bytes.length; S.undo[i].undo = null; if (++files > 1 && (room < 0 || files > 5)) { S.undo.splice(0, i + 1); break; } }
}
function pushSnap(snap) { S.undo.push(snap); S.redo = []; trimUndo(); S.dirty = true; updateUndo(); }
function pushUndo() { pushSnap(JSON.stringify(S.annots)); }
function updateUndo() {
  $('#btnUndo').disabled = !S.undo.length; document.querySelectorAll('.redo').forEach(b => (b.disabled = !S.redo.length));
  if (tabs.length > 1) renderTabs(); remember();
}
let stepping = false;
async function step(from, to) {
  if (!S.pdf || stepping || !S[from].length) return;
  const s = S[from].pop(); S.selected = null; S.dirty = true;
  if (!s.file) { S[to].push(JSON.stringify(S.annots)); S.annots = JSON.parse(s); S.pages.forEach(drawAnnots); return updateUndo(); }
  stepping = true;
  try {
    S[to].push({ ...fileState(), undo: null }); const top = viewer.scrollTop;
    S.annots = s.annots; S.ocr = s.ocr;
    await loadBytes(s.bytes, s.name, { keepAnnots: true, password: s.password }); S.dirty = true; viewer.scrollTop = top; updateUndo();
  } finally { stepping = false; }
}
export const undo = () => step('undo', 'redo'), redo = () => step('redo', 'undo');
$('#btnUndo').onclick = undo;

export function addAnnots(list) {
  pushUndo();
  for (const a of list) { a.id = nextId++; S.annots.push(a); }
  new Set(list.map(a => a.page)).forEach(redrawPage);
}

/** Keeps an answer typed in a form box (js/fields.js). One answer per box name; every box that shares the name shows it. */
export function setAnswer(...list) {   // several at once = one Undo
  if (!list.length) return;
  pushUndo();
  for (const a of list) {
    S.annots = S.annots.filter(b => b.type !== 'field' || b.name !== a.name);
    S.annots.push({ type: 'field', id: nextId++, ...a });
  }
  S.pages.forEach(p => p.fields?.length && drawAnnots(p)); addUp();
}
/** The full list (js/forms.js) wrote the answers into the file, so the ones waiting here are done. */
export function dropAnswers() {
  const rest = list => list.filter(a => a.type !== 'field');
  S.annots = rest(S.annots);
}

/* ---------------- Tools ---------------- */

const DRAG_TOOLS = new Set(['select', 'highlight', 'pen', 'whiteout', 'redact', 'boxes']);
const HINTS = {
  hand: 'Move: scroll and read. Tap a form box to fill it in.',
  sign: 'Tap the page to put your signature there.',
  copy: 'Press and hold a word, then drag to pick more. Tap Copy text again to copy the whole page.',
  fill: 'Tap a form box to type in it. Tap Fill again for a list of every box.',
  select: 'Tap a mark to edit or delete it. Drag to move it.',
  highlight: 'Drag over text to highlight. Tap Highlight again for colors.',
  pen: 'Draw with your finger. Tap Draw again for color and size.',
  note: 'Tap the page to add a comment.',
  text: 'Tap where you want to type.',
  edittext: 'Tap a line of text to change it.',
  whiteout: 'Drag over an area to cover it with white.',
  boxes: 'Make boxes people can type in. Drag where one goes, tap it to change it.',
  redact: 'Drag over private words. When you save, they are removed from the file for good.',
};

export const drawAll = () => S.pages.forEach(drawAnnots);
export function setTool(tool) {
  if (S.tool === 'copy' && tool !== 'copy') { S.pages.forEach(dropWords); getSelection().removeAllRanges(); $('#copyPill').hidden = true; }
  S.tool = tool; S.pending = null;
  document.querySelectorAll('.tool').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
  document.body.classList.toggle('drawing', DRAG_TOOLS.has(tool));
  document.body.classList.toggle('filling', tool === 'fill');
  document.body.classList.toggle('copying', tool === 'copy');
  if (tool === 'copy') S.pages.forEach(p => p.rendered && wordLayer(p));
  if (tool !== 'select' && S.selected) { const a = byId(S.selected); S.selected = null; if (a) redrawPage(a.page); }
}

// Long press a tool to see what it does (a normal tap just picks it).
let pressTimer = 0, longPressed = false;
$('#tools').addEventListener('pointerdown', e => {
  const b = e.target.closest('.tool'); if (!b) return;
  longPressed = false; clearTimeout(pressTimer);
  pressTimer = setTimeout(() => { longPressed = true; toast(HINTS[b.dataset.tool] || b.textContent.trim(), 3500); }, 500);
});
['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => $('#tools').addEventListener(ev, () => clearTimeout(pressTimer)));
// Blue arrows at the ends of the tool bar: shown only when there are more tools that way.
function toolArrows() {
  const t = $('#tools');
  $('#toolsLeft').hidden = t.hidden || t.scrollLeft < 4;
  $('#toolsRight').hidden = t.hidden || t.scrollLeft + t.clientWidth > t.scrollWidth - 4;
}
$('#tools').addEventListener('scroll', toolArrows, { passive: true });
new ResizeObserver(toolArrows).observe($('#tools'));
$('#toolsLeft').onclick = () => $('#tools').scrollBy({ left: -$('#tools').clientWidth * .7, behavior: 'smooth' });
$('#toolsRight').onclick = () => $('#tools').scrollBy({ left: $('#tools').clientWidth * .7, behavior: 'smooth' });
$('#tools').addEventListener('contextmenu', e => { if (e.target.closest('.tool')) e.preventDefault(); });
$('#tools').addEventListener('click', async e => {
  const b = e.target.closest('.tool'); if (!b) return;
  if (longPressed) { longPressed = false; return; }   // long press only explains the tool
  const tool = b.dataset.tool;
  if (tool === S.tool && ['highlight', 'pen', 'text'].includes(tool)) return styleSheet(tool);
  if (tool === 'fill' && S.tool === 'fill' && S.hasForm) return openForms();
  if (tool === 'copy' && S.tool === 'copy') return copyPage();
  if (tool === 'boxes') return lazy('./boxes.js', 'openBoxes');
  setTool(tool);
  if (tool === 'fill') startFill();
  else if (tool === 'copy') toast(HINTS.copy, 4500);
  else if (tool === 'sign') {
    const sig = await chooseSignature();
    if (!sig) return setTool('hand');
    S.pending = sig; toast('Tap where to place your signature.');
  } else if (tool === 'image') {
    $('#fileImg').value = ''; $('#fileImg').click();
  }
});

$('#fileImg').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (S.tool !== 'image') return;
  if (!f) return setTool('hand');
  const { editImage } = await import('./imgedit.js');
  const r = await editImage(f, { note: 'Fix it up first if you like, then tap ✔.' });
  if (!r) return setTool('hand');
  S.pending = { dataUrl: r.dataUrl, w: r.w, h: r.h };
  toast('Tap where to place the image.');
});

/** Fill: go to the first form box, or let a tap type anywhere when the PDF has none. */
async function startFill() {
  const pdf = S.pdf, asked = S.hasForm === false; let first = null;
  for (const p of S.pages) {
    const n = await loadFields(p).then(f => f.length, () => 0);
    if (S.pdf !== pdf) return;
    if (n) { drawAnnots(p); first = p; break; }
  }
  S.hasForm = !!first;
  if (S.tool !== 'fill') return;
  if (!first && !asked) {
    const body = openSheet(`<h2>This PDF has no form boxes</h2><button class="btn primary big" id="findBlanks">Find the blanks for me</button><button class="btn big" id="typeAny">Type anywhere</button>`);
    $('#findBlanks', body).onclick = () => lazy('./boxes.js', 'findThenFill'); $('#typeAny', body).onclick = () => { closeSheet(); toast('Tap anywhere on the page to type.', 3500); }; return;
  }
  toast(first ? 'Tap a blue box to type in it.' : 'This PDF has no form boxes. Tap anywhere on the page to type.', 3500);
  if (first && !S.pages[(S.current || 1) - 1].fields?.length) first.el.scrollIntoView();
}

function styleSheet(tool) {
  const st = S.style;
  const body = openSheet(tool === 'highlight'
    ? `<h2>Highlight color</h2>${swatchesHtml(['#ffeb3b', '#76ff03', '#40c4ff', '#ff80ab', '#ffab40'], st.hl, 'c')}
       <div class="actions"><button class="btn primary" id="ok">Done</button></div>`
    : tool === 'pen'
    ? `<h2>Pen</h2>${swatchesHtml(['#e53935', '#000000', '#1e88e5', '#43a047', '#ffd400'], st.pen, 'c')}
       <label>Thickness: <b id="wv">${st.penW}</b></label><input type="range" id="w" min="1" max="12" value="${st.penW}">
       <div class="actions"><button class="btn primary" id="ok">Done</button></div>`
    : `<h2>Text style</h2>${swatchesHtml(['#000000', '#1e88e5', '#e53935', '#43a047'], st.text, 'c')}
       <label>Size: <b id="wv">${st.textSize}</b></label><input type="range" id="w" min="6" max="48" value="${st.textSize}">
       <div class="actions"><button class="btn primary" id="ok">Done</button></div>`);
  const color = wireSwatches(body);
  const w = $('#w', body);
  if (w) w.oninput = () => ($('#wv', body).textContent = w.value);
  $('#ok', body).onclick = () => {
    if (tool === 'highlight') st.hl = color('c');
    if (tool === 'pen') { st.pen = color('c'); st.penW = +w.value; }
    if (tool === 'text') { st.text = color('c'); st.textSize = +w.value; }
    saveStyle(); closeSheet();
  };
}

const byId = id => S.annots.find(a => a.id === id);
function ptOf(e, p) {
  const r = p.svg.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width * p.w, (e.clientY - r.top) / r.height * p.h];
}

function wireOverlay(p) {
  const svg = p.svg;
  let drag = null;

  svg.addEventListener('pointerdown', e => {
    if (!DRAG_TOOLS.has(S.tool)) return;
    if (S.pinching || drag) { cancelDrag(); return; }   // second finger = pinch, not drawing
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const [x, y] = ptOf(e, p);
    svg.setPointerCapture(e.pointerId);
    if (S.tool === 'select') {
      let hit = e.target.closest('.ann'); const m = !hit && markAt(p, x, y);
      if (m) { if (!adopt(p, m)) { drag = null; return markSheet(p, m); } hit = { dataset: { id: S.annots[S.annots.length - 1].id } }; }
      const prev = S.selected;
      S.selected = hit ? +hit.dataset.id : null;
      if (prev && prev !== S.selected) { const pa = byId(prev); if (pa) redrawPage(pa.page); }
      drawAnnots(p);
      if (hit) drag = { kind: 'move', x0: x, y0: y, orig: JSON.parse(JSON.stringify(byId(S.selected))), moved: false, snap: JSON.stringify(S.annots) };
      return;
    }
    if (S.tool === 'pen') {
      drag = { kind: 'pen', pts: [[x, y]], tmp: el('polyline', { fill: 'none', stroke: S.style.pen, 'stroke-width': S.style.penW, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }) };
    } else {
      drag = { kind: 'rect', x0: x, y0: y, tmp: el('rect', { fill: S.tool === 'whiteout' ? '#fff' : S.tool === 'redact' ? '#000' : S.tool === 'boxes' ? '#1787b8' : S.style.hl, 'fill-opacity': S.tool === 'whiteout' ? 1 : S.tool === 'redact' ? .8 : .4, stroke: '#00e5ff', 'stroke-width': 1 }) };
    }
    svg.appendChild(drag.tmp);
  });

  function cancelDrag() {
    if (!drag) return;
    drag.tmp?.remove();
    if (drag.kind === 'move' && drag.moved) { S.annots = JSON.parse(drag.snap); drawAnnots(p); }
    drag = null;
  }
  svg.addEventListener('pointermove', e => {
    if (!drag) return;
    if (S.pinching) return cancelDrag();
    const [x, y] = ptOf(e, p);
    if (drag.kind === 'pen') {
      const last = drag.pts[drag.pts.length - 1];
      if (Math.hypot(x - last[0], y - last[1]) < 0.8) return;
      drag.pts.push([+x.toFixed(1), +y.toFixed(1)]);
      drag.tmp.setAttribute('points', drag.pts.map(q => q.join(',')).join(' '));
    } else if (drag.kind === 'rect') {
      drag.tmp.setAttribute('x', Math.min(x, drag.x0)); drag.tmp.setAttribute('y', Math.min(y, drag.y0));
      drag.tmp.setAttribute('width', Math.abs(x - drag.x0)); drag.tmp.setAttribute('height', Math.abs(y - drag.y0));
    } else if (drag.kind === 'move') {
      const dx = x - drag.x0, dy = y - drag.y0;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      drag.moved = true;
      const a = byId(S.selected), o = drag.orig;
      if (a.type === 'pen') a.pts = o.pts.map(([px, py]) => [px + dx, py + dy]);
      else { a.x = o.x + dx; a.y = o.y + dy; }
      drawAnnots(p);
    }
  });

  const end = e => {
    if (!drag) return;
    const d = drag; drag = null;
    if (d.kind === 'pen') {
      d.tmp.remove();
      if (d.pts.length > 1) addAnnots([{ type: 'pen', page: p.num, pts: d.pts, color: S.style.pen, width: S.style.penW }]);
    } else if (d.kind === 'rect') {
      d.tmp.remove();
      const [x, y] = ptOf(e, p);
      if (S.tool === 'boxes') { if (e.type === 'pointerup') import('./boxes.js').then(m => m.boxDrawn(p, { x: d.x0, y: d.y0 }, { x, y })); return; }
      const r = { x: Math.min(x, d.x0), y: Math.min(y, d.y0), w: Math.abs(x - d.x0), h: Math.abs(y - d.y0) };
      if (r.w > 2 && r.h > 2) addAnnots([{ type: S.tool === 'whiteout' || S.tool === 'redact' ? S.tool : 'highlight', page: p.num, ...r, color: S.style.hl }]);
    } else if (d.kind === 'move') {
      if (d.moved) pushSnap(d.snap);
      else if (e.type === 'pointerup') editSheet(byId(S.selected));
    }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);

  // Tap tools use click so the page can still scroll with those tools on.
  svg.addEventListener('click', e => {
    const [x, y] = ptOf(e, p);
    const f = (S.tool === 'hand' || S.tool === 'fill') && !S.pinching && fieldAt(p, x, y);
    let mk; const link = !f && S.tool === 'hand' && !S.pinching && linkAt(p, x, y);
    if (f) openField(p, f);
    else if (link) followLink(link);
    else if (S.tool === 'hand' && !S.pinching && (mk = markAt(p, x, y)) && (mk.text || mk.replies.length)) markSheet(p, mk);
    else if (S.tool === 'note') noteSheet({ page: p.num, x, y });
    else if (S.tool === 'text' || (S.tool === 'fill' && S.hasForm === false)) textSheet({ page: p.num, x, y, size: S.style.textSize, color: S.style.text, text: '' });
    else if (S.tool === 'edittext') editTextAt(p, x, y);
    else if ((S.tool === 'sign' || S.tool === 'image') && S.pending) {
      const im = S.pending;
      const w = S.tool === 'sign' ? Math.min(160, p.w * 0.4) : Math.min(200, p.w * 0.5);
      const h = w * im.h / im.w;
      addAnnots([{ type: 'image', page: p.num, x: x - w / 2, y: y - h / 2, w, h, src: im.dataUrl }]);
      if (S.tool === 'image') { S.pending = null; setTool('select'); toast('Placed. Drag to move, tap to resize.'); }
      else toast('Signed. Use Select to move or resize it.');
    }
  });
}

/* ---------------- Sheets for creating / editing marks ---------------- */

function noteSheet(a, existing = false) {
  const body = openSheet(`<h2>${existing ? 'Edit comment' : 'Add comment'}</h2>
    <textarea id="t" placeholder="Type your comment">${esc(a.text || '')}</textarea>
    <div class="actions">${existing ? '<button class="btn danger" id="del">Delete</button>' : ''}
    <button class="btn" id="cancel">Cancel</button><button class="btn primary" id="ok">Save</button></div>`);
  const t = $('#t', body); setTimeout(() => t.focus(), 50);
  $('#cancel', body).onclick = closeSheet;
  if (existing) $('#del', body).onclick = () => { deleteAnnot(a); closeSheet(); };
  $('#ok', body).onclick = () => {
    const text = t.value.trim();
    if (!text) return closeSheet();
    if (existing) { pushUndo(); a.text = text; redrawPage(a.page); }
    else addAnnots([{ type: 'note', page: a.page, x: a.x, y: a.y, text }]);
    closeSheet();
  };
}

function textSheet(a, existing = false, extra = [], { para = null, wrapW = 0, high = 0 } = {}) {
  const body = openSheet(`<h2>${existing ? 'Edit text' : 'Add text'}</h2>
    <textarea id="t">${esc(a.text)}</textarea>
    ${swatchesHtml([...new Set(['#000000', '#1e88e5', '#e53935', '#43a047', '#ffffff', a.color])], a.color, 'c')}
    <label>Size: <b id="sv">${Math.round(a.size)}</b></label><input type="range" id="s" min="6" max="48" step="0.5" value="${a.size}">
    <div class="look"><label class="check"><input type="checkbox" id="tb"${a.bold ? ' checked' : ''}> <b>Bold</b></label><label class="check"><input type="checkbox" id="ti"${a.ital ? ' checked' : ''}> <i>Slanted</i></label>
    <select id="tf" aria-label="Letters">${[['sans', 'Plain letters'], ['serif', 'Book letters'], ['mono', 'Typewriter letters']].map(([v, t]) => `<option value="${v}"${(a.face || 'sans') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
    ${para ? '<button class="btn row" id="whole">Edit the whole paragraph</button>' : ''}
    <div class="actions">${existing ? '<button class="btn danger" id="del">Delete</button>' : ''}
    <button class="btn" id="cancel">Cancel</button><button class="btn primary" id="ok">Save</button></div>`);
  if (para) $('#whole', body).onclick = para;
  const color = wireSwatches(body);
  const t = $('#t', body), s = $('#s', body);
  s.oninput = () => ($('#sv', body).textContent = Math.round(s.value));
  setTimeout(() => t.focus(), 50);
  $('#cancel', body).onclick = closeSheet;
  if (existing) $('#del', body).onclick = () => { deleteAnnot(a); closeSheet(); };
  $('#ok', body).onclick = () => {
    let text = t.value.replace(/\s+$/, ''), size = +s.value;
    const look = { bold: $('#tb', body).checked, ital: $('#ti', body).checked, face: $('#tf', body).value }, same = look.bold === !!a.bold && look.ital === !!a.ital && look.face === (a.face || 'sans');
    if (wrapW) ({ text, size } = fitText(text, size, wrapW, high, look));
    const vals = { text, size, color: color('c') || a.color || '#000000', ...look, orig: same ? a.orig || null : null };
    closeSheet();
    if (!text && !extra.length) return;
    if (existing) { pushUndo(); Object.assign(a, vals); redrawPage(a.page); }
    else addAnnots([...extra, ...(text ? [{ type: 'text', page: a.page, x: a.x, y: a.y, ...vals }] : [])]);
  };
}

function imageSheet(a) {
  const body = openSheet(`<h2>Image / signature</h2>
    <label>Size: <b id="sv">${Math.round(a.w)}</b></label>
    <input type="range" id="s" min="20" max="${Math.round(S.pages[a.page - 1].w)}" value="${Math.round(a.w)}">
    <button class="btn row" id="ed">✏️ Edit picture (crop, turn, colours)</button>
    <div class="actions"><button class="btn danger" id="del">Delete</button><button class="btn primary" id="ok">Done</button></div>`);
  $('#ed', body).onclick = async () => {
    const { editImage } = await import('./imgedit.js');
    const r = await editImage(a.src);
    if (!r) return;
    pushUndo(); a.src = r.dataUrl; a.h = a.w * r.h / r.w; redrawPage(a.page);
  };
  const s = $('#s', body), snap = JSON.stringify(S.annots), ratio = a.h / a.w;
  const cx = a.x + a.w / 2, cy = a.y + a.h / 2;
  s.oninput = () => {
    a.w = +s.value; a.h = a.w * ratio; a.x = cx - a.w / 2; a.y = cy - a.h / 2;
    $('#sv', body).textContent = s.value; redrawPage(a.page);
  };
  $('#del', body).onclick = () => { deleteAnnot(a); closeSheet(); };
  $('#ok', body).onclick = () => { if (JSON.stringify(S.annots) !== snap) pushSnap(snap); closeSheet(); };
}

function simpleSheet(a, label) {
  const body = openSheet(`<h2>${label}</h2><div class="actions">
    <button class="btn danger" id="del">Delete</button><button class="btn primary" id="ok">Keep</button></div>`);
  $('#del', body).onclick = () => { deleteAnnot(a); closeSheet(); };
  $('#ok', body).onclick = closeSheet;
}

function editSheet(a) {
  if (!a) return;
  if (a.type === 'note') noteSheet(a, true);
  else if (a.type === 'text') textSheet(a, true);
  else if (a.type === 'image') imageSheet(a);
  else simpleSheet(a, { highlight: 'Highlight', pen: 'Drawing', whiteout: 'Erased area', redact: 'Blacked out' }[a.type]);
}

function deleteAnnot(a) {
  pushUndo();
  S.annots = S.annots.filter(x => x !== a);
  S.selected = null;
  redrawPage(a.page);
}

/* ---------------- Edit existing text (cover + retype) ---------------- */

async function editTextAt(p, x, y) {
  if (!p.text) p.text = await p.page.getTextContent();
  let hit = null;
  for (const it of p.text.items) {
    if (!it.str || !it.str.trim()) continue;
    const tx = pdfjsLib.Util.transform(p.vp.transform, it.transform);
    const fh = Math.hypot(tx[2], tx[3]);
    const bx = tx[4], base = tx[5], bw = it.width * p.vp.scale;
    if (x >= bx - 2 && x <= bx + bw + 2 && y >= base - fh - 2 && y <= base + fh * 0.3 + 2) {
      hit = { str: it.str, x: bx, base, fh, w: bw, font: it.fontName }; break;
    }
  }
  if (!hit) {
    toast(S.ocr[p.num] ? 'No text there. Try tapping right on a word.' : 'No text there. If this page is a scanned photo, run OCR first (⋮ menu).', 3500);
    return;
  }
  const cover = { type: 'whiteout', words: true, page: p.num, x: hit.x - 1, y: hit.base - hit.fh * 0.95, w: hit.w + 2, h: hit.fh * 1.25 };
  const { bg, ...style } = await styleAt(p, hit.font, cover); cover.fill = bg;
  const lines = paragraphAt(p, hit);
  const para = lines.length < 2 ? null : () => {
    const x0 = Math.min(...lines.map(l => l.x)), x1 = Math.max(...lines.map(l => l.x + l.w)), first = lines[0], last = lines[lines.length - 1];
    const all = lines.map(l => ({ type: 'whiteout', words: true, page: p.num, x: l.x - 1, y: l.base - l.fh * 0.95, w: l.w + 2, h: l.fh * 1.25, fill: bg }));
    const text = lines.map(l => l.str.trim()).reduce((a, b) => /[a-z]-$/.test(a) && /^[a-z]/.test(b) ? a.slice(0, -1) + b : a + ' ' + b);
    textSheet({ page: p.num, x: x0, y: first.base - first.fh * 0.8, size: +first.fh.toFixed(1), ...style, text }, false, all, { wrapW: x1 - x0 + 1, high: last.base - first.base + first.fh });
  };
  textSheet({ page: p.num, x: hit.x, y: hit.base - hit.fh * 0.8, size: +hit.fh.toFixed(1), ...style, text: hit.str }, false, [cover], { para });
}

/** The lines of the paragraph around a tapped piece of text (level text only). */
function paragraphAt(p, hit) {
  const rows = [];
  for (const it of p.text.items) {
    if (!it.str?.trim()) continue;
    const tx = pdfjsLib.Util.transform(p.vp.transform, it.transform); if (Math.abs(tx[1]) > Math.abs(tx[0]) * 0.02 || tx[0] <= 0) continue;
    const g = { str: it.str, x: tx[4], base: tx[5], fh: Math.hypot(tx[2], tx[3]), w: it.width * p.vp.scale };
    const r = rows.find(r => Math.abs(r.base - g.base) < g.fh * 0.3 && g.x - (r.x + r.w) < g.fh * 1.5 && r.x - (g.x + g.w) < g.fh * 1.5);
    if (!r) { rows.push(g); continue; }
    const left = g.x < r.x, a = left ? g : r, b = left ? r : g;
    r.str = a.str + (b.x - (a.x + a.w) > g.fh * 0.15 && !/\s$/.test(a.str) && !/^\s/.test(b.str) ? ' ' : '') + b.str;
    const end = Math.max(r.x + r.w, g.x + g.w); r.x = Math.min(r.x, g.x); r.w = end - r.x; r.fh = Math.max(r.fh, g.fh);
  }
  rows.sort((a, b) => a.base - b.base);
  const me = rows.find(r => Math.abs(r.base - hit.base) < 1 && hit.x >= r.x - 1 && hit.x <= r.x + r.w); if (!me) return [];
  const list = [me]; let gap = 0;
  const near = (a, b) => rows.filter(r => !list.includes(r) && (b ? r.base > a.base : r.base < a.base) && Math.abs(r.base - a.base) < a.fh * 2.2 && r.x < a.x + a.w && r.x + r.w > a.x).sort((q, r) => Math.abs(q.base - a.base) - Math.abs(r.base - a.base))[0];
  const fits = (up, low) => { const g = low.base - up.base; if (Math.abs(up.fh - low.fh) > up.fh * 0.12 || (gap && Math.abs(g - gap) > up.fh * 0.25)) return false; const wide = Math.max(...list.map(l => l.x + l.w), up.x + up.w, low.x + low.w);
    if (up.x + up.w < wide - (wide - up.x) * 0.25 || low.x > up.x + up.fh * 0.8 || /^\s*([•\-–]|\(?\w{1,3}[.)])\s/.test(low.str)) return false; gap = g; return true; };
  for (let n; (n = near(list[list.length - 1], true)) && fits(list[list.length - 1], n);) list.push(n);
  for (let n; (n = near(list[0], false)) && fits(n, list[0]);) list.unshift(n);
  return list;
}

/** Wraps text to a width. Shrinks it a little (down to 85%) when it would grow past the old paragraph. */
function fitText(text, size, width, high, look = {}) {
  const pen = document.createElement('canvas').getContext('2d'), wrapAt = s => {
    pen.font = cssFont(look, s * 10); const out = [];
    for (const para of text.split('\n')) { let line = ''; for (const w of para.split(/\s+/)) { const t = line ? line + ' ' + w : w; if (line && pen.measureText(t).width / 10 > width) { out.push(line); line = w; } else line = t; } out.push(line); }
    return out;
  };
  let s = size, lines = wrapAt(s);
  while (((lines.length - 1) * 1.2 + 1) * s > high + s * 0.4 && s > size * 0.85) { s -= 0.25; lines = wrapAt(s); }
  if (((lines.length - 1) * 1.2 + 1) * s > high + s * 0.8) toast('That is longer than the old paragraph, so check that it does not cover the words below. Use Select to move it.', 5000);
  return { text: lines.join('\n'), size: +s.toFixed(2) };
}

/* ---------------- Save / share / menu ---------------- */

const outName = () => S.name.replace(/\.pdf$/i, '') + (S.dirty ? '-edited' : '') + '.pdf';

/** Signed or limited files: changing them has consequences the person should know about. Asked once per file. */
export function mayChange() {
  if (S.warned || !(S.signed || S.limited)) return true;
  const ok = confirm([S.signed && 'This PDF has a digital signature. Saving your changes will break the signature, so others will see it as not valid. Your original file stays signed.',
    S.limited && 'The owner of this PDF set limits on it (like no editing or no copying). The saved copy won\'t have those limits. Only go on if you are allowed to.'].filter(Boolean).join('\n\n') + '\n\nSave a changed copy?');
  if (ok) S.warned = true; return ok;
}

export async function getOutput() {
  keepTyping(); await settled();
  if (!S.pdf) { toast('Open a PDF first.'); return null; }
  if (!S.annots.length && !Object.keys(S.ocr).length && !S.dirty && !S.password) return S.bytes;   // nothing changed: the very same file, signature and all
  if (!mayChange()) return null;
  busy('Building PDF…');
  try { return await buildPdf(S); }
  catch (e) { console.error(e); toast('Save failed: ' + (e.message || e), 5000); return null; }
  finally { busy(false); }
}

async function save() {
  const bytes = await getOutput(); if (!bytes) return;
  downloadBytes(bytes, outName());
  S.dirty = false; forget(S.id); if (!native) toast('Saved to Downloads.'); renderTabs();
  if (S.scrub) { const { scrubNews } = await import('./scrub.js'); if (!scrubNews()) setTimeout(() => toast('Blacked-out words are gone from the saved copy, bookmarks and comments too. Your original file still has them.', 6000), 1500); }
}

async function share() {
  const bytes = await getOutput(); if (!bytes) return;
  if (await nativeShare(new Blob([bytes], { type: 'application/pdf' }), outName(), 'application/pdf')) return;
  const file = new File([bytes], outName(), { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); }
    catch (e) { if (e.name !== 'AbortError') toast('Share failed — saved instead.'), downloadBytes(bytes, file.name); }
  } else { downloadBytes(bytes, file.name); toast('Sharing not supported here — saved to Downloads instead.', 3500); }
}

const need = () => S.pdf ? true : (toast('Open a PDF first.'), false);
async function lazy(file, fn) {
  let mod;
  try { mod = await import(file); }
  catch {
    try { mod = await import(file + '?retry=' + Date.now()); }   // one more try (weak signal)
    catch (e) {
      console.error(e);
      return toast(navigator.onLine ? 'Could not load that tool — the internet connection dropped. Tap it again.'
        : "You're offline. Connect to the internet once so this tool can download.", 5000);
    }
  }
  try { mod[fn](); } catch (e) { console.error(e); toast('Could not start that tool: ' + (e.message || e), 4000); }
}

/** Locks marks onto the pages before tools that rebuild the file. Returns false if user cancels. */
export function confirmBake() {
  return !mayChange() ? false : !S.annots.length && !Object.keys(S.ocr).length ? true
    : confirm('Your marks will be locked onto the pages (they can no longer be moved or edited, but Undo can bring them back). Continue?');
}

const ACTIONS = {
  open: () => { $('#filePdf').value = ''; $('#filePdf').click(); },
  save, share, redo, comments: () => need() && openComments(), find: () => need() && openFind(), bookmarks: () => need() && openBookmarks(), copytext: () => copyPicked(),
  print: () => need() && lazy('./print.js', 'openPrint'),
  reader: () => S.pdf ? openReader() : toast('Open a PDF first.'),
  forms: () => S.pdf ? openForms() : toast('Open a PDF first.'),
  details: () => lazy('./details.js', 'openDetails'),
  ocr: () => S.pdf ? openOcr(S.current || 1) : toast('Open a PDF first.'),
  create: () => openCreate(),
  convertfiles: () => openConvert(),
  vault: () => openVault(),
  organize: () => need() && lazy('./pages.js', 'openOrganize'),
  combine: () => lazy('./pages.js', 'openCombine'),
  blackword: () => need() && lazy('./redact.js', 'openBlackWord'),
  compare: () => need() && lazy('./compare.js', 'openCompare'),
  convert: () => need() && lazy('./convert.js', 'openConvert'),
  compress: () => need() && lazy('./compress.js', 'openCompress'),
  protect: () => need() && lazy('./compress.js', 'openProtect'),
  ai: () => need() && lazy('./ai.js', 'openAI'),
  templates: () => lazy('./templates.js', 'openTemplates'),
  stamps: () => need() && lazy('./templates.js', 'openStamps'),
  layout: () => need() && lazy('./layout.js', 'openLayout'),
  pdfimages: () => need() && lazy('./pdfimages.js', 'openPdfImages'),
  close: () => {},
  closepdf: () => closeDoc(),
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  $('#menu').hidden = true;
  ACTIONS[b.dataset.act]?.();
});
$('#btnOpen').onclick = ACTIONS.open;
$('#btnMenu').onclick = () => { $('#menu').hidden = false; $('#menu .sheet-body').scrollTop = 0; };
$('#menu').addEventListener('click', e => { if (e.target.id === 'menu') $('#menu').hidden = true; });

$('#filePdf').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  e.target.value = '';   // so picking the same file again still works
  if (!(isDesktop() && S.pdf) && S.dirty && !confirm('You have unsaved changes. Open a new file anyway?')) return;
  setTool('hand');
  await openAnyFile(new Uint8Array(await f.arrayBuffer()), f.name);
});

// Word, Excel and PowerPoint files are turned into a PDF first, then opened like any PDF.
async function openAnyFile(bytes, name) {
  if (isLockedFile(bytes)) {
    try { const f = await openLockedFile(bytes); if (f) await loadBytes(f.bytes, f.name, { newTab: true, priv: true }); }
    catch (e) { toast(e.message || String(e), 4500); }
    return;
  }
  if (!isOffice(name)) {
    const start = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
    if (!start.includes('%PDF') && !/\.pdf$/i.test(name)) return toast('This app opens PDF, Word, Excel, PowerPoint and locked files. "' + name + '" is something else.', 5000);
    return loadBytes(bytes, name, { newTab: true });
  }
  try {
    busy('Turning ' + name + ' into a PDF…');
    const pdf = await officeToPdf(bytes, name);
    await loadBytes(new Uint8Array(pdf), pdfName(name), { newTab: true });
    S.dirty = true;   // the new PDF isn't saved yet
    toast('Made a PDF from ' + name + '. Use Save to keep it.', 4000);
  } catch (e) { busy(false); toast('Could not open that file: ' + (e.message || e), 5000); }
}

window.addEventListener('beforeunload', e => { if (S.dirty || tabs.some(t => t?.dirty)) { e.preventDefault(); e.returnValue = ''; } });

if ('serviceWorker' in navigator && !native) navigator.serviceWorker.register('sw.js').catch(() => {});

// A PDF opened from another app ("Open with" or "Share") inside the Android app
async function openIncoming() {
  if (!native) return;
  let info = null;
  try { info = JSON.parse(native.getIncoming() || 'null'); } catch {}
  if (!info) return;
  if (!(isDesktop() && S.pdf) && S.dirty && !confirm('You have unsaved changes. Open the new file anyway?')) return;
  try {
    busy('Opening…');
    const res = await fetch(info.url);
    if (!res.ok) throw new Error('the other app did not hand over the file');
    const bytes = new Uint8Array(await res.arrayBuffer());
    setTool('hand');
    await openAnyFile(bytes, info.name || 'Document.pdf');
  } catch (e) { busy(false); toast('Could not open that file: ' + (e.message || e), 4500); }
}
// Installed on a computer: "Open with" from the file list
if ('launchQueue' in window) launchQueue.setConsumer(async p => {
  for (const h of p.files || []) {
    const f = await h.getFile();
    if (!(isDesktop() && S.pdf) && S.dirty && !confirm('You have unsaved changes. Open the new file anyway?')) return;
    setTool('hand'); await openAnyFile(new Uint8Array(await f.arrayBuffer()), f.name);
  }
});
setKeeper(() => [...tabs.map((t, i) => (i === active ? null : t)), S.pdf && { ...fileState(), id: S.id, dirty: S.dirty, private: S.private }].filter(t => t?.dirty && !t.password && !t.private));
offerBack(async t => { nextId = Math.max(nextId, ...t.annots.map(a => a.id || 0)) + 1; await loadBytes(t.bytes, t.name, { newTab: true, id: t.id }); S.annots = t.annots; S.ocr = t.ocr; S.dirty = true; S.pages.forEach(drawAnnots); updateUndo(); });

// Keyboard shortcuts on computers
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  const typing = /^(input|textarea|select)$/i.test(e.target.tagName), k = e.key.toLowerCase(), open = !$('#sheet').hidden;
  const go = { z: !typing && !open && (e.shiftKey ? redo : undo), y: !typing && !open && redo, s: !open && S.pdf && save, o: !open && ACTIONS.open, p: !open && S.pdf && ACTIONS.print, f: !open && S.pdf && ACTIONS.find }[k];
  if (go) { e.preventDefault(); go(); }
});
window.onIncomingFile = openIncoming;
openIncoming();

// Lock screen + Private files (js/vault.js)
initLock({
  getOutput, outName, hasPdf: () => !!S.pdf,
  openBytes: (bytes, name) => loadBytes(bytes, name, { newTab: true, priv: true }),
  pickFile: () => $('#filePdf').click(),
});

// Convert files (DocFlip) opens on top of the app, so the open PDF stays and nothing asks to "leave the page".
function openConvert() {
  $('#menu').hidden = true;
  const f = $('#convertFrame');
  if (!f.getAttribute('src')) f.src = 'convert.html';
  $('#convertPane').hidden = false;
}
function closeConvert() { $('#convertPane').hidden = true; }
window.addEventListener('message', e => {
  if (e.origin === location.origin && e.data?.type === 'closeConvert') closeConvert();
});
