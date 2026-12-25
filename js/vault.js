// Lock screen, locked documents and security questions.
// - A PIN locks the app. A random "document key" scrambles locked documents (AES-256-GCM).
// - The document key is stored twice on this device: wrapped with the PIN, and wrapped with the
//   answers to 3 security questions (both via PBKDF2-SHA256). Answers reset a forgotten PIN.
// - Locked documents are saved to the device's Downloads as .pdflock files. Each file also carries
//   the document key wrapped with the PIN it was saved with, so it opens on another device with that PIN.
import { $, toast, openSheet, closeSheet, esc, native, downloadBytes } from './ui.js';
import { fingerReady, sealWithFinger, openWithFinger } from './finger.js';

const META = 'lock.v2', FAILS = 'lock.fails', ROUNDS = 310000, MIN_PIN = 6;
const MAGIC = 'EVLOCK2\n', AUTO_LOCK_MS = 60 * 1000;
export const QUESTIONS = [
  'What was the name of your first pet?',
  'What city were you born in?',
  'What was the name of your elementary school?',
  "What is your mother's middle name?",
  'What was the make of your first car?',
  'What street did you live on as a child?',
  'What was your childhood nickname?',
  'What is the name of your favorite teacher?',
  'What was the first concert you went to?',
  "What is your oldest cousin's first name?",
];
let docKey = null, docRaw = null, awayAt = 0, hooks = {};
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = u8 => { u8 = new Uint8Array(u8); let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const meta = () => { try { return JSON.parse(localStorage.getItem(META) || 'null'); } catch { return null; } };
export const lockIsOn = () => !!meta();
export const isUnlocked = () => !!docKey;
export const normAnswer = a => String(a || '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function slowKey(secret, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ROUNDS, hash: 'SHA-256' }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(k, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return { iv: b64(iv), data: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, bytes)) };
}
const unseal = async (k, box) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, k, unb64(box.data)));
async function wrapWith(secret, raw) { const salt = crypto.getRandomValues(new Uint8Array(16)); return { salt: b64(salt), box: await seal(await slowKey(secret, salt), raw) }; }
const unwrapWith = async (secret, w) => unseal(await slowKey(secret, unb64(w.salt)), w.box);
const useRaw = async raw => { docRaw = raw; docKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']); };
const answersSecret = (ids, answers) => ids.map((id, i) => id + ':' + normAnswer(answers[i])).join('|');

/* ---------- PIN + questions ---------- */
/** Turn the lock on. answers: three strings for question ids qids. */
export async function setupLock(pin, qids, answers) {
  checkPin(pin);
  if (new Set(qids).size !== 3 || qids.some(i => !(i in QUESTIONS))) throw new Error('Pick three different questions.');
  if (answers.some(a => normAnswer(a).length < 2)) throw new Error('Answer all three questions.');
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const m = { kid: b64(crypto.getRandomValues(new Uint8Array(9))), pin: await wrapWith(pin, raw), qids, qs: await wrapWith(answersSecret(qids, answers), raw) };
  localStorage.setItem(META, JSON.stringify(m)); localStorage.removeItem(FAILS);
  await useRaw(raw);
}
function checkPin(pin) { if (String(pin).length < MIN_PIN) throw new Error(`Use at least ${MIN_PIN} numbers or letters.`); }
export async function changePin(pin) {
  checkPin(pin); if (!docRaw) throw new Error('Unlock first.');
  const m = meta(); m.pin = await wrapWith(pin, docRaw); localStorage.setItem(META, JSON.stringify(m));
}
async function guarded(fn) {
  const wait = waitLeft(); if (wait) throw new Error(`Too many tries. Wait ${Math.ceil(wait / 1000)} seconds.`);
  try { await useRaw(await fn()); localStorage.removeItem(FAILS); return true; }
  catch { const f = fails(); f.n++; f.t = Date.now(); localStorage.setItem(FAILS, JSON.stringify(f)); return false; }
}
export const tryPin = pin => guarded(() => unwrapWith(pin, meta().pin));
/** Forgot PIN: answer the 3 questions, then choose a new PIN. */
export async function resetWithAnswers(answers, newPin) {
  checkPin(newPin);
  const m = meta();
  if (!await guarded(() => unwrapWith(answersSecret(m.qids, answers), m.qs))) return false;
  await changePin(newPin); return true;
}
const fails = () => { try { return JSON.parse(localStorage.getItem(FAILS)) || { n: 0, t: 0 }; } catch { return { n: 0, t: 0 }; } };
function waitLeft() {
  const f = fails(); if (f.n < 5) return 0;
  return Math.max(0, f.t + 30000 * 2 ** Math.min(f.n - 5, 6) - Date.now());   // 30 s, then longer each time
}
const waitMsg = fallback => waitLeft() ? `Too many tries. Wait ${Math.ceil(waitLeft() / 1000)} seconds.` : fallback;
/** Fingerprint or face: a third way to reach the document key, next to the PIN and the questions. */
export async function setFinger(on) {
  if (on && !docRaw) throw new Error('Unlock first.');
  const box = on ? await sealWithFinger(docRaw) : null, m = meta(); if (!m) return; if (box) m.fp = box; else delete m.fp; localStorage.setItem(META, JSON.stringify(m));
}
async function tryFinger() {
  const m = meta(); if (!m?.fp) return false;
  try { await useRaw(await openWithFinger(m.fp)); localStorage.removeItem(FAILS); return true; }
  catch (e) { if (e.gone) await setFinger(false); throw e; }
}
export function lockNow() { if (!lockIsOn()) return; docKey = docRaw = null; showLockScreen(); }
export function removeLock() { localStorage.removeItem(META); localStorage.removeItem(FAILS); docKey = docRaw = null; }

/* ---------- locked documents (.pdflock in Downloads) ---------- */
export const isLockedFile = bytes => !!bytes && bytes.length > 12 && dec.decode(bytes.subarray(0, 8)) === MAGIC;

export async function lockBytes(pdfBytes, name, pin) {
  if (!docKey) throw new Error('Unlock first.');
  const head = { kid: meta().kid, pin: await wrapWith(pin, docRaw), name: await seal(docKey, enc.encode(name)) };
  const body = await seal(docKey, pdfBytes);
  head.iv = body.iv;
  const h = enc.encode(JSON.stringify(head)), data = unb64(body.data);
  const out = new Uint8Array(12 + h.length + data.length);
  out.set(enc.encode(MAGIC)); new DataView(out.buffer).setUint32(8, h.length); out.set(h, 12); out.set(data, 12 + h.length);
  return out;
}
function readLocked(bytes) {
  const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(8);
  return { head: JSON.parse(dec.decode(bytes.subarray(12, 12 + n))), data: bytes.subarray(12 + n) };
}
async function decryptWith(key, head, data) {
  const pdf = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(head.iv) }, key, data));
  return { name: dec.decode(await unseal(key, head.name)), bytes: pdf };
}
/** Opens a .pdflock file. Uses this phone's key if it matches, otherwise asks for the PIN it was saved with. */
export async function openLockedFile(bytes, askPin = askFilePin) {
  const { head, data } = readLocked(bytes);
  if (lockIsOn() && !docKey) { showLockScreen(); throw new Error('Unlock the app first, then open the file again.'); }
  if (docKey && head.kid === meta()?.kid) return decryptWith(docKey, head, data);
  const pin = await askPin(); if (pin == null) return null;
  let raw;
  try { raw = await unwrapWith(pin, head.pin); } catch { throw new Error('That PIN does not open this file.'); }
  return decryptWith(await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']), head, data);
}
function askFilePin() {
  return new Promise(res => {
    const body = openSheet(`<h2>Locked document</h2><p>This file was locked on another phone, or with an older PIN. Enter the PIN it was saved with.</p>
      <input type="password" id="filePin" class="pin" inputmode="numeric" autocomplete="off">
      <div class="actions"><button class="btn primary" id="fpGo">Open</button><button class="btn" id="fpNo">Cancel</button></div>`, () => res(null));
    $('#fpGo', body).onclick = () => { const v = $('#filePin', body).value; res(v); closeSheet(); };
    $('#fpNo', body).onclick = () => closeSheet();
  });
}
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`; };
async function saveLocked() {
  const pin = await askThisPin(); if (pin == null) return;
  if (!await guarded(() => unwrapWith(pin, meta().pin))) { toast(waitMsg('That PIN is not right.')); return saveLocked(); }
  const pdf = await hooks.getOutput(); if (!pdf) return;
  const out = await lockBytes(pdf, hooks.outName(), pin);
  // The real file name is hidden inside the locked file.
  downloadBytes(out, `Locked document ${stamp()}.pdflock`, 'application/octet-stream');
  closeSheet();
  if (!native) toast('Locked copy saved to Downloads.', 3500);
}
function askThisPin() {
  return new Promise(res => {
    const body = openSheet(`<h2>Save a locked copy</h2><p>A locked copy goes to your <b>Downloads</b> folder. Only this app can open it, with your PIN. Enter your PIN to save it.</p>
      <input type="password" id="savePin" class="pin" inputmode="numeric" autocomplete="off">
      <div class="actions"><button class="btn primary" id="spGo">Save to Downloads</button><button class="btn" id="spNo">Cancel</button></div>`, () => res(null));
    $('#spGo', body).onclick = () => res($('#savePin', body).value);
    $('#spNo', body).onclick = () => closeSheet();
  });
}

/* ---------- screens ---------- */
const qSelect = (id, pick) => `<select id="${id}" class="qsel">${QUESTIONS.map((q, i) => `<option value="${i}"${i === pick ? ' selected' : ''}>${esc(q)}</option>`).join('')}</select>`;

function showLockScreen() {
  let el = $('#lockScreen');
  if (!el) { el = document.createElement('div'); el.id = 'lockScreen'; document.body.appendChild(el); }
  el.innerHTML = `<div class="lock-card">
      <h1>PDF Editor</h1><p class="company">EverLife Software</p>
      <label for="lockPin">Enter your PIN to open your documents</label>
      <input id="lockPin" type="password" inputmode="numeric" autocomplete="off" enterkeyhint="go">
      <button class="btn primary big" id="lockGo">Unlock</button>
      ${meta()?.fp ? '<button class="btn big" id="lockFinger">Use fingerprint or face</button>' : ''}
      <p id="lockMsg" role="alert"></p>
      <button class="btn row" id="lockForgot">Forgot your PIN?</button></div>`;
  const go = async () => {
    $('#lockMsg').textContent = 'Checking…';
    try {
      if (await tryPin($('#lockPin').value)) { el.hidden = true; hooks.onUnlock?.(); }
      else $('#lockMsg').textContent = waitMsg('That PIN is not right.');
    } catch (e) { $('#lockMsg').textContent = e.message; }
  };
  $('#lockGo').onclick = go;
  if ($('#lockFinger')) $('#lockFinger').onclick = async () => {
    $('#lockMsg').textContent = '';
    try { if (await tryFinger()) { el.hidden = true; hooks.onUnlock?.(); } } catch (e) { $('#lockMsg').textContent = e.message; if (!meta()?.fp) $('#lockFinger').hidden = true; }
  };
  $('#lockPin').onkeydown = e => { if (e.key === 'Enter') go(); };
  $('#lockForgot').onclick = showForgot;
  el.hidden = false; setTimeout(() => $('#lockPin')?.focus(), 50);
}

function showForgot() {
  const el = $('#lockScreen'), m = meta();
  el.innerHTML = `<div class="lock-card left">
    <h2>Reset your PIN</h2><p>Answer your three security questions.</p>
    ${m.qids.map((q, i) => `<label for="fa${i}">${esc(QUESTIONS[q])}</label><input id="fa${i}" type="text" autocomplete="off" class="ans">`).join('')}
    <label for="np1">New PIN (${MIN_PIN} or more numbers or letters)</label><input id="np1" type="password" inputmode="numeric" autocomplete="off" class="pin">
    <label for="np2">Type the new PIN again</label><input id="np2" type="password" inputmode="numeric" autocomplete="off" class="pin">
    <button class="btn primary big" id="fGo">Reset PIN</button><p id="lockMsg" role="alert"></p>
    <button class="btn row" id="fBack">Back</button></div>`;
  $('#fBack').onclick = showLockScreen;
  $('#fGo').onclick = async () => {
    const msg = $('#lockMsg');
    if ($('#np1').value !== $('#np2').value) { msg.textContent = 'The two PINs don\'t match.'; return; }
    msg.textContent = 'Checking…';
    try {
      if (await resetWithAnswers([0, 1, 2].map(i => $('#fa' + i).value), $('#np1').value)) { el.hidden = true; toast('PIN reset. You\'re in.', 3500); hooks.onUnlock?.(); }
      else msg.textContent = waitMsg('One or more answers are not right.');
    } catch (e) { msg.textContent = e.message; }
  };
}

/** Call once at start. hooks: { getOutput, outName, openBytes, hasPdf, pickFile } */
export function initLock(h) {
  hooks = h || {};
  if (localStorage.getItem('lock.v1')) { localStorage.removeItem('lock.v1'); localStorage.removeItem(FAILS); }  // first version is replaced
  try { indexedDB.deleteDatabase('pdf-vault'); } catch {}
  if (lockIsOn()) showLockScreen();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) awayAt = Date.now();
    else if (lockIsOn() && docKey && awayAt && Date.now() - awayAt > AUTO_LOCK_MS) lockNow();
  });
}

export async function openVault() {
  if (!lockIsOn()) {
    const body = openSheet(`<h2>Lock &amp; locked documents</h2>
      <p>Set a PIN to lock this app. You can then save <b>locked copies</b> of your PDFs to your Downloads folder. Nobody can open them without this app and your PIN.</p>
      <label for="pin1">New PIN (${MIN_PIN} or more numbers or letters)</label><input type="password" id="pin1" inputmode="numeric" autocomplete="off" class="pin">
      <label for="pin2">Type it again</label><input type="password" id="pin2" inputmode="numeric" autocomplete="off" class="pin">
      <h3>Security questions</h3><p>Pick three. If you forget your PIN, answering these lets you set a new one.</p>
      ${[0, 1, 2].map(i => `<label for="q${i}">Question ${i + 1}</label>${qSelect('q' + i, i)}<input type="text" id="a${i}" autocomplete="off" class="ans" placeholder="Your answer">`).join('')}
      <div class="actions"><button class="btn primary" id="pinSet">Turn on the lock</button><button class="btn" id="pinCancel">Cancel</button></div>`);
    $('#pinCancel', body).onclick = closeSheet;
    $('#pinSet', body).onclick = async () => {
      if ($('#pin1', body).value !== $('#pin2', body).value) return toast('The two PINs don\'t match.');
      const qids = [0, 1, 2].map(i => +$('#q' + i, body).value), ans = [0, 1, 2].map(i => $('#a' + i, body).value);
      const b = $('#pinSet', body); b.disabled = true; b.textContent = 'Setting up…';
      try { await setupLock($('#pin1', body).value, qids, ans); toast('Lock is on.', 3000); openVault(); }
      catch (e) { toast(e.message, 4000); b.disabled = false; b.textContent = 'Turn on the lock'; }
    };
    return;
  }
  if (!docKey) return showLockScreen();
  const body = openSheet(`<h2>Lock &amp; locked documents</h2>
    <p>Locked copies are saved to your <b>Downloads</b> folder. To open one, tap <b>Open file</b> at the top and pick it.</p>
    ${hooks.hasPdf?.() ? '<button class="btn primary row" id="vAdd">Save a locked copy of this PDF to Downloads</button>' : '<p><i>Open a PDF first to save a locked copy of it.</i></p>'}
    <button class="btn row" id="vOpen">Open a locked document</button>
    <button class="btn row" id="vLock">Lock now</button>
    <button class="btn row" id="vFinger" hidden></button>
    <button class="btn row" id="vPin">Change PIN</button>
    <button class="btn row" id="vOff">Turn off the lock</button>
    <button class="btn row" id="vClose">Close</button>`);
  $('#vClose', body).onclick = closeSheet;
  const fb = $('#vFinger', body), has = () => !!meta()?.fp, paint = () => { fb.textContent = has() ? 'Turn off fingerprint or face' : 'Unlock with fingerprint or face'; fb.hidden = false; };
  fingerReady().then(ok => { if (ok || has()) paint(); });
  fb.onclick = async () => { fb.disabled = true; try { await setFinger(!has()); toast(has() ? 'Done. You can now unlock with your fingerprint or face. Your PIN still works.' : 'Turned off. Use your PIN to unlock.', 4500); } catch (e) { toast(e.message, 5000); } fb.disabled = false; paint(); };
  $('#vOpen', body).onclick = () => { closeSheet(); hooks.pickFile?.(); };
  $('#vLock', body).onclick = () => { closeSheet(); lockNow(); };
  $('#vAdd', body) && ($('#vAdd', body).onclick = saveLocked);
  $('#vPin', body).onclick = () => {
    const b2 = openSheet(`<h2>Change PIN</h2><label for="pin1">New PIN (${MIN_PIN} or more)</label><input type="password" id="pin1" inputmode="numeric" autocomplete="off" class="pin">
      <label for="pin2">Type it again</label><input type="password" id="pin2" inputmode="numeric" autocomplete="off" class="pin">
      <p>Locked copies you already saved still open in this app. On another phone, they need the PIN they were saved with.</p>
      <div class="actions"><button class="btn primary" id="pinSet">Change PIN</button><button class="btn" id="pinCancel">Cancel</button></div>`);
    $('#pinCancel', b2).onclick = openVault;
    $('#pinSet', b2).onclick = async () => {
      if ($('#pin1', b2).value !== $('#pin2', b2).value) return toast('The two PINs don\'t match.');
      try { await changePin($('#pin1', b2).value); toast('PIN changed.'); openVault(); } catch (e) { toast(e.message, 4000); }
    };
  };
  $('#vOff', body).onclick = () => {
    if (!confirm('Turn off the lock?\n\nLocked copies in Downloads stay locked. They can still be opened with the PIN they were saved with.')) return;
    removeLock(); closeSheet(); toast('The lock is off.');
  };
}
