// The parts of a PDF that sit around its pages: bookmarks, attached files, links between pages.
// Used by Organize and Combine so moving pages doesn't lose them.
import { openLib } from './export.js';
import { dropUnused } from './redact.js';
import { adoptForm } from './fields.js';

const N = s => PDFLib.PDFName.of(s);
const isText = o => o instanceof PDFLib.PDFString || o instanceof PDFLib.PDFHexString;

/** Every pair in a PDF name tree: [[name object, value]]. */
function treePairs(node, out = [], deep = 0) {
  const { PDFArray, PDFDict } = PDFLib; if (!(node instanceof PDFDict) || deep > 30) return out;
  const n = node.lookup(N('Names')), k = node.lookup(N('Kids'));
  if (n instanceof PDFArray) for (let i = 0; i + 1 < n.size(); i += 2) out.push([n.lookup(i), n.get(i + 1)]);
  if (k instanceof PDFArray) for (let i = 0; i < k.size(); i++) treePairs(k.lookup(i), out, deep + 1);
  return out;
}

/** Bookmarks as a plain list: [{title, page (index or -1), tail, act, color, flags, open, kids}] */
export function readOutline(doc) {
  const { PDFArray, PDFDict, PDFRef, PDFNumber } = PDFLib, ctx = doc.context, root = doc.catalog.lookup(N('Outlines')); if (!(root instanceof PDFDict)) return [];
  const at = new Map(doc.getPages().map((p, i) => [p.ref.toString(), i])), named = new Map(), old = doc.catalog.lookup(N('Dests')), names = doc.catalog.lookup(N('Names'));
  if (old instanceof PDFDict) for (const [k, v] of old.entries()) named.set(k.decodeText(), v);
  if (names instanceof PDFDict) for (const [k, v] of treePairs(names.lookup(N('Dests')))) if (isText(k)) named.set(k.decodeText(), v);
  const dest = d => {
    if (d instanceof PDFRef) d = ctx.lookup(d);
    if (isText(d) || d instanceof PDFLib.PDFName) { d = named.get(d.decodeText()); if (d instanceof PDFRef) d = ctx.lookup(d); }
    if (d instanceof PDFDict) d = d.lookup(N('D'));
    if (!(d instanceof PDFArray) || !d.size()) return null;
    const p = d.get(0), page = p instanceof PDFRef ? at.get(p.toString()) ?? -1 : p instanceof PDFNumber ? p.asNumber() : -1;
    return { page, tail: d.asArray().slice(1).map(x => (x instanceof PDFRef ? ctx.lookup(x) : x)) };
  };
  const seen = new Set();
  const list = first => {
    const out = []; let r = first;
    while (r && !seen.has(r) && seen.size < 20000) {
      seen.add(r); const d = r instanceof PDFRef ? ctx.lookup(r) : r; if (!(d instanceof PDFDict)) break;
      const act = d.lookup(N('A')), goes = act instanceof PDFDict && act.lookup(N('S')) === N('GoTo'), to = dest(d.get(N('Dest')) || (goes ? act.get(N('D')) : null)), c = d.lookup(N('Count')), t = d.lookup(N('Title'));
      out.push({ title: isText(t) ? t.decodeText() : '', page: to?.page ?? -1, tail: to?.tail, act: act instanceof PDFDict && !goes ? act : null, from: doc,
        color: d.lookup(N('C')), flags: d.lookup(N('F')), open: c instanceof PDFNumber && c.asNumber() > 0, kids: list(d.get(N('First'))) });
      r = d.get(N('Next'));
    }
    return out;
  };
  return list(root.get(N('First')));
}

/** Writes bookmarks. pageOf(item) gives the page's place in this document, or -1 when the page is gone. */
export function writeOutline(doc, items, pageOf = i => i.page) {
  const { PDFHexString, PDFObjectCopier } = PDFLib, ctx = doc.context, pages = doc.getPages();
  const trim = list => list.map(i => ({ ...i, to: pageOf(i), kids: trim(i.kids) })).filter(i => i.to >= 0 || i.act || i.kids.length);   // a bookmark to a deleted page goes, unless others sit inside it
  const top = trim(items); if (!top.length) { doc.catalog.delete(N('Outlines')); return; }
  const move = (v, from) => (!v ? v : from === doc ? v : PDFObjectCopier.for(from.context, ctx).copy(v));
  const root = ctx.nextRef();
  const put = (list, parent) => {
    const refs = list.map(() => ctx.nextRef()); let shown = 0;
    list.forEach((it, i) => {
      const d = ctx.obj({ Title: PDFHexString.fromText(it.title), Parent: parent });
      if (i) d.set(N('Prev'), refs[i - 1]); if (i < refs.length - 1) d.set(N('Next'), refs[i + 1]);
      if (it.to >= 0) d.set(N('Dest'), ctx.obj([pages[it.to].ref, ...(it.tail?.length ? it.tail.map(v => move(v, it.from)) : [N('Fit')])]));
      else if (it.act) d.set(N('A'), move(it.act, it.from));
      if (it.color) d.set(N('C'), move(it.color, it.from)); if (it.flags) d.set(N('F'), move(it.flags, it.from));
      if (it.kids.length) { const k = put(it.kids, refs[i]); d.set(N('First'), k.first); d.set(N('Last'), k.last); d.set(N('Count'), ctx.obj(it.open ? k.shown : -k.shown)); if (it.open) shown += k.shown; }
      ctx.assign(refs[i], d); shown++;
    });
    return { first: refs[0], last: refs[refs.length - 1], shown };
  };
  const r = put(top, root);
  ctx.assign(root, ctx.obj({ Type: 'Outlines', First: r.first, Last: r.last, Count: r.shown })); doc.catalog.set(N('Outlines'), root);
}

/** Copies attached files from other documents into this one. */
export function addFiles(doc, sources) {
  const { PDFDict, PDFHexString, PDFObjectCopier } = PDFLib, ctx = doc.context, all = [], used = new Set();
  for (const src of sources) {
    const names = src.catalog.lookup(N('Names')); if (!(names instanceof PDFDict)) continue;
    const c = PDFObjectCopier.for(src.context, ctx);
    for (const [k, v] of treePairs(names.lookup(N('EmbeddedFiles')))) {
      const base = isText(k) ? k.decodeText() : 'file'; let n = base; for (let i = 2; used.has(n); i++) n = `${base} (${i})`; used.add(n);
      all.push([n, c.copy(v)]);
    }
  }
  if (!all.length) return 0;
  all.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  let names = doc.catalog.lookup(N('Names')); if (!(names instanceof PDFDict)) { names = ctx.obj({}); doc.catalog.set(N('Names'), names); }
  names.set(N('EmbeddedFiles'), ctx.register(ctx.obj({ Names: all.flatMap(([n, v]) => [PDFHexString.fromText(n), v]) })));
  return all.length;
}

/** Some files name a link's page by its number. That number goes wrong when pages move, so it is turned into the page itself first. */
export function pinLinks(doc, from = 0) {
  const { PDFArray, PDFDict, PDFNumber } = PDFLib, pages = doc.getPages();
  pages.forEach((p, i) => p.node.set(N('EvPage'), doc.context.obj(from + i)));   // a name tag: copies of a page can be told apart from the real one
  for (const p of pages) {
    const an = p.node.lookup(N('Annots')); if (!(an instanceof PDFArray)) continue;
    for (let i = 0; i < an.size(); i++) {
      const a = an.lookup(i); if (!(a instanceof PDFDict)) continue; const act = a.lookup(N('A'));
      for (const d of [a.lookup(N('Dest')), act instanceof PDFDict && act.lookup(N('S')) === N('GoTo') ? act.lookup(N('D')) : null]) {
        if (d instanceof PDFArray && d.size() && d.get(0) instanceof PDFNumber) { const to = pages[d.get(0).asNumber()]; if (to) d.set(0, to.ref); }
      }
    }
  }
}

/** Points links at the pages that are really in the document, and lets go of pages that aren't. */
export function relink(doc) {
  const { PDFArray, PDFDict, PDFRef, PDFNull } = PDFLib, ctx = doc.context, pages = doc.getPages(), tag = d => d.get(N('EvPage'))?.toString(), real = new Map(pages.map(p => [tag(p.node), p.ref]).filter(([t]) => t).reverse()), live = new Set(pages.map(p => p.ref.toString())), swap = new Map();
  for (const [ref, o] of ctx.enumerateIndirectObjects()) if (o instanceof PDFDict && !live.has(ref.toString()) && (tag(o) || o.get(N('Type')) === N('Page'))) swap.set(ref.toString(), real.get(tag(o)) || PDFNull);
  for (const p of pages) p.node.delete(N('EvPage'));
  if (!swap.size) return;
  const walk = (o, deep = 0) => {
    if (deep > 60) return;
    if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) { const v = o.get(i); if (v instanceof PDFRef) { const to = swap.get(v.toString()); if (to) o.set(i, to); } else walk(v, deep + 1); } return; }
    const d = o instanceof PDFDict ? o : o?.dict; if (!(d instanceof PDFDict)) return;
    for (const [k, v] of d.entries()) if (v instanceof PDFRef) { const to = swap.get(v.toString()); if (to) to === PDFNull ? d.delete(k) : d.set(k, to); } else walk(v, deep + 1);
  };
  for (const [ref, o] of ctx.enumerateIndirectObjects()) if (!swap.has(ref.toString())) walk(o);
}

/** Forgets form boxes whose page is gone. */
function pruneForm(doc) {
  const { PDFArray, PDFDict } = PDFLib, form = doc.catalog.lookup(N('AcroForm')); if (!(form instanceof PDFDict)) return;
  const shown = new Set(doc.getPages().flatMap(p => p.node.Annots()?.asArray().map(String) || [])), list = form.lookup(N('Fields'));
  const keep = (arr, i) => {
    const d = arr.lookup(i), kids = d instanceof PDFDict ? d.lookup(N('Kids')) : null; if (!(d instanceof PDFDict)) return false;
    if (kids instanceof PDFArray && kids.size()) { for (let j = kids.size() - 1; j >= 0; j--) if (!keep(kids, j)) kids.remove(j); return kids.size() > 0; }
    return d.get(N('Subtype')) !== N('Widget') || shown.has(String(arr.get(i)));
  };
  if (list instanceof PDFArray) for (let i = list.size() - 1; i >= 0; i--) if (!keep(list, i)) list.remove(i);
}

/** Reorders, turns, copies, adds and deletes pages inside the same document, so everything else in it stays. */
export async function rearrange(bytes, password, list) {
  const { degrees } = PDFLib, doc = await openLib(bytes, password), ctx = doc.context, pages = doc.getPages(), marks = readOutline(doc), size = pages[0].getSize(), out = [], seen = new Map();
  pinLinks(doc);
  for (const p of pages) for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) if (!p.node.has(N(k))) { const v = p.node.getInheritableAttribute(N(k)); if (v) p.node.set(N(k), v); }
  let twin = null;
  for (const it of list) {
    let p;
    if (it.src < 0) p = doc.addPage([size.width, size.height]);
    else if (seen.has(it.src)) { if (!twin) { twin = await openLib(bytes, password); pinLinks(twin); } [p] = await doc.copyPages(twin, [it.src]); doc.addPage(p); }
    else { p = pages[it.src]; seen.set(it.src, out.length); }
    if (it.rot) p.setRotation(degrees((p.getRotation().angle + it.rot) % 360));
    out.push(p);
  }
  const rootRef = doc.catalog.get(N('Pages')), root = doc.catalog.lookup(N('Pages'));
  root.set(N('Kids'), ctx.obj(out.map(p => p.ref))); root.set(N('Count'), ctx.obj(out.length));
  for (const p of out) p.node.set(N('Parent'), rootRef);
  doc.pageCache.invalidate(); doc.pageCount = out.length; doc.catalog.delete(N('PageLabels'));
  relink(doc); pruneForm(doc); adoptForm(doc);
  writeOutline(doc, marks, i => (i.page < 0 ? -1 : seen.get(i.page) ?? -1));
  dropUnused(doc);
  return await doc.save({ updateFieldAppearances: false });
}
