"""Organize and Combine keep bookmarks, links, files and title; Undo/Redo; keyboard; unsaved work survives a reload.
Run from the repo root:  python3 tests/test_keep.py"""
import io, logging, os, subprocess, sys, tempfile, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Link
from pypdf.generic import Fit
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8810; TMP = tempfile.mkdtemp()
fails = []; logging.getLogger('pypdf').setLevel(logging.CRITICAL)
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:500] if not ok else '')
    if not ok: fails.append(n)
def page_pdf(lines):
    objs = [b'<</Type/Catalog/Pages 2 0 R>>', None, b'<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>']; kids = []
    for t in lines:
        body = b'BT /F1 24 Tf 72 700 Td (%s) Tj ET' % t.encode(); objs.append(b'<</Length %d>>stream\n%s\nendstream' % (len(body), body)); objs.append(b'<</Type/Page/Parent 2 0 R/Contents %d 0 R>>' % len(objs)); kids.append(b'%d 0 R' % len(objs))
    objs[1] = b'<</Type/Pages/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Kids[%s]/Count %d>>' % (b' '.join(kids), len(kids)); pdf, at = b'%PDF-1.4\n', []   # size and fonts sit on the parent on purpose
    for i, o in enumerate(objs): at.append(len(pdf)); pdf += b'%d 0 obj\n%s\nendobj\n' % (i + 1, o)
    x = len(pdf); return pdf + b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1) + b''.join(b'%010d 00000 n \n' % a for a in at) + b'trailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF' % (len(objs) + 1, x)
def make(name, words, title, file):
    w = PdfWriter(); w.append(PdfReader(io.BytesIO(page_pdf(words)))); top = w.add_outline_item(words[0] + ' mark', 0)
    for i, t in enumerate(words[1:], 1): w.add_outline_item(t + ' mark', i, parent=top if i == 1 else None, fit=Fit.xyz(0, 500, 0) if i == 2 else Fit.fit())
    w.add_annotation(0, Link(rect=(72, 600, 200, 620), target_page_index=len(words) - 1)); w.add_annotation(0, Link(rect=(72, 560, 200, 580), target_page_index=1))
    w.add_attachment(file, b'attached ' + file.encode()); w.add_metadata({'/Title': title}); w.write(f'{TMP}/{name}.pdf')
make('one', ['Apple', 'Berry', 'Cherry', 'Date'], 'Fruit book', 'fruit.txt'); make('two', ['Xray', 'Yankee'], 'Radio', 'fruit.txt')
def marks(r, l=None, d=0):
    out = []
    for o in (r.outline if l is None else l): out += marks(r, o, d + 1) if isinstance(o, list) else [(d, o['/Title'], r.get_destination_page_number(o))]
    return out
def words(r): return [p.extract_text().strip() for p in r.pages]
def links(r, n):
    out = []
    for a in r.pages[n].get('/Annots', []):
        a = a.get_object(); d = a.get('/Dest') or a.get('/A', {}).get('/D'); t = d[0].get_object() if d and len(d) else None; out.append(next((i for i, p in enumerate(r.pages) if t is not None and p.get_object() == t), None) if t is not None else None)
    return out

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        def ctx(w=1280): c = b.new_context(viewport={'width': w, 'height': 1000}, accept_downloads=True); return c
        def page(c, f=None):
            g = c.new_page(); g.set_default_timeout(8000); g.errs = []; g.on('pageerror', lambda e: g.errs.append(str(e))); g.on('dialog', lambda d: d.accept()); g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(500)
            if f: g.set_input_files('#filePdf', f'{TMP}/{f}.pdf'); g.wait_for_selector('.page canvas'); g.wait_for_timeout(400)
            return g
        def save(g, name):
            with g.expect_download() as d: g.click('#btnSave')
            path = f'{TMP}/{name}.pdf'; d.value.save_as(path); return PdfReader(path)
        def act(g, a): g.click('#btnMenu'); g.click(f'#menu [data-act="{a}"]')
        H = "async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'highlight', page: 1, x: 60, y: 80, w: 90, h: 20, color: '#ffff00' }]); }"
        N = "async () => { const { S } = await import('/js/app.js'); return [S.pages.length, S.annots.length]; }"
        try:
            g = page(ctx(), 'one'); act(g, 'organize'); g.locator('.org-card').nth(2).click(); g.click('[data-o="del"]'); g.locator('.org-card').nth(2).click(); g.click('[data-o="left"]'); g.click('#sheet #apply'); g.wait_for_timeout(900)
            r = save(g, 'org'); check('Organize: right pages in the right order', words(r) == ['Apple', 'Date', 'Berry'], words(r))
            check('Organize: bookmarks stay and point to the right pages', marks(r) == [(0, 'Apple mark', 0), (1, 'Berry mark', 2), (0, 'Date mark', 1)], marks(r))
            check('Organize: links follow the pages', links(r, 0) == [1, 2], links(r, 0))
            check('Organize: attached file and title stay', 'fruit.txt' in r.attachments and r.metadata.title == 'Fruit book', (list(r.attachments), r.metadata))
            check('Organize: the deleted page is really gone', b'Cherry' not in b''.join(o.get_data() for o in (r.get_object(i) for i in range(1, r.trailer['/Size'])) if hasattr(o, 'get_data')) and 'Cherry' not in str(marks(r)))
            g.evaluate(H); g.keyboard.press('Control+z'); g.wait_for_timeout(200); check('Ctrl+Z works', g.evaluate(N) == [3, 0], g.evaluate(N))
            g.keyboard.press('Control+z'); g.wait_for_timeout(900); check('Undo brings deleted pages back', g.evaluate(N)[0] == 4, g.evaluate(N))
            g.keyboard.press('Control+y'); g.wait_for_timeout(900); check('Redo deletes them again', g.evaluate(N)[0] == 3); g.click('#btnRedo'); g.wait_for_timeout(300); check('and Redo goes on to the marks after it', g.evaluate(N) == [3, 1], g.evaluate(N))
            check('Redo is off when there is nothing left', g.locator('#btnRedo').is_disabled())

            g = page(ctx(), 'one'); act(g, 'organize'); g.locator('.org-card').first.click(); g.click('[data-o="dup"]'); g.click('[data-o="blank"]'); g.click('#sheet #apply'); g.wait_for_timeout(900); r = save(g, 'dup')
            check('Organize: copies and blank pages work', sorted(words(r)) == sorted(['Apple', 'Apple', '', 'Berry', 'Cherry', 'Date']), words(r)); check('Organize: a copy keeps its links', links(r, words(r).index('Apple', 1)) == [5, 3], links(r, words(r).index('Apple', 1)))

            g = page(ctx(), 'one'); act(g, 'combine')
            with g.expect_file_chooser() as fc: g.click('#sheet #add')
            fc.value.set_files(f'{TMP}/two.pdf'); g.wait_for_timeout(300); g.click('#sheet #go'); g.wait_for_timeout(1500); r = save(g, 'comb')
            check('Combine: a bookmark for each file with its own inside', marks(r) == [(0, 'one', 0), (1, 'Apple mark', 0), (2, 'Berry mark', 1), (1, 'Cherry mark', 2), (1, 'Date mark', 3), (0, 'two', 4), (1, 'Xray mark', 4), (2, 'Yankee mark', 5)], marks(r))
            check('Combine: links go to the right pages', links(r, 0) == [3, 1] and links(r, 4) == [5, 5], (links(r, 0), links(r, 4)))
            check('Combine: both attached files come along', len(r.attachments) == 2, list(r.attachments)); check('no page errors', not g.errs, g.errs)

            # unsaved work after a reload
            c = ctx(390); g = page(c, 'one'); g.evaluate(H); g.wait_for_timeout(2200); check('Redo is in the menu on phones', not g.locator('#btnRedo').is_visible() and g.locator('#menu .redo').count() == 1)
            g.close(); g2 = page(c); g2.wait_for_selector('#getBack [data-back]'); check('unsaved work is offered after a reload', 'one.pdf' in g2.inner_text('#getBack')); g2.click('[data-back]'); g2.wait_for_selector('.page canvas'); g2.wait_for_timeout(400); check('and comes back with its marks', g2.evaluate(N) == [4, 1], g2.evaluate(N))
            save(g2, 'back'); g2.wait_for_timeout(400); g2.close(); g3 = page(c); check('after saving nothing is kept', not g3.locator('#getBack').is_visible())
            c = ctx(390); g = page(c, 'one'); g.wait_for_timeout(1800); g3 = page(c); check('just looking at a file keeps nothing', not g3.locator('#getBack').is_visible())
            c = ctx(390); g = page(c); g.evaluate("""async () => { const { S, loadBytes, addAnnots } = await import('/js/app.js'); const r = await fetch('/tests/fixtures/new.pdf'); await loadBytes(new Uint8Array(await r.arrayBuffer()), 'Private.pdf', { priv: true }); addAnnots([{ type: 'highlight', page: 1, x: 60, y: 80, w: 90, h: 20, color: '#ffff00' }]); }"""); g.wait_for_timeout(2200); g3 = page(c); check('private files are never kept', not g3.locator('#getBack').is_visible())
            c = ctx(390); g = page(c, 'one'); g.evaluate(H); g.wait_for_timeout(2000); g.close(); g3 = page(c); g3.click('[data-drop]'); g3.wait_for_timeout(300); check('Throw away removes it', not g3.locator('#getBack').is_visible()); g3.close(); g4 = page(c); check('for good', not g4.locator('#getBack').is_visible())
            check('still no page errors', not g.errs and not g2.errs and not g3.errs, (g.errs, g2.errs, g3.errs))
        except Exception as e:
            import traceback; check('steps run', False, traceback.format_exc()[-600:])
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
