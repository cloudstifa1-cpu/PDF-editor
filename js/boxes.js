// Make form boxes: find the blanks on a page, or draw text boxes, tick boxes, lists, totals and signature boxes yourself. They go into the PDF as real form boxes.
import { S, loadBytes, fileState, mayChange, setTool } from './app.js';
import { loadFields } from './fields.js';
import { openLib } from './export.js';
import { $, openSheet, closeSheet, esc, toast, busy } from './ui.js';

const KINDS = { text: ['Text', 'words to type'], check: ['Tick box', 'yes or no'], number: ['Number', 'money, amounts'], total: ['Total', 'adds up other boxes'], date: ['Date', 'month/day/year'], list: ['List', 'pick one answer'], pick: ['Round buttons', 'tap one answer'], sign: ['Signature', 'a place to sign'] };
const MONEY = 'AFNumber_Format(2, 0, 0, 0, "", true);', MONEY_KEY = 'AFNumber_Keystroke(2, 0, 0, 0, "", true);', DAY = 'AFDate_FormatEx("mm/dd/yyyy");', DAY_KEY = 'AFDate_KeystrokeEx("mm/dd/yyyy");';

/** Changes the file's boxes, then shows it again at the same spot. One Undo brings the old file back. */
async function rebuild(work) {
  if (!mayChange()) return false;
  busy('Making boxes…');
  try {
    const doc = await openLib(S.bytes, S.password); await work(doc);
    const bytes = await doc.save(), prev = fileState(), v = $('#viewer'), at = [v.scrollTop, v.scrollLeft];
    await loadBytes(bytes, S.name, { keepAnnots: true, prev }); [v.scrollTop, v.scrollLeft] = at; return true;
  } catch (e) { console.error(e); toast('That did not work: ' + (e.message || e), 5000); return false; }
  finally { busy(false); }
}
const rectOf = (p, b) => { const [ax, ay] = p.vp.convertToPdfPoint(b.x, b.y), [bx, by] = p.vp.convertToPdfPoint(b.x + b.w, b.y + b.h); return { x: Math.min(ax, bx), y: Math.min(ay, by), width: Math.abs(bx - ax), height: Math.abs(by - ay) }; };
const script = (doc, js) => doc.context.obj({ S: 'JavaScript', JS: PDFLib.PDFString.of(js) });

async function addBoxes(list) {
  return rebuild(async doc => {
    const L = PDFLib, N = L.PDFName.of, form = doc.getForm(), helv = await doc.embedFont(L.StandardFonts.Helvetica), pages = doc.getPages();
    for (const b of list) {
      const p = S.pages[b.page - 1], page = pages[b.page - 1], r = rectOf(p, b), turn = p.vp.rotation, base = (b.label || KINDS[b.kind]?.[0] || 'Box').replace(/\./g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Box';
      let name = base; for (let i = 2; form.getFieldMaybe(name); i++) name = `${base} (${i})`;
      const line = b.plain ? { borderWidth: 0 } : { borderWidth: .75, borderColor: L.rgb(.35, .35, .35) }, at = { ...r, ...line };
      if (b.kind === 'sign') {
        const ref = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Sig', T: L.PDFHexString.fromText(name), TU: L.PDFHexString.fromText(b.label || name), Rect: [r.x, r.y, r.x + r.width, r.y + r.height], F: 4, P: page.ref, MK: b.plain ? {} : { BC: [.35, .35, .35] } }));
        if (!b.plain) { const look = doc.context.stream(`.75 w .35 G .4 .4 ${r.width - .8} ${r.height - .8} re S`, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, r.width, r.height] }); doc.context.lookup(ref).set(N('AP'), doc.context.obj({ N: doc.context.register(look) })); }
        page.node.addAnnot(ref); form.acroForm.addField(ref); continue;
      }
      if (b.kind === 'pick') {
        const f = form.createRadioGroup(name), seen = new Set();
        for (const [i, s] of b.spots.entries()) {
          let o = (s.label || `Choice ${i + 1}`).slice(0, 60); while (seen.has(o)) o += ' '; seen.add(o); const q = rectOf(p, s);
          f.addOptionToPage(o, page, { ...q, ...line, ...(b.plain ? {} : { borderWidth: 1 }) }); const w = f.acroField.getWidgets().at(-1); w.setRectangle(q);
        }
        f.acroField.dict.set(N('TU'), L.PDFHexString.fromText(b.label || name)); continue;
      }
      const f = b.kind === 'check' ? form.createCheckBox(name) : b.kind === 'list' ? form.createDropdown(name) : form.createTextField(name);
      if (b.kind === 'list') f.addOptions(b.options);
      f.addToPage(page, b.kind === 'check' ? at : { ...at, font: helv, textColor: L.rgb(0, 0, 0) });
      const wd = f.acroField.getWidgets()[0]; wd.setRectangle(r); if (turn) wd.getOrCreateAppearanceCharacteristics().setRotation(turn);
      if (b.kind !== 'check') { if (b.multi) f.enableMultiline(); const high = turn % 180 ? r.width : r.height; f.setFontSize(Math.max(6, Math.min(11, Math.round(high * .7)))); f.updateAppearances(helv); }
      const d = f.acroField.dict, act = {}; for (const t of [d, wd.dict]) t.set(N('TU'), L.PDFHexString.fromText(b.label || name));
      if (b.kind === 'number' || b.kind === 'total') { act.F = script(doc, MONEY); act.K = script(doc, MONEY_KEY); f.setAlignment(L.TextAlignment.Right); }
      if (b.kind === 'date') { act.F = script(doc, DAY); act.K = script(doc, DAY_KEY); }
      if (b.kind === 'total') {
        act.C = script(doc, `AFSimple_Calculate("SUM", new Array (${b.adds.map(n => JSON.stringify(n)).join(', ')}));`); f.enableReadOnly();
        const acro = form.acroForm.dict; let co = acro.lookup(N('CO')); if (!(co instanceof L.PDFArray)) acro.set(N('CO'), co = doc.context.obj([])); co.push(f.ref);
      }
      if (Object.keys(act).length) d.set(N('AA'), doc.context.obj(act));
    }
  });
}

/** Looks at every page for blanks and puts boxes there. Gives how many. */
export async function findAll() {
  const { findBlanks } = await import('./blanks.js'), pdf = S.pdf, list = []; let stop = false;
  try {
    for (const p of S.pages) {
      busy(`Looking for blanks… page ${p.num} of ${S.pages.length}`, () => { stop = true; }); await loadFields(p);
      for (const b of await findBlanks(p)) list.push({ ...b, page: p.num, plain: true });
      if (stop || S.pdf !== pdf) return 0;
    }
  } catch (e) { console.error(e); toast('Could not look for blanks: ' + (e.message || e), 5000); return 0; }
  finally { busy(false); }
  if (!list.length) { toast('No blanks were found on this PDF. You can still type anywhere with the Text tool.', 5000); return 0; }
  if (!await addBoxes(list)) return 0;
  toast(`Found ${list.length} ${list.length === 1 ? 'blank' : 'blanks'}. Tap a blue box to type in it. Undo takes them away.`, 5500); return list.length;
}
export async function findThenFill() { closeSheet(); if (await findAll()) setTool('fill'); }

let kind = 'text';
/** The first screen of Make boxes. */
export function openBoxes() {
  setTool('boxes'); picking = null;
  const body = openSheet(`<h2>Make form boxes</h2><button class="btn primary big" id="findBlanks">Find the blanks for me</button>
    <p>Or pick a kind, then drag on the page where it goes. Tap a box you made to change it. Drag it to move it, or drag its bottom right corner to stretch it.</p>
    <div class="menu-group">${Object.entries(KINDS).map(([k, [a, b]]) => `<button class="btn row" data-kind="${k}">${a}<small>${b}</small></button>`).join('')}</div>
    <div class="actions"><button class="btn" id="cancel">Cancel</button></div>`);
  $('#findBlanks', body).onclick = findThenFill; $('#cancel', body).onclick = closeSheet;
  body.querySelectorAll('[data-kind]').forEach(b => (b.onclick = () => { kind = b.dataset.kind; if (kind === 'pick') return askBox({ kind, page: S.current || 1, spots: [] }); closeSheet(); toast(`Drag on the page where the ${KINDS[kind][0].toLowerCase()}${/box$/.test(KINDS[kind][0]) ? '' : ' box'} goes.`, 3500); }));
}

let picking = null;   // round buttons being placed, one tap for each answer
const nextPick = () => toast(`Tap where the button for “${picking.answers[picking.spots.length]}” goes.`, 6000);
const boxAt = (p, x, y) => [...(p.fields || []), ...(p.locked || [])].filter(f => x > f.x - 3 && x < f.x + f.w + 3 && y > f.y - 3 && y < f.y + f.h + 3).sort((a, b) => a.w * a.h - b.w * b.h)[0];
const widget = (doc, f) => { const [, n, g] = /^(\d+)R(\d*)/.exec(f.id); return doc.context.lookup(PDFLib.PDFRef.of(+n, +g || 0)); };

/** A finger went from a to b with the Make boxes tool. */
export async function boxDrawn(p, a, b) {
  if (picking) { const s = picking; if (!s.spots.length) s.page = p.num; else if (s.page !== p.num) return toast('Put all the buttons on the same page.'); const r = 7; s.spots.push({ x: b.x - r, y: b.y - r, w: r * 2, h: r * 2, label: s.answers[s.spots.length] }); if (s.spots.length < s.answers.length) return nextPick(); picking = null; return addBoxes([s]); }
  const old = boxAt(p, a.x, a.y), far = Math.hypot(b.x - a.x, b.y - a.y) > 6;
  if (old && !far) return editBox(p, old);
  const corner = old && Math.hypot(a.x - old.x - old.w, a.y - old.y - old.h) < 9;   // the bottom right corner stretches it
  if (old) {
    const to = corner ? { x: old.x, y: old.y, w: Math.max(8, Math.min(p.w - old.x, old.w + b.x - a.x)), h: Math.max(8, Math.min(p.h - old.y, old.h + b.y - a.y)) } : { x: Math.max(0, Math.min(p.w - old.w, old.x + b.x - a.x)), y: Math.max(0, Math.min(p.h - old.h, old.y + b.y - a.y)), w: old.w, h: old.h }, r = rectOf(p, to);
    return rebuild(async doc => {
      widget(doc, old).set(PDFLib.PDFName.of('Rect'), doc.context.obj([r.x, r.y, r.x + r.width, r.y + r.height]));
      if (corner) try { const f = doc.getForm().getFieldMaybe(old.name); f?.updateAppearances?.(await doc.embedFont(PDFLib.StandardFonts.Helvetica)); } catch {}
    });
  }
  let r = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  if (r.w < 8 || r.h < 8) { const [w, h] = far && r.w > 20 ? [r.w, 20] : kind === 'check' ? [14, 14] : kind === 'sign' ? [180, 36] : [160, 20]; r = { x: Math.min(a.x, b.x) - (kind === 'check' && !far ? w / 2 : 0), y: Math.min(a.y, b.y) - h / 2, w, h }; }
  r.x = Math.max(0, Math.min(p.w - r.w, r.x)); r.y = Math.max(0, Math.min(p.h - r.h, r.y));
  const box = { ...r, kind, page: p.num, multi: kind === 'text' && r.h > 34 };
  if (['list', 'number', 'total'].includes(kind)) return askBox(box);
  await addBoxes([box]);
}

/** Every box on every page that can hold a number. */
async function numberBoxes() { const out = new Map(); for (const p of S.pages) { await loadFields(p); for (const f of [...p.fields, ...p.locked]) if (f.kind === 'text' && !f.multi && !f.secret) out.set(f.name, f.says || f.name); } return [...out]; }

async function askBox(box) {
  const nums = box.kind === 'total' ? await numberBoxes() : [];
  if (box.kind === 'total' && !nums.length) return toast('Make the number boxes first, then the total that adds them up.', 5000);
  const body = openSheet(`<h2>New ${box.kind === 'pick' ? 'round buttons' : KINDS[box.kind][0].toLowerCase() + ' box'}</h2><label for="boxName">Name</label><input type="text" id="boxName" placeholder="${{ list: 'Size', pick: 'Size', number: 'Price', total: 'Total' }[box.kind]}">
    ${/list|pick/.test(box.kind) ? '<label for="boxOptions">Answers to pick from, one on each line</label><textarea id="boxOptions" style="min-height:120px"></textarea>' : ''}
    ${nums.length ? `<p>Which boxes should it add up?</p>${nums.map(([n, says], i) => `<label class="check"><input type="checkbox" data-n="${i}"> <span>${esc(says)}</span></label>`).join('')}` : ''}
    <div class="actions"><button class="btn" id="cancel">Cancel</button><button class="btn primary" id="ok">Make box</button></div>`);
  $('#cancel', body).onclick = closeSheet;
  $('#ok', body).onclick = async () => {
    box.label = $('#boxName', body).value.trim();
    if (/list|pick/.test(box.kind)) { box.options = [...new Set($('#boxOptions', body).value.split('\n').map(t => t.trim()).filter(Boolean))]; if (!box.options.length) return toast('Type at least one answer.'); }
    if (nums.length) { box.adds = [...body.querySelectorAll('[data-n]:checked')].map(i => nums[+i.dataset.n][0]); if (!box.adds.length) return toast('Tick the boxes to add up.'); }
    closeSheet(); if (box.kind === 'pick') { picking = { ...box, answers: box.options }; return nextPick(); } await addBoxes([box]);
  };
}

function editBox(p, f) {
  const body = openSheet(`<h2>Change this box</h2><label for="boxName">Name</label><input type="text" id="boxName" value="${esc(f.says || f.name.split('.').pop())}">
    <div class="actions"><button class="btn danger" id="del">Take out</button><button class="btn" id="cancel">Cancel</button><button class="btn primary" id="ok">Save</button></div>`);
  $('#cancel', body).onclick = closeSheet;
  $('#ok', body).onclick = async () => { const t = $('#boxName', body).value.trim(); closeSheet(); if (t && t !== f.says) await rebuild(doc => { const w = widget(doc, f), N = PDFLib.PDFName.of, up = w.lookup(N('Parent')); for (const d of [w, !w.has(N('T')) && up]) if (d) d.set(N('TU'), PDFLib.PDFHexString.fromText(t)); }); };
  $('#del', body).onclick = async () => {
    closeSheet();
    await rebuild(doc => {
      const L = PDFLib, N = L.PDFName.of, [, n, g] = /^(\d+)R(\d*)/.exec(f.id), ref = L.PDFRef.of(+n, +g || 0), drop = arr => { if (arr instanceof L.PDFArray) for (let i = arr.size() - 1; i >= 0; i--) if (arr.get(i) === ref) arr.remove(i); return arr; };
      const up = doc.context.lookup(ref).get(N('Parent')), acro = doc.getForm().acroForm.dict;
      drop(doc.getPages()[p.num - 1].node.Annots()); drop(acro.lookup(N('Fields'))); drop(acro.lookup(N('CO'))); if (up) drop(doc.context.lookup(up)?.lookup(N('Kids'))); doc.context.delete(ref);
    });
  };
}
