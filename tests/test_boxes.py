"""Find the blanks on plain and scanned forms, make your own boxes, totals and dates, My details, type-in lists.  python3 tests/test_boxes.py"""
import json, os, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8814
SHOTS = os.environ.get('SHOTS'); FX = os.path.join(ROOT, 'tests/fixtures'); TMP = tempfile.mkdtemp(); fails = []
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, info if not ok else '')
    if not ok: fails.append(n)
def spot(g, x, y, page=1):
    pg = g.locator('.page').nth(page - 1); vw = float(pg.locator('svg.overlay').get_attribute('viewBox').split()[2])
    b = pg.bounding_box(); sy = b['y'] + y * b['width'] / vw; v = g.locator('#viewer').bounding_box()
    if not v['y'] + 20 < sy < v['y'] + v['height'] - 60:
        g.evaluate('d => document.querySelector("#viewer").scrollBy(0, d)', sy - v['y'] - v['height'] / 2); g.wait_for_timeout(150); b = pg.bounding_box()
    return b['x'] + x * b['width'] / vw, b['y'] + y * b['width'] / vw
def tap(g, x, y, page=1): g.mouse.click(*spot(g, x, y, page)); g.wait_for_timeout(250)
def drag(g, x0, y0, x1, y1):
    a = spot(g, x0, y0); b = spot(g, x1, y1); a = spot(g, x0, y0); g.mouse.move(*a); g.mouse.down(); g.mouse.move((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); g.mouse.move(*b); g.mouse.up(); g.wait_for_timeout(300)
def type_in(g, x, y, t): tap(g, x, y); g.fill('.field-input', t); g.keyboard.press('Escape' if False else 'Tab'); g.wait_for_timeout(80); g.evaluate('document.activeElement.blur()'); g.wait_for_timeout(120)
def shown(g): return g.eval_on_selector_all('.field-value', 'e => e.map(x => x.textContent)')
def boxes(g): return g.evaluate("""async () => { const { S } = await import('./js/app.js'); const { loadFields } = await import('./js/fields.js');
    const out = []; for (const p of S.pages) for (const f of await loadFields(p)) out.push({ page: p.num, kind: f.kind, name: f.name, says: f.says, x: f.x, y: f.y, w: f.w, h: f.h, multi: f.multi }); return out; }""")
def saved(g, name):
    with g.expect_download() as d: g.click('#btnSave')
    path = os.path.join(TMP, name); d.value.save_as(path); return path
def values(path): return {k: v.get('/V') for k, v in (PdfReader(path).get_fields() or {}).items()}
def menu(g, act): g.click('#btnMenu'); g.click(f'#menu [data-act="{act}"]')
def idle(g): g.wait_for_timeout(250); g.wait_for_function("document.querySelector('#busy').hidden", timeout=90000); g.wait_for_timeout(400)

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); errs = []
        def start(f, w=1000, h=900, ctx=None):
            c = ctx or b.new_context(accept_downloads=True, viewport={'width': w, 'height': h}); g = c.new_page(); g.set_default_timeout(8000); g.on('pageerror', lambda e: errs.append(str(e))); g.on('dialog', lambda d: d.accept())
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300); g.set_input_files('#filePdf', os.path.join(FX, f)); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500); return g
        WANT = {'Full name': (120, 540), 'Email': (97, 280), 'Phone': (370, 540), 'City': (90, 250), 'State': (305, 360), 'ZIP': (405, 540), 'Signature': (120, 340), 'Date': (392, 540)}
        def right(found, tag, off):
            t = [f for f in found if f['kind'] == 'text']; k = [f for f in found if f['kind'] == 'check']
            for name, (x0, x1) in WANT.items():
                hit = [f for f in (found if name == 'Signature' else t) if f['says'].lower().startswith(name.lower())]
                check(f'{tag}: the {name} blank is one box in the right place', len(hit) == 1 and abs(hit[0]['x'] - x0) < off and abs(hit[0]['x'] + hit[0]['w'] - x1) < off * 2, (name, hit))
            check(f'{tag}: the three squares are check boxes with their words', sorted(f['says'] for f in k) == ['Chess', 'Reading', 'Swimming'], k)
            cells = [f for f in t if 268 < f['y'] < 340]; check(f'{tag}: the six empty table cells are boxes, the headings are not', len(cells) == 6, cells)
            check(f'{tag}: nothing else was taken for a blank', len(found) == 17, (len(found), [(f['says'], round(f['x']), round(f['y']), round(f['w']), round(f['h'])) for f in found]))

        # plain form
        g = start('blanks.pdf'); g.click('.tool[data-tool="fill"]'); g.wait_for_selector('#sheet #findBlanks'); check('Fill offers to find the blanks', g.locator('#sheet #typeAny').count() == 1)
        g.click('#sheet #findBlanks'); idle(g); found = boxes(g); right(found, 'plain', 4)
        check('it says how many it found', '17' in g.inner_text('#toast'), g.inner_text('#toast'))
        type_in(g, 200, 133, 'Raven Ashley'); tap(g, 65, 231); check('the new boxes can be typed in and ticked', 'Raven Ashley' in shown(g) and g.locator('.field-on').count() == 1, shown(g))
        if SHOTS: g.screenshot(path=SHOTS + '/blanks.png')
        path = saved(g, 'a.pdf'); v = values(path); check('they are real form boxes in the saved PDF', v.get('Full name') == 'Raven Ashley' and v.get('Chess') == '/Yes' and len(v) == 17, v)
        for _ in range(3): g.click('#btnUndo'); g.wait_for_timeout(500)
        check('Undo takes the boxes away again', boxes(g) == [], boxes(g))
        g = start('blanks.pdf'); g.click('.tool[data-tool="fill"]'); g.click('#sheet #typeAny'); g.wait_for_timeout(200); tap(g, 200, 133); check('typing anywhere still works', g.locator('#sheet textarea').count() == 1)
        g = start('new.pdf'); g.click('.tool[data-tool="boxes"]'); g.click('#sheet #findBlanks'); idle(g); check('a page without blanks gets no boxes, and it says so', boxes(g) == [] and 'No blanks' in g.inner_text('#toast'), (boxes(g), g.inner_text('#toast')))

        # scan
        g = start('blankscan.pdf'); g.click('.tool[data-tool="fill"]'); g.click('#sheet #findBlanks'); idle(g); right(boxes(g), 'scan', 9)

        # your own boxes
        g = start('new.pdf'); g.click('.tool[data-tool="boxes"]'); g.click('#sheet [data-kind="text"]'); drag(g, 100, 300, 300, 322); idle(g)
        f = boxes(g); check('drag makes a text box', len(f) == 1 and f[0]['kind'] == 'text' and abs(f[0]['x'] - 100) < 3 and abs(f[0]['w'] - 200) < 4, f)
        tap(g, 200, 310); g.fill('#sheet #boxName', 'Pet name'); g.click('#sheet #ok'); idle(g); check('tap it to give it a name', boxes(g)[0]['says'] == 'Pet name', boxes(g))
        g.click('.tool[data-tool="boxes"]'); g.click('#sheet [data-kind="check"]'); tap(g, 120, 350); idle(g); check('a tap makes a check box', [x['kind'] for x in boxes(g)] == ['text', 'check'], boxes(g))
        g.click('.tool[data-tool="boxes"]'); g.click('#sheet [data-kind="list"]'); drag(g, 100, 380, 300, 402); g.fill('#sheet #boxName', 'Size'); g.fill('#sheet #boxOptions', 'Small\nLarge'); g.click('#sheet #ok'); idle(g)
        for i, n in enumerate(['Food', 'Vet']):
            g.click('.tool[data-tool="boxes"]'); g.click('#sheet [data-kind="number"]'); drag(g, 100, 420 + i * 40, 200, 440 + i * 40); g.fill('#sheet #boxName', n); g.click('#sheet #ok'); idle(g)
        g.click('.tool[data-tool="boxes"]'); g.click('#sheet [data-kind="total"]'); drag(g, 100, 510, 200, 530); g.fill('#sheet #boxName', 'Sum')
        for n in ('Food', 'Vet'): g.locator('#sheet .check', has_text=n).locator('input').check()
        g.click('#sheet #ok'); idle(g)
        g.click('.tool[data-tool="boxes"]'); g.click('#sheet [data-kind="sign"]'); drag(g, 100, 550, 300, 590); idle(g); check('a signature box can be made', boxes(g)[-1]['kind'] == 'sign', boxes(g)[-1:])
        g.click('.tool[data-tool="fill"]'); type_in(g, 150, 430, '12.5'); type_in(g, 150, 470, '1,000'); check('a total box adds up by itself', '1,012.50' in ' '.join(shown(g)), shown(g))
        tap(g, 200, 391); g.locator('#sheet .btn.row', has_text='Large').click(); g.wait_for_timeout(200); path = saved(g, 'own.pdf'); v = values(path)
        check('your boxes and answers are in the saved PDF', v.get('Size') in ('Large', ['Large']) and v.get('Sum') == '1012.5' and v.get('Vet') == '1000', v)
        r = PdfReader(path); f = {k: x for k, x in r.get_fields().items()}; raw = open(path, 'rb').read(); aa = [a.get_object() for a in r.pages[0]['/Annots']]; aa = [x for x in [a.get('/Parent', a).get_object() for a in aa] if x.get('/T') == 'Sum'][0]
        check('other apps add up the total too', 'AFSimple_Calculate("SUM"' in str(aa['/AA']['/C']['/JS']) and len(r.trailer['/Root']['/AcroForm']['/CO']) == 1, aa.get('/AA'))
        g.click('.tool[data-tool="boxes"]'); g.click('#sheet [data-kind="text"]'); drag(g, 150, 311, 250, 251); idle(g); m = [x for x in boxes(g) if x['says'] == 'Pet name'][0]; check('drag a box to move it', abs(m['x'] - 200) < 4 and abs(m['y'] - 240) < 4, m)
        tap(g, 250, 251); g.click('#sheet #del'); idle(g); check('a box can be taken out', not [x for x in boxes(g) if x['says'] == 'Pet name'], boxes(g))
        check('answers in the other boxes stay', '1,012.50' in ' '.join(shown(g)) or values(saved(g, 'own2.pdf')).get('Sum') == '1012.5', shown(g))

        n = boxes(g)[0]; drag(g, n['x'] + n['w'] - 2, n['y'] + n['h'] - 2, n['x'] + n['w'] + 58, n['y'] + n['h'] + 28); idle(g); m = [x for x in boxes(g) if x['name'] == n['name']][0]; check('drag the corner to stretch a box', abs(m['w'] - n['w'] - 60) < 4 and abs(m['h'] - n['h'] - 30) < 4 and abs(m['x'] - n['x']) < 1, (n, m))
        g = start('new.pdf'); g.click('.tool[data-tool="boxes"]'); g.click('#sheet [data-kind="pick"]'); g.fill('#sheet #boxName', 'Pet'); g.fill('#sheet #boxOptions', 'Cat\nDog'); g.click('#sheet #ok'); tap(g, 120, 400); tap(g, 220, 400); idle(g)
        g.click('.tool[data-tool="fill"]'); tap(g, 220, 400); v = values(saved(g, 'pick.pdf')); check('round buttons: one tap for each, then pick one', len(boxes(g)) == 2 and 'Pet' in v and v['Pet'] not in (None, '/Off'), v); tap(g, 120, 400); check('only one can be on', g.locator('.field-on').count() == 1)
        g = start('rounds.pdf'); g.click('.tool[data-tool="fill"]'); g.click('#sheet #findBlanks'); idle(g); f = boxes(g); check('round marks are found as one question, letters are not', len(f) == 5 and all(x['kind'] == 'radio' for x in f) and len({x['name'] for x in f}) == 2 and {x['name'] for x in f} >= {'Size'}, f); check('each round mark knows its words', any(x == 'Size: Small / Medium / Large' for x in g.evaluate("async () => { const m = await import('./js/fields.js'); return (await m.boxesToFill(await m.hiddenSpots())).map(b => b.info.label); }")), f)
        w = PdfWriter(clone_from=os.path.join(FX, 'new.pdf')); w.pages[0].rotate(90); w.write(os.path.join(TMP, 'turned.pdf')); g = start(os.path.join(TMP, 'turned.pdf')); g.click('.tool[data-tool="boxes"]'); g.click('#sheet [data-kind="text"]'); drag(g, 100, 300, 300, 322); idle(g)
        f = boxes(g)[0]; check('a box on a turned page lands where you drew it', abs(f['x'] - 100) < 3 and abs(f['y'] - 300) < 3 and abs(f['w'] - 200) < 4, f); g.click('.tool[data-tool="fill"]'); type_in(g, 200, 311, 'Sideways page')
        r = subprocess.run(['pdftotext', '-bbox', saved(g, 't.pdf'), '-'], capture_output=True, text=True).stdout; m = re.search(r'xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">Sideways', r); check('and its words read level', m and 98 < float(m[1]) < 110 and float(m[3]) - float(m[1]) > float(m[4]) - float(m[2]), m and m.groups())

        # totals and dates the PDF brings itself
        g = start('calc.pdf'); Y = lambda i: 792 - (694 - i * 34) - 10
        type_in(g, 200, Y(0), '3'); type_in(g, 200, Y(1), '1000'); type_in(g, 200, Y(3), '5.5'); s = ' | '.join(shown(g))
        check('money shows as money', '$1,000.00' in s and '$5.50' in s, s); check('times, tax and totals work themselves out', '$3,000.00' in s and '$300.00' in s and '$3,305.50' in s, s); check('average works', '4.25' in s, s)
        type_in(g, 200, Y(6), 'march 5 2026'); check('dates are put the way the form wants', '03/05/2026' in shown(g), shown(g)); type_in(g, 200, Y(7), '4055551234'); check('phone numbers too', '(405) 555-1234' in shown(g), shown(g))
        check('other scripts never run', '5' not in shown(g))
        tap(g, 200, Y(10)); g.fill('#sheet #ownAnswer', 'Purple'); g.click('#sheet #useOwn'); g.wait_for_timeout(200); check('a list that allows it takes your own answer', 'Purple' in shown(g), shown(g))
        path = saved(g, 'calc.pdf'); v = values(path); check('totals are saved', v['total'] == '3305.5' and v['line'] == '3000' and v['date'] == '03/05/2026' and v['color'] in ('Purple', ['Purple']), v)
        txt = subprocess.run(['pdftotext', '-layout', path, '-'], capture_output=True, text=True).stdout; check('and look right in other apps', '$3,305.50' in txt and '$1,000.00' in txt and 'Purple' in txt, txt)
        g.click('#btnUndo'); g.click('#btnUndo'); g.click('#btnUndo'); g.click('#btnUndo'); g.wait_for_timeout(200); check('one Undo takes back an answer and its totals', '$3,000.00' in shown(g) and '$3,305.50' not in shown(g), shown(g))
        g.set_input_files('#filePdf', path); g.wait_for_timeout(1200); type_in(g, 200, Y(0), '4'); check('opened again, it still adds up', '$4,405.50' in shown(g), shown(g))

        # My details
        g = start('blanks.pdf'); g.click('.tool[data-tool="fill"]'); g.click('#sheet #findBlanks'); idle(g); menu(g, 'details')
        for k, t in {'first': 'Raven', 'last': 'Ashley', 'email': 'raven@example.com', 'phone': '405-555-1234', 'city': 'Tulsa', 'state': 'OK', 'zip': '74103'}.items(): g.fill(f'#sheet [data-d="{k}"]', t)
        type_note = g.inner_text('#sheet'); check('it says the details stay on the device', 'stay' in type_note.lower(), type_note); g.click('#sheet #useDetails'); g.wait_for_timeout(300); s = shown(g)
        check('My details fills the matching boxes only', sorted(s) == sorted(['Raven Ashley', 'raven@example.com', '405-555-1234', 'Tulsa', 'OK', '74103']), s)
        g.click('#btnUndo'); check('one Undo takes them back', shown(g) == [], shown(g))
        g2 = start('blanks.pdf', ctx=g.context); menu(g2, 'details'); check('they are remembered next time', g2.input_value('#sheet [data-d="city"]') == 'Tulsa'); g2.click('#sheet #forgetDetails'); g2.wait_for_timeout(100)
        g2.reload(); g2.wait_for_timeout(300); check('Forget takes them off the device', not g2.evaluate("Object.values(localStorage).some(v => v.includes('Tulsa'))"))

        check('no page errors', not errs, errs[:3])
        # phone
        g = start('blanks.pdf', 360, 760); g.click('.tool[data-tool="fill"]'); g.click('#sheet #findBlanks'); idle(g); g.click('.tool[data-tool="boxes"]'); g.wait_for_selector('#sheet [data-kind]'); g.wait_for_timeout(300); check('phone: the box picker fits', g.evaluate("() => { return [...document.querySelectorAll('#sheet .btn')].every(e => e.getBoundingClientRect().right <= innerWidth); }"))
        if SHOTS: g.screenshot(path=SHOTS + '/boxes_phone.png')
        b.close()
except Exception:
    import traceback; check('steps run', False, traceback.format_exc()[-900:])
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
