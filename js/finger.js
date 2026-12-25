// Unlock with fingerprint or face. The document key is sealed with a secret that only the phone or computer gives out after a match:
// in the Android app by the phone's own key store (MainActivity.fingerSeal / fingerOpen), in a browser by a passkey (WebAuthn "prf").
import { native } from './ui.js';

const b64 = u8 => btoa(String.fromCharCode(...new Uint8Array(u8))), un = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)), rand = n => crypto.getRandomValues(new Uint8Array(n));
const SAY = { cancel: 'Fingerprint or face was not used.', gone: 'The fingerprints or faces on this device changed, so this was turned off. Use your PIN, then turn it on again.' };

let waiting = null;
window.onFinger = (ok, data) => { const w = waiting; waiting = null; if (w) ok ? w[0](data) : w[1](Object.assign(new Error(SAY[data] || SAY.cancel), { gone: data === 'gone' })); };
const ask = fn => new Promise((yes, no) => { waiting?.[1](new Error(SAY.cancel)); waiting = [yes, no]; fn(); });

export async function fingerReady() {
  try { if (native) return !!native.fingerReady && native.fingerReady() === true; return !!(window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch { return false; }
}
async function secretOf(id, salt) {
  let c; try { c = await navigator.credentials.get({ publicKey: { challenge: rand(32), allowCredentials: [{ type: 'public-key', id, transports: ['internal'] }], userVerification: 'required', timeout: 60000, extensions: { prf: { eval: { first: salt } } } } }); } catch { throw new Error(SAY.cancel); }
  const s = c?.getClientExtensionResults?.().prf?.results?.first; if (!s) throw new Error('This browser can\'t unlock files with a fingerprint yet. Your PIN still works.');
  const k = await crypto.subtle.importKey('raw', s, 'HKDF', false, ['deriveKey']); return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: new TextEncoder().encode('everlife-pdf-lock') }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Seals the document key. What it returns can be kept in the open: it's useless without the finger or face. */
export async function sealWithFinger(raw) {
  if (native) return { native: await ask(() => native.fingerSeal(b64(raw))) };
  const salt = rand(32); let c;
  try {
    c = await navigator.credentials.create({ publicKey: { challenge: rand(32), rp: { name: 'PDF Editor' }, user: { id: rand(16), name: 'PDF Editor lock', displayName: 'PDF Editor lock' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }, timeout: 60000, extensions: { prf: {} } } });
  } catch { throw new Error(SAY.cancel); }
  const id = new Uint8Array(c.rawId), iv = rand(12), data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await secretOf(id, salt), raw);
  return { id: b64(id), salt: b64(salt), iv: b64(iv), data: b64(data) };
}
export async function openWithFinger(f) {
  if (f.native) return un(await ask(() => native.fingerOpen(f.native)));
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: un(f.iv) }, await secretOf(un(f.id), un(f.salt)), un(f.data)));
}
