// Page layout: change paper size, add margins, crop edges, put 2 or 4 pages on one sheet.
import { S, loadBytes, fileState, mayChange } from './app.js';
import { buildPdf, openLib } from './export.js';
import { decodeStream } from './takeout.js';
import { dropUnused } from './redact.js';
import { $, openSheet, closeSheet, toast, busy } from './ui.js';

const SIZES = { letter: [612, 792], a4: [595.28, 841.89], legal: [612, 1008], tabloid: [792, 1224] };
const pctOpts = Array.from({ length: 16 }, (_, i) => `<option value="${i * 2}">${i * 2}%</option>`).join('');

export function openLayout() {
  const body = openSheet(`<h2>📐 Page layout</h2>
    <label class="radio"><input type="radio" name="m" value="size" checked><span><b>Paper size</b> — fit every page onto one size</span></label>
    <label class="radio"><input type="radio" name="m" value="margin"><span><b>Add margins</b> — shrink content to leave white space around it</span></label>
    <label class="radio"><input type="radio" name="m" value="crop"><span><b>Crop</b> — cut off the edges of pages</span></label>
    <label class="radio"><input type="radio" name="m" value="nup"><span><b>Pages per sheet</b> — print 2 or 4 pages on one sheet</span></label>
    <div class="opt-group" data-for="size nup"><h3>Paper</h3><select id="paper"><option value="letter">Letter (US)</option><option value="a4">A4</option><option value="legal">Legal</option><option value="tabloid">Tabloid</option></select></div>
    <div class="opt-group" data-for="margin"><h3>Margin</h3><select id="mg"><option value="18">¼ inch</option><option value="36" selected>½ inch</option><option value="54">¾ inch</option><option value="72">1 inch</option></select></div>
    <div class="opt-group" data-for="crop"><h3>Cut off (as you see the page)</h3>
      <label>Top</label><select id="ct">${pctOpts}</select><label>Bottom</label><select id="cb">${pctOpts}</select>
      <label>Left</label><select id="cl">${pctOpts}</select><label>Right</label><select id="cr">${pctOpts}</select>
      <label class="check"><input type="checkbox" id="conly"> Only page ${S.current || 1}</label></div>
    <div class="opt-group" data-for="nup"><h3>Pages per sheet</h3><select id="n"><option value="2">2</option><option value="4">4</option></select></div>
    <p>Form boxes, links and comments move along with the page.</p>
    <div class="actions"><button class="btn" id="x">Cancel</button><button class="btn primary" id="go">Apply</button></div>`);
  const sync = () => {
    const m = body.querySelector('input[name=m]:checked').value;
    body.querySelectorAll('[data-for]').forEach(g => (g.hidden = !g.dataset.for.split(' ').includes(m)));
  };
  body.querySelectorAll('input[name=m]').forEach(r => (r.onchange = sync)); sync();
  $('#x', body).onclick = closeSheet;
  $('#go', body).onclick = async () => {
    const m = body.querySelector('input[name=m]:checked').value;
    const o = { paper: SIZES[$('#paper', body).value], mg: +$('#mg', body).value, n: +$('#n', body).value,
      t: +$('#ct', body).value / 100, b: +$('#cb', body).value / 100, l: +$('#cl', body).value / 100, r: +$('#cr', body).value / 100,
      only: $('#conly', body).checked };
    if (m === 'crop' && !(o.t + o.b + o.l + o.r)) return toast('Pick how much to cut off.');
    if (!mayChange()) return;
    closeSheet(); busy('Changing layout…');
    try {
      const src = await openLib(await buildPdf(S), S.password), out = m === 'crop' ? await crop(src, o) : m === 'nup' ? await sheets(src, o) : await resize(src, m, o);
      busy(false);
      await loadBytes(out, S.name, { prev: fileState() }); S.dirty = true;
      toast('Layout changed. Save or Share to keep it.');
    } catch (e) { busy(false); console.error(e); toast('Could not change layout: ' + (e.message || e), 4500); }
  };
}

/** Page info as you see it on screen (turned pages have width and height swapped). */
function info(pg) {
  const rot = ((pg.getRotation().angle % 360) + 360) % 360;
  const box = pg.getCropBox();
  return { rot, box, W: rot % 180 ? box.height : box.width, H: rot % 180 ? box.width : box.height };
}

/** How a stored page is turned and sized so that, as seen on screen, its bottom-left lands at (x, y). */
function moveBy({ rot, box }, x, y, s) {
  const { x: bx, y: by, width: w, height: h } = box;   // [a b c d e f]: new = a*x + c*y + e, b*x + d*y + f
  return { 0: [s, 0, 0, s, x - bx * s, y - by * s], 90: [0, -s, s, 0, x - by * s, y + (bx + w) * s], 180: [-s, 0, 0, -s, x + (bx + w) * s, y + (by + h) * s], 270: [0, s, -s, 0, x + (by + h) * s, y - bx * s] }[rot];
}
const at = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Moves a form box, link or comment the same way as the page under it. */
function moveMark(doc, d, m, turned = 0) {
  const L = PDFLib, N = L.PDFName.of, ctx = doc.context, nums = a => (a instanceof L.PDFArray ? a.asArray().map((_, i) => a.lookup(i)).map(v => (v instanceof L.PDFNumber ? v.asNumber() : NaN)) : []), pairs = v => v.flatMap((_, i) => (i % 2 ? [] : at(m, v[i], v[i + 1])));
  const r = nums(d.lookup(N('Rect'))); if (r.length !== 4) return;
  const p = [at(m, r[0], r[1]), at(m, r[2], r[3])]; d.set(N('Rect'), ctx.obj([Math.min(p[0][0], p[1][0]), Math.min(p[0][1], p[1][1]), Math.max(p[0][0], p[1][0]), Math.max(p[0][1], p[1][1])]));
  for (const k of ['QuadPoints', 'Vertices', 'L', 'CL']) { const v = nums(d.lookup(N(k))); if (v.length && !v.some(isNaN)) d.set(N(k), ctx.obj(pairs(v))); }
  const ink = d.lookup(N('InkList')); if (ink instanceof L.PDFArray) d.set(N('InkList'), ctx.obj(ink.asArray().map((_, i) => pairs(nums(ink.lookup(i))))));
  if (!turned) return;
  const mk = d.lookup(N('MK')); if (d.lookup(N('Subtype')) === N('Widget')) { const n = mk instanceof L.PDFDict ? mk.clone(ctx) : ctx.obj({}); n.set(N('R'), ctx.obj((((n.lookup(N('R'))?.asNumber?.() || 0) - turned) % 360 + 360) % 360)); d.set(N('MK'), n); }
  const a = -turned * Math.PI / 180, spin = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0].map(v => Math.round(v)), done = new Set();
  const turn = o => { if (o instanceof L.PDFDict) return o.values().forEach(v => turn(v instanceof L.PDFRef ? ctx.lookup(v) : v)); if (!o?.dict || done.has(o)) return; done.add(o); const v = nums(o.dict.lookup(N('Matrix'))), q = v.length === 6 ? v : [1, 0, 0, 1, 0, 0];
    o.dict.set(N('Matrix'), ctx.obj([q[0] * spin[0] + q[1] * spin[2], q[0] * spin[1] + q[1] * spin[3], q[2] * spin[0] + q[3] * spin[2], q[2] * spin[1] + q[3] * spin[3], q[4] * spin[0] + q[5] * spin[2], q[4] * spin[1] + q[5] * spin[3]])); };
  const ap = d.lookup(N('AP')); if (ap) turn(ap);
}
const marksOf = (doc, pg) => { const an = pg.node.Annots(); return an ? an.asArray().map(r => [r, doc.context.lookup(r)]).filter(([, d]) => d instanceof PDFLib.PDFDict) : []; };
/** A spot a link or bookmark jumps to moves too. */
function moveJumps(doc, pages) {   // pages: ref of the old page -> { ref, m }
  const L = PDFLib, N = L.PDFName.of, seen = new Set(), visit = o => {
    if (!o || seen.has(o)) return; seen.add(o); if (!(o instanceof L.PDFDict) && o.dict) o = o.dict;
    if (o instanceof L.PDFDict) return o.values().forEach(v => v instanceof L.PDFRef || visit(v)); if (!(o instanceof L.PDFArray)) return;
    const to = o.size() > 1 && o.get(0) instanceof L.PDFRef && pages.get(o.get(0).toString()), kind = to && o.get(1); if (!to || !(kind instanceof L.PDFName)) return o.asArray().forEach(v => v instanceof L.PDFRef || visit(v));
    const n = i => (o.size() > i && o.lookup(i) instanceof L.PDFNumber ? o.lookup(i).asNumber() : null), name = String(kind), spot = (x, y) => at(to.m, x ?? 0, y ?? 0).map(v => doc.context.obj(+v.toFixed(2)));
    o.set(0, to.ref); if (name === '/XYZ' && (n(2) !== null || n(3) !== null)) { const [x, y] = spot(n(2), n(3)); o.set(2, x); o.set(3, y); } else if (name === '/FitH' && n(2) !== null) o.set(2, spot(0, n(2))[1]); else if (/FitR|FitV|FitBV|FitBH/.test(name)) { while (o.size() > 2) o.remove(2); o.set(1, N('Fit')); }
  };
  for (const [, o] of doc.context.enumerateIndirectObjects()) visit(o);
}

/** Paper size and margins: the page itself is changed, so everything on it stays what it is. */
async function resize(doc, mode, o) {
  const N = PDFLib.PDFName.of, ctx = doc.context, jumps = new Map(), done = new Set();
  for (const pg of doc.getPages()) {
    const f = info(pg), [pw, ph] = mode === 'size' ? (f.W > f.H ? [o.paper[1], o.paper[0]] : o.paper) : [f.W, f.H], gap = mode === 'margin' ? o.mg : 0;
    const s = Math.min((pw - gap * 2) / f.W, (ph - gap * 2) / f.H), [w, h] = f.rot % 180 ? [ph, pw] : [pw, ph];   // the stored page may lie on its side
    const m = moveBy({ rot: 0, box: f.box }, (w - f.box.width * s) / 2, (h - f.box.height * s) / 2, s), n = v => +v.toFixed(5);
    const c = pg.node.lookup(N('Contents')), old = c instanceof PDFLib.PDFArray ? c.asArray() : pg.node.get(N('Contents')) ? [pg.node.get(N('Contents'))] : [], add = t => ctx.register(ctx.flateStream(t));
    pg.node.set(N('Contents'), ctx.obj([add(`q ${m.map(n).join(' ')} cm ${n(f.box.x)} ${n(f.box.y)} ${n(f.box.width)} ${n(f.box.height)} re W n q\n`), ...old, add('\nQ Q\n')]));
    for (const k of ['CropBox', 'TrimBox', 'BleedBox', 'ArtBox', 'Thumb']) pg.node.delete(N(k)); pg.node.set(N('MediaBox'), ctx.obj([0, 0, w, h])); pg.node.set(N('CropBox'), ctx.obj([0, 0, w, h]));
    for (const [, d] of marksOf(doc, pg)) if (!done.has(d)) { done.add(d); moveMark(doc, d, m); }
    jumps.set(pg.ref.toString(), { ref: pg.ref, m });
  }
  moveJumps(doc, jumps); return doc.save();
}

/** 2 or 4 pages on one sheet. */
async function sheets(doc, o) {
  const N = PDFLib.PDFName.of, ctx = doc.context, pages = [...doc.getPages()], inf = pages.map(info), jumps = new Map(), list = [], had = pages.length;
  const [PW, PH] = o.n === 2 ? [o.paper[1], o.paper[0]] : o.paper, cols = 2, rows = o.n === 2 ? 1 : 2, gap = 18, cw = (PW - gap * (cols + 1)) / cols, ch = (PH - gap * (rows + 1)) / rows;
  for (let i = 0; i < pages.length; i += o.n) {
    let text = ''; const res = {}, marks = [], dst = doc.addPage([PW, PH]); list.push(dst);
    for (let k = 0; k < o.n && i + k < pages.length; k++) {
      const pg = pages[i + k], f = inf[i + k], c = k % cols, r = Math.floor(k / cols), s = Math.min(cw / f.W, ch / f.H), x = gap + c * (cw + gap) + (cw - f.W * s) / 2, y = PH - gap - (r + 1) * ch - r * gap + (ch - f.H * s) / 2, m = moveBy(f, x, y, s);
      const st = pg.node.lookup(N('Contents')), parts = (st instanceof PDFLib.PDFArray ? st.asArray().map((_, j) => st.lookup(j)) : [st]).filter(Boolean).map(decodeStream), bytes = Uint8Array.from(parts.join('\n'), ch => ch.charCodeAt(0));
      const form = ctx.flateStream(bytes, { Type: 'XObject', Subtype: 'Form', BBox: [f.box.x, f.box.y, f.box.x + f.box.width, f.box.y + f.box.height] }); form.dict.set(N('Resources'), pg.node.Resources() || ctx.obj({})); const g = pg.node.lookup(N('Group')); if (g) form.dict.set(N('Group'), g);
      res['P' + k] = ctx.register(form); const n = v => +v.toFixed(5);
      text += `q ${m.map(n).join(' ')} cm /P${k} Do Q q .75 G .5 w ${n(x)} ${n(y)} ${n(f.W * s)} ${n(f.H * s)} re S Q\n`;
      for (const [ref, d] of marksOf(doc, pg)) { moveMark(doc, d, m, f.rot); d.set(N('P'), dst.ref); marks.push(ref); }
      jumps.set(pg.ref.toString(), { ref: dst.ref, m });
    }
    dst.node.set(N('Contents'), ctx.register(ctx.flateStream(text))); dst.node.set(N('Resources'), ctx.obj({ XObject: res })); if (marks.length) dst.node.set(N('Annots'), ctx.obj(marks));
  }
  moveJumps(doc, jumps); for (let i = had - 1; i >= 0; i--) doc.removePage(i);
  doc.catalog.delete(N('PageLabels')); await doc.flush(); dropUnused(doc); return doc.save();
}

async function crop(doc, o) {
  // which edge of the stored page is shown at the top/right/bottom/left for each turn
  const MAP = { 0: { t: 't', r: 'r', b: 'b', l: 'l' }, 90: { t: 'l', r: 't', b: 'r', l: 'b' },
    180: { t: 'b', r: 'l', b: 't', l: 'r' }, 270: { t: 'r', r: 'b', b: 'l', l: 't' } };
  doc.getPages().forEach((pg, i) => {
    if (o.only && i !== (S.current || 1) - 1) return;
    const { rot, box } = info(pg), e = { t: 0, r: 0, b: 0, l: 0 };
    for (const k of ['t', 'r', 'b', 'l']) e[MAP[rot][k]] = o[k];
    pg.setCropBox(box.x + e.l * box.width, box.y + e.b * box.height, box.width * (1 - e.l - e.r), box.height * (1 - e.t - e.b));
  });
  return doc.save();
}
