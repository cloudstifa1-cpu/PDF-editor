// Invisible words in any alphabet: laid over scans and picture letters so they can be searched, copied and read aloud.
// Uses the tiny empty font from the Tesseract project (Apache 2.0): every letter code is its own Unicode number.
import { safeText } from './export.js';
import { Letters } from './letters.js';

const FONT = 'AAEAAAAKAIAAAwAgT1MvMlbeyJQAAAEoAAAAYGNtYXAACgA0AAABkAAAAB5nbHlmFSJBJAAAAbgAAAAYaGVhZAt48WUAAACsAAAANmhoZWEMAgQCAAAA5AAAACRobXR4BAAAAAAAAYgAAAAIbG9jYQAMAAAAAAGwAAAABm1heHAABAAFAAABCAAAACBuYW1l8usW2gAAAdAAAABLcG9zdAABAAEAAAIcAAAAIAABAAAAAQAAsJRxEF8PPPUEBwgAAAAAAM+a/G4AAAAA1MOn8gAAAAAEAAgAAAAAEAACAAAAAAAAAAEAAAgA//8AAAQAAAAAAAQAAAEAAAAAAAAAAAAAAAAAAAACAAEAAAACAAQAAQAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAwAAAZAABQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUAAQABAAAAAAAAAAAAAAAAAAAAAAAAAAAAR09PRwBAAAAAAAAB//8AAAABAAGAAAAAAAAAAAAAAAAAAAABAAAAAAAABAAAAAAAAAIAAQAAAAAAFAADAAAAAAAUAAYACgAAAAAAAAAAAAAAAAAMAAAAAQAAAAAEAAgAAAMAADEhESEEAPwACAAAAAADACoAAAADAAAABQAWAAAAAQAAAAAABQALABYAAwABBAkABQAWAAAAVgBlAHIAcwBpAG8AbgAgADEALgAwVmVyc2lvbiAxLjAAAAEAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAA=';
const made = new WeakMap();
function ghostFont(doc) {
  let r = made.get(doc); if (r) return r;
  const { PDFHexString } = PDFLib, c = doc.context, ttf = Uint8Array.from(atob(FONT), x => x.charCodeAt(0)), map = new Uint8Array(131072); for (let i = 1; i < map.length; i += 2) map[i] = 1;
  const file = c.register(c.flateStream(ttf, { Length1: ttf.length })), uni = c.register(c.flateStream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n${Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0')).reduce((a, h, i) => { (a[Math.floor(i / 100)] ||= []).push(`<${h}00> <${h}FF> <${h}00>`); return a; }, []).map(l => `${l.length} beginbfrange\n${l.join('\n')}\nendbfrange`).join('\n')}\nendcmap CMapName currentdict /CMap defineresource pop end end`));
  const desc = c.register(c.obj({ Type: 'FontDescriptor', FontName: 'GlyphLessFont', Flags: 5, FontBBox: [0, 0, 500, 1000], ItalicAngle: 0, Ascent: 1000, Descent: -1, CapHeight: 1000, StemV: 80, FontFile2: file }));
  const cid = c.register(c.obj({ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'GlyphLessFont', CIDToGIDMap: c.register(c.flateStream(map)), CIDSystemInfo: { Registry: PDFHexString.fromText('Adobe'), Ordering: PDFHexString.fromText('Identity'), Supplement: 0 }, DW: 500, FontDescriptor: desc }));
  r = c.register(c.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'GlyphLessFont', Encoding: 'Identity-H', DescendantFonts: [cid], ToUnicode: uni }));
  made.set(doc, r); return r;
}

/** Writes invisible words w wide, starting at x, y (the PDF's own coordinates). angle in radians. */
export function ghostText(doc, page, text, { x, y, size, w, angle = 0 }) {
  const t = text.replace(/[\0-\x1f]/g, ' '); if (!t.trim() || !(size > 0)) return;
  const key = page.node.newFontDictionary('Gh', ghostFont(doc)), n = v => +v.toFixed(3), co = Math.cos(angle), si = Math.sin(angle); let hex = ''; for (let i = 0; i < t.length; i++) hex += t.charCodeAt(i).toString(16).padStart(4, '0');
  const st = doc.context.register(doc.context.flateStream(`q BT 3 Tr ${key.toString()} ${n(size)} Tf ${n(Math.max(1, Math.min(2000, w / (t.length * size * .5) * 100)))} Tz ${n(co)} ${n(si)} ${n(-si)} ${n(co)} ${n(x)} ${n(y)} Tm <${hex}> Tj ET Q`));
  page.node.normalize(); page.node.addContentStream(st);
}

/** Invisible words with the plain built-in font when it knows every letter, and the empty font when it doesn't. */
export function hiddenText(doc, page, text, { x, y, size, w, font, angle = 0 }) {
  const t = safeText(font, text), std = Letters.prototype.std;
  if ([...text].some(c => c > '~' && !std(c) && !/[\u2018\u2019\u201c\u201d]/.test(c))) return ghostText(doc, page, text, { x, y, size, w: w || size * text.length * .5, angle });
  const own = font.widthOfTextAtSize(t, size) || 1; if (!t.trim()) return;
  page.drawText(t, { x, y, size: Math.max(1, w ? Math.min(size, size * w / own) : size), font, opacity: 0, rotate: PDFLib.degrees(angle * 180 / Math.PI) });
}
