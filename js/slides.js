// PowerPoint slides → PDF pages, laid out the way the slide is: background, shapes, pictures, tables, charts and SmartArt, with looks inherited from the layout and the master.
import { zipOf, textTools } from './office.js';
import { Drawing, Pen, xml, sub, subs, val, relsOf, readTheme, rect } from './drawml.js';

const EMU = 12700, R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const phOf = el => sub(sub(el, 'nvSpPr') || sub(el, 'nvPicPr') || sub(el, 'nvGraphicFramePr') || sub(el, 'nvCxnSpPr'), 'nvPr', 'ph');
const same = (a, b) => ({ ctrTitle: 'title', subTitle: 'body', obj: 'body' }[a] || a || 'body') === ({ ctrTitle: 'title', subTitle: 'body', obj: 'body' }[b] || b || 'body');

export async function pptxToPdf(bytes) {
  const zip = await zipOf(bytes), pres = zip.file('ppt/presentation.xml'); if (!pres) throw new Error('This is not a PowerPoint .pptx file');
  const root = xml(await pres.async('string')).documentElement, prl = await relsOf(zip, 'ppt/presentation.xml'), sz = sub(root, 'sldSz'), PW = +(val(sz, 'cx') || 9144000) / EMU, PH = +(val(sz, 'cy') || 5143500) / EMU;
  const doc = await PDFLib.PDFDocument.create(), cache = new Map(), pics = new Map();
  let sample = ''; for (const f of zip.file(/^ppt\/(slides\/slide|slideMasters\/|slideLayouts\/|charts\/chart|diagrams\/drawing|theme\/).*\.xml$/)) sample += await f.async('string');
  const part = async path => { if (!cache.has(path)) { const f = path && zip.file(path); cache.set(path, f ? { path, root: xml(await f.async('string')).documentElement, rels: await relsOf(zip, path) } : null); } return cache.get(path); };
  const relTo = (p, re) => Object.values(p?.rels || {}).find(r => re.test(r.type))?.path;
  const w = await textTools(doc, sample); let num = +(val(root, 'firstSlideNum') || 1) - 1; const dts = sub(root, 'defaultTextStyle');
  for (const id of subs(sub(root, 'sldIdLst'), 'sldId')) {
    num++; const slide = await part(prl[id.getAttributeNS(R, 'id')]?.path); if (!slide || val(slide.root, 'show') === '0') continue;
    const layout = await part(relTo(slide, /\/slideLayout$/)), master = await part(relTo(layout, /\/slideMaster$/)), theme = await readTheme(zip, relTo(master, /\/theme$/)), over = p => sub(p?.root, 'clrMapOvr', 'overrideClrMapping'), map = {};
    for (const a of (over(slide) || over(layout) || sub(master?.root, 'clrMap'))?.attributes || []) map[a.name] = a.value;
    const page = doc.addPage([PW, PH]), pen = new Pen(doc, page, PH); w.page = page; w.setTheme(theme.fonts); page.drawRectangle({ x: 0, y: 0, width: PW, height: PH, color: PDFLib.rgb(1, 1, 1) });
    const treeOf = p => sub(p?.root, 'cSld', 'spTree'), find = (p, ph) => { if (!ph) return null; const all = [...(treeOf(p)?.children || [])].filter(phOf), idx = val(ph, 'idx'), type = val(ph, 'type'); return (idx !== null && all.find(e => val(phOf(e), 'idx') === idx && same(val(phOf(e), 'type'), type))) || all.find(e => same(val(phOf(e), 'type'), type) && (type || !idx)) || (idx !== null && all.find(e => val(phOf(e), 'idx') === idx)) || null; };
    const styles = sub(master?.root, 'txStyles'), other = [dts, sub(styles, 'otherStyle')].filter(Boolean);
    const draw = part => { const d = new Drawing({ doc, zip, w, pen, theme, map, rels: part.rels, pics, num, plainText: { styles: other, bodies: [] } });
      d.from = el => {   // what a box on the slide takes over from the layout and the master
        const ph = phOf(el); if (!ph) return { prs: [], bodies: [], styles: other }; const t = val(ph, 'type'), a = part === slide ? find(layout, ph) : null, b = part === master ? null : find(master, a ? phOf(a) : ph), chain = [a, b].filter(Boolean), kind = /title/i.test(t || '') ? 'titleStyle' : /^(dt|ftr|sldNum)$/.test(t || '') ? 'otherStyle' : 'bodyStyle';
        const prs = chain.map(e => sub(e, 'spPr')).filter(Boolean), xf = prs.map(p => sub(p, 'xfrm')).find(Boolean); return { prs, bodies: chain.map(e => sub(e, 'txBody')).filter(Boolean), styles: [dts, sub(styles, kind)].filter(Boolean), box: xf && d.boxOf(xf, whole) };
      }; return d; };
    const whole = { x: 0, y: 0, kx: 1 / EMU, ky: 1 / EMU };
    for (const p of [slide, layout, master]) {   // background: the slide's own, or the layout's, or the master's
      const bg = sub(p?.root, 'cSld', 'bg'); if (!bg) continue; const d = draw(p), pr = sub(bg, 'bgPr'), ref = sub(bg, 'bgRef'), c = ref && d.color(ref), i = +val(ref, 'idx') - 1001; let f = pr ? await d.fill(pr) : null;
      if (ref) { const t = theme.backs?.[i]; f = (t && t.localName !== 'solidFill' && await d.fill({ children: [t] }, c)) || c; }
      const all = { x: 0, y: 0, w: PW, h: PH }; if (f?.img) pen.image(f.img, all, { crop: f.crop }); else if (f) pen.shape(rect(0, 0, PW, PH), { fill: f }); break;
    }
    const plain = el => !!phOf(el);   // the empty "click to add" boxes of layouts are not drawn
    if (val(slide.root, 'showMasterSp') !== '0') { if (master && val(layout?.root, 'showMasterSp') !== '0') await draw(master).tree(treeOf(master), whole, plain); if (layout) await draw(layout).tree(treeOf(layout), whole, plain); }
    await draw(slide).tree(treeOf(slide), whole);
  }
  if (!doc.getPageCount()) doc.addPage([PW, PH]);
  await w.L.finish(); return doc.save();
}
