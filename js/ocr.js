// OCR: reads the words in a scanned page picture. Runs fully on the device (no internet needed).
import { S } from './app.js';
import { remember } from './autosave.js';
import { $, openSheet, closeSheet, toast, busy, esc } from './ui.js';

const base = new URL('../vendor/ocr/', import.meta.url).href;
let loading = null;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve();
  return loading ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = base + 'tesseract.min.js'; s.onload = res; s.onerror = () => rej(new Error('OCR engine failed to load'));
    document.head.appendChild(s);
  });
}

/** Languages it can read. The files sit in vendor/ocr/lang and are only loaded when picked. */
export const LANGS = { eng: 'English', spa: 'Spanish', fra: 'French', deu: 'German', ita: 'Italian', por: 'Portuguese', vie: 'Vietnamese', rus: 'Russian', chi_sim: 'Chinese (simplified)', jpn: 'Japanese', kor: 'Korean', ara: 'Arabic', hin: 'Hindi' };
const lang = () => (LANGS[localStorage.getItem('ocr.lang')] ? localStorage.getItem('ocr.lang') : 'eng');
let reader = null, readerFor = '', idle = 0, progress = null;
/** One reading engine is kept for a moment, so many pages in a row go faster. */
async function engine() {
  await loadTesseract(); clearTimeout(idle); const want = lang();
  if (reader && readerFor !== want) await stopReader();
  if (!reader) {
    readerFor = want;
    reader = await Tesseract.createWorker(want === 'eng' ? 'eng' : [want, 'eng'], 1, { workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', gzip: true, cacheMethod: 'none',
      logger: m => m.status === 'recognizing text' && progress?.(Math.round(m.progress * 100)) });
  }
  return reader;
}
export async function stopReader() { clearTimeout(idle); const r = reader; reader = null; if (r) await r.terminate().catch(() => {}); }

/** Reads one page picture. Gives {text, words, paras} — paras are {text, size} like normal PDF text. */
export async function readScan(page, onProgress) {
  // ~1700px wide is sharp enough for print text but light on memory
  const scale = Math.min(3, 1700 / page.getViewport({ scale: 1 }).width);
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const worker = await engine(); progress = onProgress; const tight = /^(chi_sim|jpn)$/.test(readerFor);
  try {
    const { data } = await worker.recognize(c);
    const words = (data.words || []).filter(w => w.confidence > 30 && w.text.trim()).map(w => ({
      text: w.text,
      x: w.bbox.x0 / scale, y: w.bbox.y0 / scale,
      w: (w.bbox.x1 - w.bbox.x0) / scale, h: (w.bbox.y1 - w.bbox.y0) / scale,
    }));
    const good = l => (l.words || []).filter(w => w.confidence > 30 && w.text.trim());
    const paras = (data.paragraphs || []).map(p => {
      const lines = (p.lines || []).filter(l => good(l).length), hs = lines.map(l => (l.bbox.y1 - l.bbox.y0) / scale * 0.8).sort((a, b) => a - b);
      const text = lines.map(l => good(l).map(w => w.text).join(tight ? '' : ' ')).reduce((a, t) => a.endsWith('-') ? a.slice(0, -1) + t : a ? a + ' ' + t : t, '');
      return { text, size: hs[Math.floor(hs.length / 2)] || 11 };
    }).filter(p => p.text);
    return { text: data.text || '', words, paras };
  } finally {
    c.width = 0; progress = null; clearTimeout(idle); idle = setTimeout(stopReader, 20000);
  }
}

const langPick = () => `<label for="ol"><b>Language on the page</b></label><select id="ol">${Object.entries(LANGS).map(([k, v]) => `<option value="${k}"${k === lang() ? ' selected' : ''}>${v}</option>`).join('')}</select>`;
const hasWords = async P => (P.text ||= await P.page.getTextContent()).items.some(i => i.str?.trim());

/** Start: this page, or every scanned page in the file. */
export async function openOcr(num) {
  busy('Looking for scanned pages…'); const scans = [];
  for (const P of S.pages) if (!S.ocr[P.num] && !(await hasWords(P))) scans.push(P.num);
  busy(false);
  const body = openSheet(`<h2>OCR: turn a scan into words</h2>
    <p>${scans.length ? `${scans.length} ${scans.length === 1 ? 'page has' : 'pages have'} no words yet: ${scans.slice(0, 12).join(', ')}${scans.length > 12 ? '…' : ''}` : 'Every page already has words.'}</p>
    ${langPick()}<p>It runs on this device. Nothing is sent online.</p>
    ${scans.length > 1 || (scans.length === 1 && scans[0] !== num) ? `<button class="btn row primary" id="all">Read ${scans.length === 1 ? 'that page' : `all ${scans.length} scanned pages`}</button>` : ''}
    <button class="btn row" id="one">Read only page ${num}</button>
    <div class="actions"><button class="btn" id="x">Cancel</button></div>`);
  $('#x', body).onclick = closeSheet; $('#ol', body).onchange = e => localStorage.setItem('ocr.lang', e.target.value);
  $('#one', body).onclick = () => { closeSheet(); ocrOne(num); };
  if ($('#all', body)) $('#all', body).onclick = () => { closeSheet(); ocrAll(scans); };
}

async function ocrAll(list) {
  let done = 0, empty = [], stop = false; const pdf = S.pdf, end = () => { stop = true; busy('Stopping after this page…'); };
  try {
    for (const [i, n] of list.entries()) {
      const say = p => !stop && busy(`Reading page ${n} (${i + 1} of ${list.length})… ${p}%`, end); say(0);
      const r = await readScan(S.pages[n - 1].page, say).catch(e => (console.error(e), null)); if (S.pdf !== pdf) return;
      if (r?.words.length) { S.ocr[n] = r.words; S.dirty = true; done++; } else empty.push(n);
      if (stop) break;
    }
  } finally { busy(false); stopReader(); }
  remember(); toast(`${done} ${done === 1 ? 'page' : 'pages'} can be searched and copied now. Save to keep it.${empty.length ? ` No words found on page ${empty.slice(0, 8).join(', ')}.` : ''}`, 6000);
}

async function ocrOne(num) {
  if (await hasWords(S.pages[num - 1]) && !confirm(`Page ${num} already has real text you can copy. Run OCR anyway?`)) return;

  busy(`Reading page ${num}… (first time takes longer)`);
  let res;
  try {
    res = await readScan(S.pages[num - 1].page, pct => busy(`Reading page ${num}… ${pct}%`));
  } catch (e) {
    console.error(e); busy(false);
    return toast('OCR failed: ' + (e.message || e), 4000);
  }
  busy(false);
  if (!res.words.length) return toast('No readable text found on this page.', 3500);

  const body = openSheet(`<h2>Text found on page ${num}</h2>
    <div class="ocr-out" id="o">${esc(res.text.trim())}</div>
    <label class="check"><input type="checkbox" id="keep" checked> Make this page searchable when saved</label>
    <div class="actions"><button class="btn" id="copy">📋 Copy text</button>
    ${num < S.pages.length ? '<button class="btn" id="next">Next page ▶</button>' : ''}
    <button class="btn primary" id="ok">Done</button></div>`);
  const commit = () => {
    if ($('#keep', body).checked) { S.ocr[num] = res.words; S.dirty = true; remember(); }
    else delete S.ocr[num];
  };
  $('#copy', body).onclick = async () => {
    try { await navigator.clipboard.writeText(res.text); toast('Copied.'); }
    catch { toast('Long-press the text to copy it.'); }
  };
  $('#ok', body).onclick = () => { commit(); closeSheet(); };
  const next = $('#next', body);
  if (next) next.onclick = () => { commit(); closeSheet(); ocrOne(num + 1); };
}
