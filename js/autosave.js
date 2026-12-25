// Keeps unsaved work safe on this device, so a reload, crash or dead battery doesn't lose it.
// It is cleared as soon as the PDF is saved or closed. Password-locked and private files are never kept.
import { $, esc, toast } from './ui.js';

const DB = 'pdf-editor-work', STORE = 'open';
let keeper = () => [], timer = 0, busyNow = false, dbp = null, warned = false; const wrote = new Map();   // id -> the bytes object already stored
export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export const setKeeper = f => { keeper = f; };

const db = () => (dbp ||= new Promise((ok, no) => {
  const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => { r.result.createObjectStore(STORE); r.result.createObjectStore('bytes'); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
}));
async function run(mode, fn) {
  const d = await db();
  return new Promise((ok, no) => { const t = d.transaction([STORE, 'bytes'], mode); let out; fn(t.objectStore(STORE), t.objectStore('bytes'), v => { out = v; }); t.oncomplete = () => ok(out); t.onerror = t.onabort = () => no(t.error); });
}

/** Stores the open work a moment after the last change. */
export function remember() { clearTimeout(timer); timer = setTimeout(write, 1200); }
async function write() {
  if (busyNow) return remember(); busyNow = true;
  try {
    for (const t of keeper()) {
      if (!t.id) continue;
      await run('readwrite', (o, b) => {
        o.put({ name: t.name, annots: t.annots, ocr: t.ocr, time: Date.now() }, t.id);
        if (wrote.get(t.id) !== t.bytes) b.put(t.bytes, t.id);
      });
      wrote.set(t.id, t.bytes);
    }
  } catch (e) { console.warn('autosave', e); if (!warned && e?.name === 'QuotaExceededError') { warned = true; toast('This device is out of room, so unsaved work can\'t be kept safe. Save often.', 6000); } } finally { busyNow = false; }
}
export async function forget(id) {
  if (!id) return; clearTimeout(timer); wrote.delete(id);
  try { await run('readwrite', (o, b) => { o.delete(id); b.delete(id); }); } catch {}
  if (keeper().some(t => t.id !== id)) remember();
}
document.addEventListener('visibilitychange', () => { if (document.hidden && keeper().length) { clearTimeout(timer); write(); } });

/** On the start screen: offers unsaved work from last time. */
export async function offerBack(open) {
  let list = []; try { list = await run('readonly', (o, b, out) => { const r = [], c = o.openCursor(); c.onsuccess = () => { const k = c.result; if (k) { r.push({ ...k.value, id: k.key }); k.continue(); } else out(r); }; }) || []; } catch { return; }
  list = list.sort((a, b) => b.time - a.time).slice(0, 5); const box = $('#getBack'); if (!list.length) return;
  box.hidden = false;
  box.innerHTML = `<p><b>Unsaved work from last time</b></p>${list.map((t, i) => `<div class="back-row"><button class="btn big primary" data-back="${i}">Open ${esc(t.name)}</button><button class="btn" data-drop="${i}">Throw away</button></div>`).join('')}`;
  box.onclick = async e => {
    const b = e.target.closest('[data-back],[data-drop]'); if (!b) return; const t = list[b.dataset.back ?? b.dataset.drop];
    if (b.dataset.drop != null) { if (!confirm(`Throw away the unsaved work in "${t.name}"? This can't be undone.`)) return; await forget(t.id); }
    else {
      const bytes = await run('readonly', (o, s, out) => { const r = s.get(t.id); r.onsuccess = () => out(r.result); }); if (!bytes) { await forget(t.id); return toast('That work could not be found any more.'); }
      wrote.set(t.id, bytes); await open({ ...t, bytes });
    }
    b.closest('.back-row').remove(); if (!box.querySelector('.back-row')) box.hidden = true;
  };
}
