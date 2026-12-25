// Search in the PDF, the bookmarks list, tapping links, and copying words off the page.
import { S, pdfjsLib, drawAll, setTool } from './app.js';
import { $, openSheet, closeSheet, toast, esc } from './ui.js';
import { findWord, openItems, openWords, placeOf } from './redact.js';
import { coversOn, wordSpots } from './pagewords.js';

/* ---------------- Search ---------------- */

let turn = 0;
export function openFind() {
  const bar = $('#findBar'); bar.hidden = false; const inp = $('#findText'); inp.focus(); inp.select();
  if (!bar.dataset.on) {
    bar.dataset.on = 1; let t = 0;
    inp.oninput = () => { clearTimeout(t); t = setTimeout(() => look(inp.value), 300); };
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(t); S.found?.text === inp.value.trim() ? move(e.shiftKey ? -1 : 1) : look(inp.value); } else if (e.key === 'Escape') closeFind(); };
    $('#findNext').onclick = () => move(1); $('#findPrev').onclick = () => move(-1); $('#findClose').onclick = closeFind;
  }
  if (inp.value.trim()) look(inp.value);
}
export function closeFind() { turn++; $('#findBar').hidden = true; S.found = null; drawAll(); }

async function look(text) {
  const mine = ++turn, n = $('#findCount'); text = text.trim();
  if (!text) { S.found = null; n.textContent = ''; return drawAll(); }
  n.textContent = '…';
  try {
    const r = await findWord(text, true, { quick: true, stop: () => mine !== turn, note: p => { n.textContent = `… ${p}/${S.pages.length}`; } });
    if (mine !== turn) return;
    const here = S.current || 1, first = r.boxes.find(b => b.page >= here);
    S.found = { text, boxes: r.boxes, count: r.count, at: first ? first.hit : 0 };
    if (r.count) go(); else { drawAll(); n.textContent = 'None'; }
    if (!r.count && r.blank.length) toast(`${r.blank.length === S.pages.length ? 'This PDF is' : 'Some pages are'} a scan, so there are no words to search. Use ⋮ → OCR first.`, 6000);
  } catch (e) { console.error(e); n.textContent = ''; toast('Could not search: ' + (e.message || e), 4000); }
}
function move(d) { const f = S.found; if (!f?.count) return; f.at = (f.at + d + f.count) % f.count; go(); }
function go() {
  const f = S.found, b = f.boxes.find(b => b.hit === f.at), p = S.pages[b.page - 1], v = $('#viewer');
  $('#findCount').textContent = `${f.at + 1} of ${f.count}`; drawAll();
  const k = p.el.clientHeight / p.h, top = p.el.getBoundingClientRect().top - v.getBoundingClientRect().top + v.scrollTop + b.y * k;
  v.scrollTo({ top: Math.max(0, top - v.clientHeight / 3) });
  const left = p.el.getBoundingClientRect().left - v.getBoundingClientRect().left + v.scrollLeft + b.x * k;
  if (left < v.scrollLeft || left + b.w * k > v.scrollLeft + v.clientWidth) v.scrollLeft = Math.max(0, left - 30);
}

/* ---------------- Bookmarks and links ---------------- */

/** Scrolls to where a bookmark or link points. */
export async function goTo(dest) {
  try {
    const d = typeof dest === 'string' ? await S.pdf.getDestination(dest) : dest; if (!Array.isArray(d)) return toast('That spot is not in this file.');
    const i = typeof d[0] === 'number' ? d[0] : await S.pdf.getPageIndex(d[0]), p = S.pages[i]; if (!p) return toast('That page is not in this file.');
    const v = $('#viewer'), kind = d[1]?.name, y = kind === 'XYZ' ? d[3] : /^FitB?H$/.test(kind) ? d[2] : null;
    let top = p.el.getBoundingClientRect().top - v.getBoundingClientRect().top + v.scrollTop - 8;
    if (typeof y === 'number') top += Math.max(0, Math.min(p.h, p.vp.convertToViewportPoint(typeof d[2] === 'number' && kind === 'XYZ' ? d[2] : 0, y)[1])) * p.el.clientHeight / p.h;
    v.scrollTo({ top: Math.max(0, top) });
  } catch (e) { console.warn(e); toast('That spot is not in this file.'); }
}

export async function openBookmarks() {
  const list = await S.pdf.getOutline().catch(() => null);
  if (!list?.length) return toast('This PDF has no bookmarks.');
  const flat = []; const row = (it, d) => { const i = flat.push(it) - 1; return `<button class="btn row mark" style="margin-left:${Math.min(d, 6) * 18}px;width:calc(100% - ${Math.min(d, 6) * 18}px)" data-m="${i}">${esc(it.title || 'No name')}</button>${(it.items || []).map(k => row(k, d + 1)).join('')}`; };
  const body = openSheet(`<h2>Bookmarks</h2>${list.map(it => row(it, 0)).join('')}<div class="actions"><button class="btn" id="cancel">Close</button></div>`);
  body.classList.add('tall'); $('#cancel', body).onclick = closeSheet;
  body.querySelectorAll('[data-m]').forEach(b => (b.onclick = () => { const it = flat[+b.dataset.m]; closeSheet(); it.dest ? goTo(it.dest) : it.url ? openLink(it.url) : toast('This bookmark goes nowhere.'); }));
}

/** Web links always show their real address first, so nobody gets tricked by the words on the page. */
export function openLink(url) {
  if (!/^(https?:|mailto:|tel:)/i.test(url)) return toast('That kind of link is blocked to keep you safe.');
  const body = openSheet(`<h2>Open this link?</h2><p style="overflow-wrap:anywhere"><b>${esc(url)}</b></p><p>It leaves the app. Only open it if you trust it.</p>
    <div class="actions"><button class="btn" id="cancel">Cancel</button><a class="btn primary" id="goLink" target="_blank" rel="noopener noreferrer">Open</a></div>`);
  $('#goLink', body).href = url; $('#goLink', body).onclick = () => setTimeout(closeSheet, 50); $('#cancel', body).onclick = closeSheet;
}
export function linkAt(p, x, y) { return (p.links || []).find(l => x >= l.x && x <= l.x + l.w && y >= l.y && y <= l.y + l.h); }
export function followLink(l) { l.url ? openLink(l.url) : goTo(l.dest); }

/* ---------------- Copy words off the page ---------------- */

/** Lays invisible, selectable words over a page while the Copy tool is on. */
export async function wordLayer(p) {
  if (p.words || S.tool !== 'copy') return;
  const div = p.words = document.createElement('div'); div.className = 'words';
  const pen = document.createElement('canvas').getContext('2d'), covers = coversOn(p), k = () => p.el.clientWidth / p.w;
  const tc = p.text ||= await p.page.getTextContent(), items = openItems(p, tc.items).filter(i => 'str' in i); if (p.words !== div) return;
  const put = (t, x, y, w, size, angle = 0) => {
    const s = document.createElement('span'); s.textContent = t; pen.font = `${size}px sans-serif`; const own = pen.measureText(t).width || 1;
    s.style.cssText = `left:${x}px;top:${y}px;font-size:${size}px;transform:rotate(${-angle}rad) scaleX(${w / own})`; div.appendChild(s);
  };
  const hid = w => covers.some(c => Math.min(w.x + w.w, c.x + c.w) - Math.max(w.x, c.x) > w.w / 2 && Math.min(w.y + w.h, c.y + c.h) - Math.max(w.y, c.y) > w.h * .4);
  for (const it of items) {
    if (it.str.trim() && it.str !== '[blacked out]') {
      const a = placeOf(p.vp, it), level = Math.abs(Math.sin(a.angle)) < .02;
      if (level && covers.length) { for (const w of wordSpots(a, it.str)) if (!hid(w)) put(w.str + ' ', w.x, a.by - a.size * .9, w.w * (w.str.length + 1) / w.str.length, a.size); }
      else if (level || !hid(a)) put(it.str, a.bx - Math.sin(a.angle) * a.size * .9, a.by - Math.cos(a.angle) * a.size * .9, it.width || 1, a.size, a.angle);
    } else if (it.str) div.append(' ');
    if (it.hasEOL) div.appendChild(document.createElement('br'));
  }
  if (!items.some(i => i.str.trim())) for (const w of openWords(p.num, S.ocr[p.num]) || []) if (!hid(w)) put(w.text + ' ', w.x, w.y, w.w * (w.text.length + 1) / w.text.length, w.h * .9);
  div.style.width = p.w + 'px'; div.style.height = p.h + 'px'; div.style.transform = `scale(${k()})`; p.el.appendChild(div);
}
export function dropWords(p) { p.words?.remove(); p.words = null; }

const picked = () => { const s = getSelection(); return s && !s.isCollapsed && s.anchorNode?.parentElement?.closest('.words') ? s.toString().replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim() : ''; };
document.addEventListener('selectionchange', () => { const b = $('#copyPill'); if (b) b.hidden = S.tool !== 'copy' || !picked(); });
export async function copyPicked(text = picked()) {
  if (!text) return;
  try { await navigator.clipboard.writeText(text); }
  catch { const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); if (!ok) return toast('Copying is blocked here. Press and hold the words instead.'); }
  toast('Copied.'); getSelection().removeAllRanges(); $('#copyPill').hidden = true;
}
/** Copy tapped twice: the whole page at once. */
export async function copyPage() {
  const { wordsNow, scanWords, typedOn } = await import('./pagewords.js'), { paragraphs } = await import('./reader.js'), P = S.pages[(S.current || 1) - 1];
  const t = paragraphs(await wordsNow(P)).map(x => x.text).join('\n\n') || [scanWords(P).map(w => w.text).join(' '), typedOn(P)].filter(Boolean).join('\n');
  t ? copyPicked(t) : toast('No words on this page. If it is a scan, use ⋮ → OCR first.');
}
