// Print: every page as a sharp picture on its own sheet, with your changes in it.
import { S, pdfjsLib, getOutput } from './app.js';
import { $, openSheet, closeSheet, toast, busy, native } from './ui.js';

/** "1-3, 7" → [1,2,3,7] */
export function pickPages(text, max) {
  const t = text.trim(); if (!t) return Array.from({ length: max }, (_, i) => i + 1);
  const out = new Set();
  for (const part of t.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:[-–](\d+))?$/); if (!m) return null;
    const a = +m[1], b = +(m[2] || a); if (!a || a > max || b < a) return null;
    for (let i = a; i <= Math.min(b, max); i++) out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}

export function openPrint() {
  if (native?.printFile) return printHere();
  if (native) return toast('To print from this app: ⋮ → Share PDF, then pick Print or your printer.', 6000);
  const n = S.pages.length;
  const body = openSheet(`<h2>Print</h2><p>${n} ${n === 1 ? 'page' : 'pages'}. Your changes are included.</p>
    <label for="prPages"><b>Which pages?</b></label><input type="text" id="prPages" inputmode="text" placeholder="All, or like 1-3, 7" autocomplete="off">
    <div class="actions"><button class="btn" id="cancel">Cancel</button><button class="btn primary" id="go">Print</button></div>`);
  $('#cancel', body).onclick = closeSheet;
  $('#go', body).onclick = async () => { const list = pickPages($('#prPages', body).value, n); if (!list) return toast(`Type page numbers from 1 to ${n}, like 1-3, 7.`); closeSheet(); await printPages(list); };
}

/** In the Android app: the phone's own print screen, where pages, copies and printer are picked. */
async function printHere() {
  const bytes = await getOutput(); if (!bytes) return; const msg = native.printFile(S.name, (await blobText(bytes)).split(',')[1]); if (msg) toast(msg, 5000);
}
const blobText = bytes => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(new Blob([bytes])); });

async function printPages(list) {
  const bytes = await getOutput(); if (!bytes) return;
  const box = $('#printBox'), urls = []; let stop = false; box.innerHTML = '';
  const clean = () => { box.innerHTML = ''; urls.forEach(u => URL.revokeObjectURL(u)); };
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice(0), ...(S.password ? { password: S.password } : {}) }).promise;
  try {
    let size = null; const dpi = list.length > 60 ? 130 : 200;
    for (const [i, n] of list.entries()) {
      busy(`Getting page ${i + 1} of ${list.length} ready…`, () => { stop = true; }); if (stop) return clean();
      const page = await pdf.getPage(n), v = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: Math.min(dpi / 72, Math.sqrt(9e6 / (v.width * v.height))) }), c = document.createElement('canvas');
      size ||= v; c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp, intent: 'print' }).promise;
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92)); c.width = 0; page.cleanup();
      const img = new Image(); urls.push(img.src = URL.createObjectURL(blob)); await img.decode().catch(() => {});
      const d = document.createElement('div'); d.className = 'sheet-print'; if ((v.width > v.height) !== (size.width > size.height)) d.classList.add('turned'); d.appendChild(img); box.appendChild(d);
    }
    $('#printSize').textContent = `@page { size: ${size.width}pt ${size.height}pt; margin: 0; }`;
    busy(false);
    window.addEventListener('afterprint', () => setTimeout(clean, 1000), { once: true });
    window.print();
  } catch (e) { console.error(e); clean(); toast('Could not print: ' + (e.message || e), 4500); }
  finally { busy(false); pdf.destroy(); }
}
