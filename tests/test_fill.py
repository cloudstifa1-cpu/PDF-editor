"""Typing in form boxes on the page, Sign and Fill near the front, Save at the top, AI wording. Run from the repo root:  python3 tests/test_fill.py"""
import os, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from pypdf import PdfReader
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8803
SHOTS = os.environ.get('SHOTS'); FX = os.path.join(ROOT, 'tests/fixtures'); TMP = tempfile.mkdtemp()
fails = []
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, info)
    if not ok: fails.append(n)

def tap(g, page, x, y):
    """Tap a spot given in PDF points from the top left of the shown page."""
    pg = g.locator('.page').nth(page - 1); pg.scroll_into_view_if_needed()
    vw, vh = map(float, pg.locator('svg.overlay').get_attribute('viewBox').split()[2:]); b = pg.bounding_box()
    sx, sy = b['x'] + x / vw * b['width'], b['y'] + y / vh * b['height']
    v = g.locator('#viewer').bounding_box()
    if not v['y'] < sy < v['y'] + v['height']:
        g.evaluate('d => document.querySelector("#viewer").scrollBy(0, d)', sy - v['y'] - v['height'] / 2); g.wait_for_timeout(150)
        b = pg.bounding_box(); sx, sy = b['x'] + x / vw * b['width'], b['y'] + y / vh * b['height']
    g.mouse.click(sx, sy); g.wait_for_timeout(200)
def shown(g): return ' | '.join(g.eval_on_selector_all('.field-value', 'e => e.map(x => x.textContent)'))
def opened(g, f):
    g.set_input_files('#filePdf', os.path.join(FX, f)); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500)
def saved(g, name):
    with g.expect_download() as d: g.click('#btnSave')
    path = os.path.join(TMP, name); d.value.save_as(path); return path
def values(path): return {k: v.get('/V') for k, v in PdfReader(path).get_fields().items()}

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, opts in {'phone': dict(viewport={'width': 360, 'height': 760}, has_touch=True, is_mobile=True),
                           'desktop': dict(viewport={'width': 1280, 'height': 800})}.items():
            c = b.new_context(accept_downloads=True, **opts); g = c.new_page(); g.set_default_timeout(5000); errs = []; g.on('pageerror', lambda e: errs.append(str(e)))
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(400)
            intro = g.inner_text('#welcome .intro')
            check(f'{name}: opening words are honest about the AI Assistant', 'AI Assistant' in intro and 'Everything stays' not in intro and 'online' in intro, intro[-150:])
            order = g.eval_on_selector_all('.tool', 'e => e.map(x => x.dataset.tool)')
            check(f'{name}: Sign and Fill come right after Move', order[:3] == ['hand', 'sign', 'fill'], str(order))
            check(f'{name}: no tool was lost', set(order) == set('hand sign fill select copy highlight pen note text edittext image whiteout redact boxes'.split()))
            check(f'{name}: no Save button before a file opens', not g.is_visible('#btnSave'))
            try:
                opened(g, 'form.pdf')
                check(f'{name}: Save button shows at the top', g.is_visible('#topbar #btnSave') and g.inner_text('#btnSave').strip().lower() == 'save')
                w = g.locator('#docName').bounding_box()['width']
                check(f'{name}: top bar still fits', g.evaluate("() => { const t = document.querySelector('#topbar'); return t.scrollWidth <= t.clientWidth; }") and w >= 60, f'{w:.0f}px for the name')
                if name == 'phone':
                    t = g.locator('.tool[data-tool="fill"]').bounding_box()
                    check('phone: Sign and Fill show without sliding', t['x'] + t['width'] <= 360 - 44)
                if SHOTS: g.screenshot(path=f'{SHOTS}/{name}-form.png')

                tap(g, 1, 200, 62)
                check(f'{name}: tapping a box opens typing with the old answer in it', g.input_value('.field-input') == 'Old Name')
                check(f'{name}: typing starts right away, in big enough letters', g.evaluate("() => document.activeElement.matches('.field-input') && parseFloat(getComputedStyle(document.activeElement).fontSize) >= 16"))
                if SHOTS: g.screenshot(path=f'{SHOTS}/{name}-typing.png')
                box = g.locator('.field-input').bounding_box()
                check(f'{name}: typing box is on the screen', box['x'] >= 0 and box['x'] + box['width'] <= opts['viewport']['width'])
                g.fill('.field-input', 'Raven Ashley'); g.keyboard.press('Enter'); g.wait_for_timeout(200)
                check(f'{name}: Enter goes to the next box', g.evaluate("() => document.activeElement.tagName") == 'TEXTAREA')
                g.keyboard.type('First line'); g.keyboard.press('Enter'); g.keyboard.type('Second line')
                g.keyboard.press('Tab'); g.keyboard.press('Escape'); tap(g, 1, 157, 203)
                check(f'{name}: answers show on the page', 'Raven Ashley' in shown(g) and 'First lineSecond line' in shown(g), shown(g))
                n = g.locator('.field-value').nth(1).bounding_box(); m = g.locator('.field-box').nth(1).bounding_box()
                check(f'{name}: a long answer shrinks to stay in its box', n['y'] >= m['y'] - 1 and n['y'] + n['height'] <= m['y'] + m['height'] + 2, f'{n} {m}')
                tap(g, 1, 257, 243)
                tap(g, 1, 200, 282); g.click('#sheet >> text=Texas'); g.wait_for_timeout(200)
                tap(g, 1, 180, 332); g.keyboard.type('123456')
                check(f'{name}: a box with a length limit keeps it', g.input_value('.field-input') == '1234')
                g.keyboard.press('Escape'); check(f'{name}: Escape leaves the box alone', '1234' not in shown(g) and not g.locator('.field-input').count())
                tap(g, 1, 180, 372); check(f'{name}: a locked box stays locked', not g.locator('.field-input').count())
                if SHOTS: g.screenshot(path=f'{SHOTS}/{name}-filled.png')
                tap(g, 1, 180, 332); g.keyboard.type('77')          # Save is tapped while still typing
                v = values(saved(g, name + '.pdf'))
                check(f'{name}: every answer is in the saved PDF', v.get('person.name') == 'Raven Ashley' and 'Second line' in str(v.get('notes')) and v.get('state') in ('Texas', ['Texas']) and v.get('code') == '77', str(v))
                check(f'{name}: check mark and round button are saved', v.get('agree') not in (None, '/Off') and v.get('size') not in (None, '/Off'), f"{v.get('agree')} {v.get('size')}")
                rd = PdfReader(os.path.join(TMP, name + '.pdf'))
                wid = lambda pg, n: [a.get_object() for a in rd.pages[pg]['/Annots'] if (a.get_object().get('/T') or a.get_object()['/Parent'].get_object().get('/T')) == n]
                check(f'{name}: the right round button is picked', [w['/AS'] != '/Off' for w in wid(0, 'size')] == [False, True])
                check(f'{name}: the answer is drawn on both pages that share it', all(b'Raven' in w['/AP']['/N'].get_object().get_data() or b'526176656E' in w['/AP']['/N'].get_object().get_data() for w in wid(0, 'name') + wid(1, 'name')))

                g.evaluate("() => { const c = document.createElement('canvas'); c.width = 200; c.height = 100; localStorage.setItem('signature', JSON.stringify({ dataUrl: c.toDataURL(), w: 200, h: 100 })); }")
                tap(g, 1, 250, 442); g.click('#sheet #use'); g.wait_for_timeout(200)
                im = g.locator('svg image').evaluate("e => ['x', 'y', 'width', 'height'].map(k => +e.getAttribute(k))")
                check(f'{name}: tapping a signature box signs inside it', im[0] >= 149 and im[1] >= 421 and im[0] + im[2] <= 351 and im[1] + im[3] <= 463, str(im))
                before = shown(g); tap(g, 1, 200, 62); g.fill('.field-input', 'Mistake'); g.keyboard.press('Tab'); g.wait_for_timeout(200); g.keyboard.press('Escape')
                g.click('#btnUndo'); g.wait_for_timeout(200)
                check(f'{name}: Undo takes back an answer', shown(g) == before, shown(g))

                g.locator('.page').nth(1).scroll_into_view_if_needed(); g.wait_for_timeout(500)
                check(f'{name}: the turned page shows the same answer', 'Raven Ashley' in g.locator('.page').nth(1).locator('svg').text_content())
                n = g.locator('.page').nth(1).locator('.field-value').bounding_box(); check(f'{name}: and it lies the same way as the box', n['height'] > n['width'], str(n))
                tap(g, 2, 730, 250)      # page 2 is turned a quarter, so the box is on its side
                check(f'{name}: boxes work on a turned page', g.locator('.field-input').count() and g.input_value('.field-input') == 'Raven Ashley')
                g.keyboard.press('Escape')

                g.evaluate("document.querySelector('#viewer').scrollTop = 0"); g.click('#btnMenu'); g.click('#menu [data-act="forms"]'); g.wait_for_selector('#sheet input[type=text]')
                check(f'{name}: the full list still works and has the answers typed on the page', g.locator('#sheet input[type=text]').first.input_value() == 'Raven Ashley')
                g.locator('#sheet input[type=text]').first.fill('From List'); g.click('#sheet #ok'); g.wait_for_timeout(900)
                v = values(saved(g, name + '2.pdf')); check(f'{name}: the full list wins over older answers', v.get('person.name') == 'From List' and v.get('code') == '77', str(v))
                n = g.locator('#btnUndo').is_enabled()
                if n: g.click('#btnUndo')
                v = values(saved(g, name + '3.pdf')); check(f'{name}: Undo takes the whole list back', v.get('person.name') == 'Raven Ashley' and v.get('code') == '77', str(v))
                g.wait_for_timeout(700); g.evaluate("document.querySelector('[data-act=redo].row, #btnRedo').click()"); g.wait_for_timeout(1200); v = values(saved(g, name + '3b.pdf')); check(f'{name}: Redo puts it back', v.get('person.name') == 'From List', str(v))

                g.wait_for_timeout(300); tap(g, 1, 200, 62); g.fill('.field-input', 'Анна Иванова'); g.keyboard.press('Tab'); g.keyboard.press('Escape')
                v = values(saved(g, name + '4.pdf')); check(f'{name}: Russian answers save', v.get('person.name') == 'Анна Иванова', str(v))
                tap(g, 1, 200, 62); g.fill('.field-input', '山田 😀'); g.keyboard.press('Tab'); g.keyboard.press('Escape')
                v = values(saved(g, name + '5.pdf')); check(f'{name}: Japanese answers save', v.get('person.name') == '山田 😀', str(v))
                rd = PdfReader(os.path.join(TMP, name + '5.pdf'))
                check(f'{name}: and show in any PDF reader', all('/Im' in w['/AP']['/N']['/Resources'].get('/XObject', {}) for w in wid(0, 'name') + wid(1, 'name')))

                for word, what in (('word', 'long'), ('слово', 'long Russian')):
                    tap(g, 1, 200, 125); g.fill('.field-input', ' '.join([word] * 60)); g.keyboard.press('Tab'); g.keyboard.press('Escape')
                    path = saved(g, name + '6.pdf'); rd = PdfReader(path); ys = [float(y) for y in re.findall(rb'([-\d.]+) Tm', wid(0, 'notes')[0]['/AP']['/N'].get_object().get_data())]
                    check(f'{name}: a {what} answer is not cut off in the saved file', len(ys) > 2 and min(ys) > 0, str(ys[-3:]))
                g.click('.tool[data-tool="highlight"]'); tap(g, 1, 200, 62)
                check(f'{name}: other tools do not open boxes', not g.locator('.field-input').count())
                g.click('.tool[data-tool="fill"]'); g.wait_for_timeout(300)
                check(f'{name}: Fill says what to do', 'box' in g.inner_text('#toast'), g.inner_text('#toast'))
                tap(g, 1, 200, 62); check(f'{name}: Fill opens boxes too', g.locator('.field-input').count() == 1); g.keyboard.press('Escape')
                g.click('.tool[data-tool="fill"]'); g.wait_for_selector('#sheet #cancel'); check(f'{name}: Fill tapped again shows the full list', 'Fill form' in g.inner_text('#sheet')); g.click('#sheet #cancel')
            except Exception as e: check(f'{name}: form steps run', False, str(e)[:300])
            check(f'{name}: no errors', not errs, str(errs)); c.close()

            # a PDF without form boxes: Fill lets you type anywhere
            c = b.new_context(accept_downloads=True, **opts); g = c.new_page(); g.set_default_timeout(5000)
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300)
            try:
                opened(g, 'new.pdf'); g.click('.tool[data-tool="fill"]'); g.wait_for_timeout(200)
                check(f'{name}: Fill explains a PDF with no boxes', 'no form boxes' in g.inner_text('#sheet').lower(), g.inner_text('#sheet')); g.click('#sheet #typeAny')
                tap(g, 1, 200, 300); check(f'{name}: then a tap types anywhere', g.is_visible('#sheet #t')); g.click('#sheet #cancel')
                g.on('dialog', lambda d: d.accept()); g.click('#btnMenu'); g.click('#menu [data-act="closepdf"]'); g.wait_for_timeout(300)
                check(f'{name}: Save goes away when the PDF closes', not g.is_visible('#btnSave'))
            except Exception as e: check(f'{name}: no-box steps run', False, str(e)[:300])
            c.close()

        # moving pages or combining files keeps the form boxes working
        c = b.new_context(accept_downloads=True, viewport={'width': 1280, 'height': 800}); g = c.new_page(); g.set_default_timeout(6000); g.on('dialog', lambda d: d.accept())
        g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300)
        try:
            opened(g, 'form.pdf'); tap(g, 1, 200, 62); g.fill('.field-input', 'Before Move')
            g.click('#btnMenu'); g.click('#menu [data-act="organize"]'); g.locator('.org-card').first.click(); g.click('[data-o="dup"]'); g.wait_for_timeout(200); g.click('#sheet #apply'); g.wait_for_selector('.page canvas'); g.wait_for_timeout(1500)
            check('organize: earlier answers stay', len(PdfReader(saved(g, 'org.pdf')).pages) == 3 and values(os.path.join(TMP, 'org.pdf')).get('person.name') == 'Before Move')
            g.evaluate("document.querySelector('#viewer').scrollTop = 0"); g.wait_for_timeout(300); tap(g, 1, 200, 62); g.fill('.field-input', 'After Move')
            v = values(saved(g, 'org2.pdf')); check('organize: answers typed afterwards are saved', v.get('person.name') == 'After Move', str(v))
            check('organize: a copied page has its own answers', any('Before Move' == x for k, x in v.items() if k != 'person.name'), str(v))
            g.click('#btnMenu'); g.click('#menu [data-act="combine"]')
            with g.expect_file_chooser() as fc: g.click('#sheet #add')
            fc.value.set_files(os.path.join(FX, 'form.pdf')); g.wait_for_timeout(400); g.locator('#sheet .actions .primary').click(); g.wait_for_timeout(2500)
            tap(g, 1, 200, 62); g.fill('.field-input', 'After Join')
            v = values(saved(g, 'join.pdf')); check('combine: boxes from both files work and stay apart', v.get('person.name') == 'After Join' and 'Old Name' in v.values(), str(v))

            # tabs: one click switches, even while typing
            check('two tabs are open', g.locator('.tab').count() == 2)
            tap(g, 1, 200, 62); g.fill('.field-input', 'Tab Typing'); g.locator('.tab').first.click(); g.wait_for_timeout(1200)
            check('one click changes tabs while typing', 'on' in g.locator('.tab').first.get_attribute('class').split())
        except Exception as e: check('organize and combine steps run', False, str(e)[:300])
        c.close()

        c = b.new_context(accept_downloads=True, viewport={'width': 1280, 'height': 800}); g = c.new_page(); g.set_default_timeout(6000)
        g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300)
        try:
            opened(g, 'choice.pdf'); tap(g, 1, 300, 122); g.click('#sheet >> text=Texas'); tap(g, 1, 300, 62); g.fill('.field-input', 'word ' * 120)
            path = saved(g, 'choice.pdf'); v = values(path); check("a list saves the PDF's own value", v.get('state') in ('TX', ['TX']), str(v.get('state')))
            ap = [a.get_object() for a in PdfReader(path).pages[0]['/Annots']][0]['/AP']['/N'].get_object().get_data()
            check('very long answers never get too small to read', float(re.search(rb'([\d.]+) Tf', ap)[1]) >= 5, str(re.search(rb'([\d.]+) Tf', ap)[1]))
            g.click('#btnMenu'); g.click('#menu [data-act="forms"]'); g.wait_for_selector('#sheet select')
            check('the full list shows the picked choice', g.locator('#sheet select').input_value() == 'Texas')
            g.click('#sheet #ok'); g.wait_for_timeout(900); v = values(saved(g, 'choice2.pdf')); check("and keeps the PDF's own value", v.get('state') in ('TX', ['TX']), str(v.get('state')))
        except Exception as e: check('choice steps run', False, str(e)[:300])
        c.close()

        # nothing in the top bar may sit on top of anything else
        for w in (320, 360, 412, 600, 700, 1280):
            for touch in (True, False):
                c = b.new_context(viewport={'width': w, 'height': 700}, has_touch=touch, is_mobile=touch); g = c.new_page(); g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(200); opened(g, 'form.pdf')
                bad = g.evaluate('''() => { const r = [...document.querySelectorAll('#topbar button, #pageNum')].filter(e => e.offsetWidth).map(e => [e.id, e.getBoundingClientRect(), e]);
                  return r.flatMap(([a, p], i) => r.slice(i + 1).filter(([, q]) => p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1).map(([n]) => a + ' on ' + n)).concat(r.filter(([, p]) => p.right > innerWidth + 1).map(([a]) => a + ' off screen'), r.filter(([a, , e]) => a === 'pageNum' && e.scrollWidth > e.clientWidth + 1).map(() => 'counter cut')); }''')
                check(f'top bar has no overlaps at {w}px{" touch" if touch else ""}', not bad, str(bad)); c.close()

        # an answer under a black box must not survive in the saved file
        c = b.new_context(accept_downloads=True, viewport={'width': 1280, 'height': 800}); g = c.new_page(); g.set_default_timeout(5000)
        g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300)
        try:
            opened(g, 'form.pdf'); tap(g, 1, 180, 332); g.keyboard.type('QZXJ')
            g.click('.tool[data-tool="redact"]'); s = g.locator('.page').first.bounding_box(); k = s['width'] / 612
            g.mouse.move(s['x'] + 140 * k, s['y'] + 318 * k); g.mouse.down(); g.mouse.move(s['x'] + 230 * k, s['y'] + 348 * k); g.mouse.up()
            path = saved(g, 'black.pdf'); subprocess.run(['qpdf', '--qdf', '--object-streams=disable', path, path + '.q'], capture_output=True)
            check('the black box was drawn', g.locator('svg [data-id][fill="#000"]').count() == 1)
            raw = open(path + '.q' if os.path.exists(path + '.q') else path, 'rb').read()
            check('a blacked-out answer is gone from the file', not [v for v in (b'QZXJ', 'QZXJ'.encode('utf-16-be'), b'515A584A', b'0051005A0058004A') if v in raw])
        except Exception as e: check('black box steps run', False, str(e)[:300])
        c.close(); b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
