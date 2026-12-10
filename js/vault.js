// Lock screen + Private files. A PIN unlocks the app. Private files are kept inside the app,
// scrambled (AES-256-GCM) with a key made from the PIN (PBKDF2-SHA256). No server, no account:
// if the PIN is forgotten, nobody can open the private files again.
import { $, toast, openSheet, closeSheet, esc, fmtSize } from './ui.js';

const META = 'lock.v1', FAILS = 'lock.fails', ROUNDS = 310000, CHECK = 'everlife-unlocked';
const AUTO_LOCK_MS = 60 * 1000;          // lock again after a minute away from the app
let key = null, awayAt = 0, hooks = {};
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = u8 => btoa(String.fromCharCode(...new Uint8Array(u8)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const meta = () => { try { return JSON.parse(localStorage.getItem(META) || 'null'); } catch { return null; } };
export const lockIsOn = () => !!meta();
export const isUnlocked = () => !!key;

async function makeKey(pin, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ROUNDS, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(k, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv: b64(iv), data: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, bytes) };
}
const open = (k, box) => crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, k, box.data instanceof ArrayBuffer ? box.data : unb64(box.data));

/* ---------- storage (IndexedDB) ---------- */
function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('pdf-vault', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('files', mode), st = t.objectStore('files'); let out;
    Promise.resolve(fn(st)).then(v => { out = v; });
    t.oncomplete = () => { d.close(); res(out); }; t.onerror = () => { d.close(); rej(t.error); };
  });
}
const allRecords = () => tx('readonly', st => new Promise(r => { const q = st.getAll(); q.onsuccess = () => r(q.result); }));

/* ---------- PIN ---------- */
export async function setPin(pin) {
  if (String(pin).length < 4) throw new Error('Use at least 4 numbers or letters.');
  const salt = crypto.getRandomValues(new Uint8Array(16)), k = await makeKey(pin, salt);
  const check = await seal(k, enc.encode(CHECK));
  if (key && lockIsOn()) await rewrap(key, k);          // changing the PIN: re-scramble every private file
  localStorage.setItem(META, JSON.stringify({ salt: b64(salt), check: { iv: check.iv, data: b64(check.data) } }));
  key = k;
}
export async function tryPin(pin) {
  const m = meta(); if (!m) return true;
  const wait = waitLeft(); if (wait) throw new Error(`Too many tries. Wait ${Math.ceil(wait / 1000)} seconds.`);
  try {
    const k = await makeKey(pin, unb64(m.salt));
    if (dec.decode(await open(k, m.check)) !== CHECK) throw 0;
    key = k; localStorage.removeItem(FAILS); return true;
  } catch {
    const f = JSON.parse(localStorage.getItem(FAILS) || '{"n":0,"t":0}'); f.n++; f.t = Date.now();
    localStorage.setItem(FAILS, JSON.stringify(f));
    return false;
  }
}
function waitLeft() {
  const f = JSON.parse(localStorage.getItem(FAILS) || '{"n":0,"t":0}');
  if (f.n < 5) return 0;
  const ms = 30000 * 2 ** Math.min(f.n - 5, 6);       // 30 s, then longer each time
  return Math.max(0, f.t + ms - Date.now());
}
export function lockNow() { if (!lockIsOn()) return; key = null; showLockScreen(); }
export async function removeLock() {
  if ((await allRecords()).length) throw new Error('Delete or save out your private files first.');
  localStorage.removeItem(META); localStorage.removeItem(FAILS); key = null;
}
async function eraseEverything() {
  await tx('readwrite', st => st.clear());
  localStorage.removeItem(META); localStorage.removeItem(FAILS); key = null;
}

/* ---------- private files ---------- */
export async function addFile(bytes, name) {
  if (!key) throw new Error('Unlock first.');
  const body = await seal(key, bytes), nm = await seal(key, enc.encode(name));
  const rec = { id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()), size: bytes.byteLength, date: Date.now(), body, name: nm };
  await tx('readwrite', st => st.put(rec));
  return rec.id;
}
export async function listFiles() {
  if (!key) return [];
  const out = [];
  for (const r of await allRecords()) out.push({ id: r.id, size: r.size, date: r.date, name: dec.decode(await open(key, r.name)) });
  return out.sort((a, b) => b.date - a.date);
}
export async function readFile(id) {
  const r = await tx('readonly', st => new Promise(res => { const q = st.get(id); q.onsuccess = () => res(q.result); }));
  return { name: dec.decode(await open(key, r.name)), bytes: new Uint8Array(await open(key, r.body)) };
}
export const deleteFile = id => tx('readwrite', st => st.delete(id));
async function rewrap(oldK, newK) {
  for (const r of await allRecords()) {
    const body = await seal(newK, await open(oldK, r.body)), name = await seal(newK, await open(oldK, r.name));
    await tx('readwrite', st => st.put({ ...r, body, name }));
  }
}

/* ---------- screens ---------- */
function showLockScreen() {
  let el = $('#lockScreen');
  if (!el) {
    el = document.createElement('div'); el.id = 'lockScreen';
    el.innerHTML = `<div class="lock-card">
      <h1>PDF Editor</h1><p class="company">EverLife Software</p>
      <label for="lockPin">Enter your PIN to open your documents</label>
      <input id="lockPin" type="password" inputmode="numeric" autocomplete="off" enterkeyhint="go">
      <button class="btn primary big" id="lockGo">Unlock</button>
      <p id="lockMsg" role="alert"></p>
      <button class="btn row" id="lockForgot">Forgot your PIN?</button></div>`;
    document.body.appendChild(el);
    const go = async () => {
      const pin = $('#lockPin').value; $('#lockMsg').textContent = 'Checking…';
      try {
        if (await tryPin(pin)) { el.hidden = true; $('#lockPin').value = ''; $('#lockMsg').textContent = ''; hooks.onUnlock?.(); }
        else $('#lockMsg').textContent = 'That PIN is not right.';
      } catch (e) { $('#lockMsg').textContent = e.message; }
    };
    $('#lockGo').onclick = go;
    $('#lockPin').onkeydown = e => { if (e.key === 'Enter') go(); };
    $('#lockForgot').onclick = async () => {
      if (!confirm('There is no way to get a forgotten PIN back, and nobody can open the private files without it.\n\nErase all private files and remove the lock?')) return;
      await eraseEverything(); el.hidden = true; toast('Private files erased. The lock is off.', 4000);
    };
  }
  el.hidden = false; setTimeout(() => $('#lockPin')?.focus(), 50);
}

/** Call once at start. hooks: { getOutput, outName, openBytes, hasPdf } */
export function initLock(h) {
  hooks = h || {};
  if (lockIsOn()) showLockScreen();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) awayAt = Date.now();
    else if (lockIsOn() && key && awayAt && Date.now() - awayAt > AUTO_LOCK_MS) lockNow();
  });
}

export async function openVault() {
  if (!lockIsOn()) {
    const body = openSheet(`<h2>Lock &amp; private files</h2>
      <p>Set a PIN to lock this app. You can then keep <b>private files</b> inside the app. They are scrambled with your PIN, so nobody can read them without it.</p>
      <p><b>Write your PIN down somewhere safe.</b> If it's forgotten, the private files can't be opened by anyone.</p>
      <label for="pin1">New PIN (4 or more numbers or letters)</label><input type="password" id="pin1" inputmode="numeric" autocomplete="off" class="pin">
      <label for="pin2">Type it again</label><input type="password" id="pin2" inputmode="numeric" autocomplete="off" class="pin">
      <div class="actions"><button class="btn primary" id="pinSet">Turn on the lock</button><button class="btn" id="pinCancel">Cancel</button></div>`);
    $('#pinCancel', body).onclick = closeSheet;
    $('#pinSet', body).onclick = async () => {
      const a = $('#pin1', body).value, b = $('#pin2', body).value;
      if (a !== b) return toast('The two PINs don\'t match.');
      try { await setPin(a); toast('Lock is on. Private files are ready.', 3500); openVault(); }
      catch (e) { toast(e.message, 4000); }
    };
    return;
  }
  if (!key) return showLockScreen();
  const files = await listFiles();
  const body = openSheet(`<h2>Private files</h2>
    <p>Kept inside this app, scrambled with your PIN. They are not in Downloads.</p>
    ${hooks.hasPdf?.() ? '<button class="btn primary row" id="vAdd">Save this PDF to private files</button>' : ''}
    <div id="vList">${files.length ? files.map(f => `<div class="vrow" data-id="${f.id}"><div><b>${esc(f.name)}</b><small>${fmtSize(f.size)} · ${new Date(f.date).toLocaleDateString()}</small></div>
      <button class="btn" data-v="open">Open</button><button class="btn" data-v="del">Delete</button></div>`).join('') : '<p><i>No private files yet.</i></p>'}</div>
    <button class="btn row" id="vLock">Lock now</button>
    <button class="btn row" id="vPin">Change PIN</button>
    <button class="btn row" id="vOff">Turn off the lock</button>
    <button class="btn row" id="vClose">Close</button>`);
  $('#vClose', body).onclick = closeSheet;
  $('#vLock', body).onclick = () => { closeSheet(); lockNow(); };
  $('#vAdd', body) && ($('#vAdd', body).onclick = async () => {
    const bytes = await hooks.getOutput(); if (!bytes) return;
    await addFile(bytes, hooks.outName()); toast('Saved to private files.'); openVault();
  });
  $('#vPin', body).onclick = () => {
    const b2 = openSheet(`<h2>Change PIN</h2><label for="pin1">New PIN</label><input type="password" id="pin1" inputmode="numeric" autocomplete="off" class="pin">
      <label for="pin2">Type it again</label><input type="password" id="pin2" inputmode="numeric" autocomplete="off" class="pin">
      <div class="actions"><button class="btn primary" id="pinSet">Change PIN</button><button class="btn" id="pinCancel">Cancel</button></div>`);
    $('#pinCancel', b2).onclick = openVault;
    $('#pinSet', b2).onclick = async () => {
      if ($('#pin1', b2).value !== $('#pin2', b2).value) return toast('The two PINs don\'t match.');
      try { await setPin($('#pin1', b2).value); toast('PIN changed.'); openVault(); } catch (e) { toast(e.message, 4000); }
    };
  };
  $('#vOff', body).onclick = async () => {
    try { await removeLock(); closeSheet(); toast('The lock is off.'); } catch (e) { toast(e.message, 4000); }
  };
  $('#vList', body).onclick = async e => {
    const btn = e.target.closest('[data-v]'); if (!btn) return;
    const id = btn.closest('.vrow').dataset.id;
    if (btn.dataset.v === 'open') { const f = await readFile(id); closeSheet(); await hooks.openBytes(f.bytes, f.name); }
    else if (confirm('Delete this private file for good?')) { await deleteFile(id); openVault(); }
  };
}
