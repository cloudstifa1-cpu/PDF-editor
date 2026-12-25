// Marks that live in the PDF as real comments: highlights, drawings and notes are saved so they can be changed later,
// here or in Acrobat. Ones that are already in a file can be read, changed and deleted too.
import { S, addAnnots, setTool } from './app.js';
import { $, openSheet, closeSheet, toast, esc } from './ui.js';

const hexOf = c => (c && c.length >= 3 ? '#' + [...c].slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('') : null);
const NAMES = { Highlight: 'Highlight', Underline: 'Underline', StrikeOut: 'Crossed-out text', Squiggly: 'Wavy underline', Ink: 'Drawing', Text: 'Comment', FreeText: 'Text box', Stamp: 'Stamp', Square: 'Box', Circle: 'Circle', Line: 'Line', Polygon: 'Shape', PolyLine: 'Line', Caret: 'Insert mark', FileAttachment: 'Attached file' };

/** Takes the marks out of a page's list of annotations (from pdf.js). */
export function marksFrom(p, list) {
  const out = [], pt = (x, y) => p.vp.convertToViewportPoint(x, y);
  for (const a of list) {
    if (!NAMES[a.subtype] || !/^\d+R\d*$/.test(a.id || '') || a.annotationFlags & 2 || a.inReplyTo) continue;
    const [x0, y0, x1, y1] = p.vp.convertToViewportRectangle(a.rect), m = { ref: a.id, kind: a.subtype, x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0),
      text: (a.contentsObj?.str || '').trim(), who: (a.titleObj?.str || '').trim(), color: hexOf(a.color), replies: list.filter(b => b.inReplyTo === a.id && b.contentsObj?.str).map(b => ({ who: b.titleObj?.str || '', text: b.contentsObj.str })) };
    if (a.subtype === 'Ink' && a.inkLists) { m.lines = [...a.inkLists].map(l => { const o = []; if (typeof l[0] === 'object') l.forEach(q => o.push(pt(q.x, q.y))); else for (let i = 0; i + 1 < l.length; i += 2) o.push(pt(l[i], l[i + 1])); return o; }); m.width = a.borderStyle?.width || 2; }
    if (a.quadPoints) { const q = [...a.quadPoints], each = typeof q[0] === 'object' ? q.map(z => z.flatMap(v => [v.x, v.y])) : Array.from({ length: q.length / 8 }, (_, i) => q.slice(i * 8, i * 8 + 8)); m.quads = each.map(v => { const c = [0, 2, 4, 6].map(i => pt(v[i], v[i + 1])), X = c.map(z => z[0]), Y = c.map(z => z[1]); return { x: Math.min(...X), y: Math.min(...Y), w: Math.max(...X) - Math.min(...X), h: Math.max(...Y) - Math.min(...Y) }; }); }
    out.push(m);
  }
  return out;
}

export const goneOn = n => S.annots.filter(a => a.type === 'gone' && a.page === n).map(a => a.ref);
const alive = p => { const g = goneOn(p.num); return (p.marks || []).filter(m => !g.includes(m.ref)); };

export function markAt(p, x, y) {
  const slop = 8 * p.w / Math.max(1, p.svg.clientWidth || p.el.clientWidth), inside = r => x >= r.x - slop && x <= r.x + r.w + slop && y >= r.y - slop && y <= r.y + r.h + slop;
  return alive(p).filter(m => (m.quads ? m.quads.some(inside) : m.lines ? m.lines.some(l => l.some(([a, b]) => Math.hypot(a - x, b - y) < slop * 1.6 + 6)) : inside(m))).pop();
}

/** Turns a mark from the file into one of ours, so it can be moved, recolored and deleted like a new one. Returns false for kinds that can't. */
export function adopt(p, m) {
  const gone = { type: 'gone', page: p.num, ref: m.ref };
  if (m.kind === 'Highlight' && m.quads?.length === 1 && !m.text) { addAnnots([gone, { type: 'highlight', page: p.num, ...m.quads[0], color: m.color || '#ffeb3b' }]); return true; }
  if (m.kind === 'Ink' && m.lines?.length === 1 && m.lines[0].length > 1 && !m.text) { addAnnots([gone, { type: 'pen', page: p.num, pts: m.lines[0].map(q => q.map(v => +v.toFixed(1))), color: m.color || '#000000', width: m.width }]); return true; }
  if (m.kind === 'Text' && !m.replies.length && !m.who) { addAnnots([gone, { type: 'note', page: p.num, x: m.x + m.w / 2, y: m.y + m.h / 2, text: m.text }]); return true; }
  return false;
}

/** Shows a mark that was already in the file. */
export function markSheet(p, m) {
  const words = !!m.text || ['Text', 'FreeText'].includes(m.kind);
  const body = openSheet(`<h2>${esc(NAMES[m.kind])}</h2>${m.who ? `<p>From <b>${esc(m.who)}</b></p>` : ''}
    ${words ? `<textarea id="t">${esc(m.text)}</textarea>` : '<p>This mark was already in the PDF.</p>'}
    ${m.replies.map(r => `<p><b>${esc(r.who || 'Reply')}:</b> ${esc(r.text)}</p>`).join('')}
    <div class="actions"><button class="btn danger" id="del">Delete</button><button class="btn" id="cancel">Close</button>${words ? '<button class="btn primary" id="ok">Save</button>' : ''}</div>`);
  $('#cancel', body).onclick = closeSheet;
  $('#del', body).onclick = () => { closeSheet(); addAnnots([{ type: 'gone', page: p.num, ref: m.ref }]); toast('Deleted. Undo brings it back.'); };
  if (words) $('#ok', body).onclick = () => {
    const t = $('#t', body).value.trim(); closeSheet(); if (t === m.text) return;
    S.annots.filter(a => a.type === 'said' && a.ref === m.ref).forEach(a => { S.annots = S.annots.filter(b => b !== a); });
    addAnnots([{ type: 'said', page: p.num, ref: m.ref, text: t, was: m.text }]); m.text = t;
  };
}

/** Every comment in the file, new ones too. */
export async function openComments() {
  const { loadFields } = await import('./fields.js'), rows = [];
  for (const p of S.pages) {
    await loadFields(p).catch(() => []);
    for (const m of alive(p)) if (m.text || m.replies.length) rows.push({ p, m, y: m.y, text: textOf(m), who: m.who, extra: m.replies.length });
    for (const a of S.annots) if (a.type === 'note' && a.page === p.num) rows.push({ p, a, y: a.y, text: a.text, who: '' });
  }
  if (!rows.length) return toast('This PDF has no comments.');
  const body = openSheet(`<h2>Comments</h2>${rows.map((r, i) => `<button class="btn row" data-c="${i}">${esc(r.text.slice(0, 160)) || '(no words)'}<small>${r.who ? esc(r.who) + ', ' : ''}page ${r.p.num}${r.extra ? `, ${r.extra} ${r.extra === 1 ? 'reply' : 'replies'}` : ''}</small></button>`).join('')}
    <div class="actions"><button class="btn" id="cancel">Close</button></div>`);
  body.classList.add('tall'); $('#cancel', body).onclick = closeSheet;
  body.querySelectorAll('[data-c]').forEach(b => (b.onclick = () => {
    const r = rows[+b.dataset.c]; closeSheet(); const v = $('#viewer');
    v.scrollTo({ top: r.p.el.getBoundingClientRect().top - v.getBoundingClientRect().top + v.scrollTop + r.y * r.p.el.clientHeight / r.p.h - v.clientHeight / 3 });
    if (r.m) markSheet(r.p, r.m); else { setTool('select'); toast('Tap the comment to change it.'); }
  }));
}
const textOf = m => S.annots.findLast(a => a.type === 'said' && a.ref === m.ref)?.text ?? m.text;

/* ---------------- Saving ---------------- */

const refOf = id => { const [, n, g] = /^(\d+)R(\d*)$/.exec(id); return PDFLib.PDFRef.of(+n, +(g || 0)); };

/** Applies deletes and new words to marks that were already in the file. */
export function applyMarks(doc) {
  const L = PDFLib, N = L.PDFName.of, ctx = doc.context, pages = doc.getPages();
  for (const a of S.annots) if (a.type === 'said') {
    const d = ctx.lookup(refOf(a.ref)); if (!(d instanceof L.PDFDict)) continue;
    d.set(N('Contents'), L.PDFHexString.fromText(a.text)); d.set(N('M'), L.PDFString.fromDate(new Date())); d.delete(N('RC')); if (d.get(N('Subtype')) === N('FreeText')) d.delete(N('AP'));
  }
  for (const P of S.pages) {
    const gone = new Set(goneOn(P.num).map(r => refOf(r).toString())); if (!gone.size) continue;
    const an = pages[P.num - 1].node.lookup(N('Annots')); if (!(an instanceof L.PDFArray)) continue;
    for (let round = 0; round < 6; round++) for (let i = an.size() - 1; i >= 0; i--) {   // its pop-up and replies go with it
      const ref = String(an.get(i)), d = an.lookup(i); if (!(d instanceof L.PDFDict)) continue;
      if (gone.has(ref) || gone.has(String(d.get(N('IRT')))) || (d.get(N('Subtype')) === N('Popup') && gone.has(String(d.get(N('Parent')))))) { gone.add(ref); an.remove(i); }
    }
    for (const r of gone) { const m = /^(\d+) (\d+)/.exec(r); if (m) ctx.delete(L.PDFRef.of(+m[1], +m[2])); }
  }
}

/** Saves a highlight or drawing as a real PDF comment with its own picture, so every reader shows it the same. */
export function saveMark(doc, pg, a, toPdf) {
  const { PDFName: N0, PDFString } = PDFLib, ctx = doc.context, N = s => N0.of(s), n = v => +v.toFixed(2), rgb = [1, 3, 5].map(i => +(parseInt(a.color.slice(i, i + 2), 16) / 255).toFixed(4));
  let ops, box, more, gs = {};
  if (a.type === 'highlight') {
    const c = [[a.x, a.y], [a.x + a.w, a.y], [a.x, a.y + a.h], [a.x + a.w, a.y + a.h]].map(q => toPdf(...q)), X = c.map(q => q[0]), Y = c.map(q => q[1]); box = [Math.min(...X), Math.min(...Y), Math.max(...X), Math.max(...Y)];
    ops = `/G gs ${rgb.join(' ')} rg ${n(c[0][0])} ${n(c[0][1])} m ${n(c[1][0])} ${n(c[1][1])} l ${n(c[3][0])} ${n(c[3][1])} l ${n(c[2][0])} ${n(c[2][1])} l f`;
    more = { Subtype: 'Highlight', QuadPoints: c.flat().map(n), CA: 0.4 }; gs = { BM: 'Multiply', ca: 0.4 };
  } else {
    const q = a.pts.map(z => toPdf(...z)), X = q.map(z => z[0]), Y = q.map(z => z[1]), w = a.width / 2 + 1; box = [Math.min(...X) - w, Math.min(...Y) - w, Math.max(...X) + w, Math.max(...Y) + w];
    ops = `${rgb.join(' ')} RG ${n(a.width)} w 1 J 1 j ${q.map((z, i) => `${n(z[0])} ${n(z[1])} ${i ? 'l' : 'm'}`).join(' ')} S`;
    more = { Subtype: 'Ink', InkList: [q.flat().map(n)], BS: { W: a.width } };
  }
  box = box.map(n);
  const look = ctx.register(ctx.flateStream(ops, { Type: 'XObject', Subtype: 'Form', BBox: box, Group: { S: 'Transparency', Type: 'Group' }, Resources: { ExtGState: { G: { Type: 'ExtGState', ...gs } } } }));
  pg.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Rect: box, C: rgb, F: 4, M: PDFString.fromDate(new Date()), ...more, AP: { N: look } })));
}
