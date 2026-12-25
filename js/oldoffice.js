// Old Word (.doc) and PowerPoint (.ppt) files. oldword.js and oldslides.js keep their look; when a file is too odd for them, at least the words come out.
import { Writer } from './templates.js';
import { loadScript } from './ui.js';

const cp1252 = new TextDecoder('windows-1252'), utf16 = new TextDecoder('utf-16le');

async function openOld(bytes) {
  if (bytes[0] === 0x7b && bytes[1] === 0x5c) throw new Error('This is a Rich Text file with a .doc name. Rename it to .rtf and use Convert files.');
  if (!(bytes[0] === 0xd0 && bytes[1] === 0xcf)) throw new Error('This file is damaged, or it is not a real .doc / .ppt file.');
  await loadScript('vendor/office/xlsx.js');
  const box = XLSX.CFB.read(bytes, { type: 'array' });
  return name => { const f = XLSX.CFB.find(box, name); return f?.content ? Uint8Array.from(f.content) : null; };
}

/** All the text of a .doc file, using its own map of text pieces. */
export function docText(main, table) {
  const v = new DataView(main.buffer, main.byteOffset, main.byteLength);
  if (v.getUint16(0, true) !== 0xa5ec) throw new Error('This Word file is too old to read. Save it as .docx first.');
  const flags = v.getUint16(0x0a, true); if (flags & 0x100) throw new Error('This Word file has a password. Save a copy without it first.');
  const t = table(flags & 0x200 ? '1Table' : '0Table'); if (!t) throw new Error('This Word file is damaged.');
  const tv = new DataView(t.buffer, t.byteOffset, t.byteLength), size = v.getUint32(0x4c, true); let p = v.getUint32(0x1a2, true); const end = p + v.getUint32(0x1a6, true);
  let out = '';
  while (p < end) {
    const kind = t[p++]; if (kind === 1) { p += 2 + tv.getUint16(p, true); continue; }
    if (kind !== 2) break;
    const n = (tv.getUint32(p, true) - 4) / 12, cp = p + 4, pcd = cp + (n + 1) * 4;
    for (let i = 0; i < n; i++) {
      const a = tv.getUint32(cp + i * 4, true), b = Math.min(size, tv.getUint32(cp + i * 4 + 4, true)); if (b <= a) continue;
      const fc = tv.getUint32(pcd + i * 8 + 2, true), small = fc & 0x40000000, at = small ? (fc & 0x3fffffff) / 2 : fc & 0x3fffffff;
      out += small ? cp1252.decode(main.subarray(at, at + b - a)) : utf16.decode(main.subarray(at, at + (b - a) * 2));
    }
    break;
  }
  for (let i = 0; i < 5; i++) out = out.replace(/\x13[^\x13\x14\x15]*\x14([^\x13\x15]*)\x15/g, '$1').replace(/\x13[^\x13\x14\x15]*\x15/g, '');   // keep what a field shows, drop its code
  return out.replace(/\x07\x07/g, '\r').replace(/\x07/g, '   |   ').replace(/\x1e/g, '-').replace(/\x0b/g, '\n').replace(/[\x00-\x06\x08\x0e-\x1f]/g, '');
}

/** The words on each slide of a .ppt file. */
export function pptText(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), slides = [], outline = [];
  const walk = (from, to, on, list) => {
    for (let p = from; p + 8 <= to;) {
      const head = v.getUint16(p, true), type = v.getUint16(p + 2, true), len = v.getUint32(p + 4, true), a = p + 8, z = Math.min(to, a + len);
      if (type === 4000 || type === 4008) { const t = (type === 4000 ? utf16 : cp1252).decode(b.subarray(a, z)); if (on) on.push(t); }
      else if (type === 1006) { const s = []; slides.push(s); walk(a, z, s, null); }                                    // a slide
      else if (type === 4080) { if (head >> 4 === 0) walk(a, z, null, outline); }                                      // slide titles and bodies
      else if (type === 1011 && list) { on = []; list.push(on); }
      else if (type !== 1016 && type !== 1008 && (head & 15) === 15) walk(a, z, on, list);                              // skip master and notes pages
      p = z;
    }
  };
  walk(0, b.length, null, null);
  const n = Math.max(slides.length, outline.length), out = [];
  for (let i = 0; i < n; i++) out.push([...new Set([...(outline[i] || []), ...(slides[i] || [])].map(t => t.replace(/\x0b/g, '\n').replace(/\r/g, '\n').trim()).filter(t => t && t !== '*'))]);
  return out;
}

export async function oldToPdf(bytes, ext) {
  const get = await openOld(bytes);
  if (ext === 'doc') {
    const main = get('WordDocument'); if (!main) throw new Error('This is not a Word file.');
    try { const [{ docToDocx }, { officeToPdf }] = await Promise.all([import('./oldword.js'), import('./office.js')]); return await officeToPdf(await docToDocx(main, get), 'x.docx'); }   // with its own look
    catch (e) { console.warn('words only', e); }
    const text = docText(main, get), w = await Writer.create([612, 792], 72); await w.letters(text);
    w.f.sreg = await w.doc.embedFont(PDFLib.StandardFonts.TimesRoman);
    text.split('\f').forEach((part, i) => { if (i) w.newPage(); for (const p of part.replace(/\r$/, '').split('\r')) if (p.trim()) w.text(p, { font: 'sreg', size: 12, lead: 1.2, after: 6 }); else w.gap(12); });
    return w.save();
  }
  const main = get('PowerPoint Document'); if (!main) throw new Error('This is not a PowerPoint file.');
  try { const [{ pptToPptx }, { pptxToPdf }] = await Promise.all([import('./oldslides.js'), import('./slides.js')]); return await pptxToPdf(await pptToPptx(main, get)); }
  catch (e) { console.warn('words only', e); }
  const slides = pptText(main), w = await Writer.create([720, 540], 48); await w.letters(slides.flat().join(' '));
  slides.forEach((s, i) => { if (i) w.newPage(); s.forEach((t, k) => w.text(t, k ? { size: 18, after: 10 } : { font: 'bold', size: 28, after: 16 })); });
  return w.save();
}
