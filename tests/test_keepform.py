"""Strong compress and Page layout keep form boxes, links, comments and bookmarks working.  python3 tests/test_keepform.py"""
import os, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Link, Highlight
from pypdf.generic import Fit, ArrayObject, FloatObject
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8815; TMP = tempfile.mkdtemp(); fails = []; FX = os.path.join(ROOT, 'tests/fixtures')
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:500] if not ok else '')
    if not ok: fails.append(n)
def spot(g, x, y, page=1):
    pg = g.locator('.page').nth(page - 1); pg.scroll_into_view_if_needed(); vw = float(pg.locator('svg.overlay').get_attribute('viewBox').split()[2]); b = pg.bounding_box(); g.evaluate('d => document.querySelector("#viewer").scrollBy(0, d)', b['y'] + y * b['width'] / vw - 600); g.wait_for_timeout(150); b = pg.bounding_box(); return b['x'] + x * b['width'] / vw, b['y'] + y * b['width'] / vw
def boxes(g): return g.evaluate("""async () => { const { S } = await import('./js/app.js'); const { loadFields } = await import('./js/fields.js'); const out = [];
    for (const p of S.pages) { for (const f of await loadFields(p)) out.push({ page: p.num, name: f.name, kind: f.kind, x: f.x, y: f.y, w: f.w, h: f.h, turn: f.turn }); } return out; }""")
def saved(g, name):
    with g.expect_download() as d: g.click('#btnSave')
    path = os.path.join(TMP, name); d.value.save_as(path); return path
def values(path): return {k: v.get('/V') for k, v in (PdfReader(path).get_fields() or {}).items()}
def idle(g): g.wait_for_timeout(250); g.wait_for_function("document.querySelector('#busy').hidden", timeout=60000); g.wait_for_timeout(500)
def make(rot=0, big=False):
    w = PdfWriter(clone_from=os.path.join(FX, 'form.pdf')); two = PdfReader(os.path.join(FX, 'blanks.pdf'))
    if big:
        from PIL import Image; import io, random; random.seed(3); im = Image.effect_noise((1500, 1500), 90).convert('RGB'); im.save(os.path.join(TMP, 'n.pdf'), resolution=200); w.append(os.path.join(TMP, 'n.pdf'))
    else: w.append(os.path.join(FX, 'blanks.pdf'), pages=(0, 1))
    w.add_annotation(0, Link(rect=(400, 700, 500, 720), url='https://example.com')); w.add_annotation(0, Highlight(rect=(60, 60, 160, 80), quad_points=ArrayObject([FloatObject(v) for v in (60, 80, 160, 80, 60, 60, 160, 60)])))
    w.add_outline_item('Second part', 1)
    if rot: w.pages[0].rotate(rot)
    p = os.path.join(TMP, f'in{rot}{big}.pdf'); w.write(p); return p

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); errs = []
        def start(f):
            c = b.new_context(accept_downloads=True, viewport={'width': 1000, 'height': 1300}); g = c.new_page(); g.set_default_timeout(8000); g.on('pageerror', lambda e: errs.append(str(e))); g.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None); g.on('dialog', lambda d: d.accept())
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300); g.set_input_files('#filePdf', f); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500); return g
        def usable(g, tag, page=1):
            f = first(boxes(g)); check(f'{tag}: every form box is still there', len(f) >= 6 and 'person.name' in f, list(f)); n = f['person.name']
            g.click('.tool[data-tool="hand"]'); g.mouse.click(*spot(g, n['x'] + n['w'] / 2, n['y'] + n['h'] / 2, n['page'])); g.wait_for_timeout(200); check(f'{tag}: a box can be typed in', g.locator('.field-input').count() == 1); g.fill('.field-input', 'Raven Ashley'); g.keyboard.press('Tab'); g.wait_for_timeout(100)
            path = saved(g, re.sub(r'\W', '', tag) + '.pdf'); check(f'{tag}: the answer is saved', values(path).get('person.name') == 'Raven Ashley', values(path)); return path, n
        def layout(g, mode, **sel):
            g.click('#btnMenu'); g.click('#menu [data-act="layout"]'); g.check(f'#sheet input[value="{mode}"]')
            for k, v in sel.items(): g.select_option(f'#sheet #{k}', v)
            g.click('#sheet #go'); idle(g)
        def kinds(path, n=0): return [a.get_object().get('/Subtype') for a in PdfReader(path).pages[n].get('/Annots', [])]
        def mark(path): r = PdfReader(path); return r.get_destination_page_number(r.outline[0]) if r.outline else None
        first = lambda l: {x['name']: x for x in reversed(l)}; base = first(boxes(start(make())))['person.name']

        g = start(make()); layout(g, 'margin', mg='72'); path, n = usable(g, 'margins'); k = 468 / 612
        check('margins: the box moved along with the page', abs(n['x'] - (72 + base['x'] * k)) < 3 and abs(n['w'] - base['w'] * k) < 3, (n, base)); r = PdfReader(path); check('margins: links, comments and bookmarks stay', '/Link' in kinds(path) and '/Highlight' in kinds(path) and mark(path) == 1, (kinds(path), mark(path)))
        h = [a.get_object() for a in r.pages[0]['/Annots'] if a.get_object()['/Subtype'] == '/Highlight'][0]; check('margins: a comment sits on the same words', abs(float(h['/QuadPoints'][0]) - (72 + 60 * k)) < 1.5, h['/QuadPoints']); check('margins: words stay words', 'Full name' in r.pages[0].extract_text() or 'name' in r.pages[0].extract_text().lower())
        g.click('#btnUndo'); g.click('#btnUndo'); g.wait_for_timeout(600); check('Undo brings the old layout back', abs(first(boxes(g))['person.name']['x'] - base['x']) < 1)
        g = start(make()); layout(g, 'size', paper='a4'); path, n = usable(g, 'paper size'); m = PdfReader(path).pages[0].mediabox; check('paper size: it is A4', abs(m.width - 595.28) < 1 and abs(m.height - 841.89) < 1, m)
        for rot in (90, 180, 270):
            g = start(make(rot)); layout(g, 'size', paper='legal'); path, n = usable(g, f'turned {rot}, paper size'); v = [float(t) for t in g.locator('.page svg.overlay').first.get_attribute('viewBox').split()[2:]]; check(f'turned {rot}: the page is legal size as you see it', sorted(v) == [612, 1008], v)
        g = start(make()); layout(g, 'crop', cb='10'); usable(g, 'crop')
        g = start(make()); layout(g, 'nup', n='2'); path, n = usable(g, '2 per sheet'); r = PdfReader(path); check('2 per sheet: two sheets for three pages', len(r.pages) == 2 and n['w'] < base['w'] * .75 and mark(path) == 0, (len(r.pages), n, mark(path))); check('2 per sheet: links stay', '/Link' in kinds(path), kinds(path))
        g = start(make(90)); layout(g, 'nup', n='2'); path, n = usable(g, 'turned, 2 per sheet')
        txt = subprocess.run(['pdftotext', '-bbox', path, '-'], capture_output=True, text=True).stdout; q = re.search(r'xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">Raven', txt); check('turned, 2 per sheet: the answer lies the same way as the page', q and float(q[4]) - float(q[2]) > float(q[3]) - float(q[1]), q and q.groups())

        big = make(big=True); g = start(big); g.click('#btnMenu'); g.click('#menu [data-act="compress"]'); g.check('#sheet input[value="strong"]'); g.click('#sheet #go'); g.wait_for_selector('#sheet:not([hidden]) .btn', timeout=60000); idle(g); g.evaluate("async () => (await import('./js/ui.js')).closeSheet()")
        path, n = usable(g, 'Strong compress'); check('Strong compress: smaller, and bookmarks and links stay', os.path.getsize(path) < os.path.getsize(big) * .8 and mark(path) == 1 and '/Link' in kinds(path), (os.path.getsize(path), os.path.getsize(big), kinds(path)))
        check('Strong compress: words can still be found', {'full', 'name', 'oklahoma'} & set(PdfReader(path).pages[0].extract_text().lower().split()) >= {'full', 'name'}, PdfReader(path).pages[0].extract_text()); check('no page errors', not errs, errs[:4])
        if os.environ.get('SHOTS'): g.screenshot(path=os.environ['SHOTS'] + '/strong.png')
        b.close()
except Exception:
    import traceback; check('steps run', False, traceback.format_exc()[-500:])
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
