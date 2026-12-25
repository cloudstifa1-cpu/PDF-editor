"""Find a word, bookmarks, tapping links, copying text, printing. Run from the repo root:  python3 tests/test_read.py"""
import io, logging, os, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter
from pypdf.annotations import Link
from pypdf.generic import Fit
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8811; TMP = tempfile.mkdtemp()
fails = []; logging.getLogger('pypdf').setLevel(logging.CRITICAL)
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:500] if not ok else '')
    if not ok: fails.append(n)
def page_pdf(pages):
    objs = [b'<</Type/Catalog/Pages 2 0 R>>', None, b'<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>']; kids = []
    for pg in pages:
        body = b'BT /F1 14 Tf ' + b' '.join(b'1 0 0 1 72 %d Tm (%s) Tj' % (700 - i * 30, t.encode()) for i, t in enumerate(pg)) + b' ET'; objs.append(b'<</Length %d>>stream\n%s\nendstream' % (len(body), body)); objs.append(b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents %d 0 R/Resources<</Font<</F1 3 0 R>>>>>>' % len(objs)); kids.append(b'%d 0 R' % len(objs))
    objs[1] = b'<</Type/Pages/Kids[%s]/Count %d>>' % (b' '.join(kids), len(kids)); pdf, at = b'%PDF-1.4\n', []
    for i, o in enumerate(objs): at.append(len(pdf)); pdf += b'%d 0 obj\n%s\nendobj\n' % (i + 1, o)
    x = len(pdf); return pdf + b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1) + b''.join(b'%010d 00000 n \n' % a for a in at) + b'trailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF' % (len(objs) + 1, x)
w = PdfWriter(); w.append(PdfReader(io.BytesIO(page_pdf([['The garden gate', 'A Garden and a garden wall'], ['Nothing here', 'Private line'], ['Last garden page']]))))
top = w.add_outline_item('Part one', 0); w.add_outline_item('Inside part', 1, parent=top); w.add_outline_item('The end', 2, fit=Fit.xyz(0, 700, 0))
w.add_annotation(0, Link(rect=(72, 600, 200, 620), url='https://example.test/page?a=1')); w.add_annotation(0, Link(rect=(72, 560, 200, 580), target_page_index=2)); w.add_annotation(0, Link(rect=(72, 520, 200, 540), url='javascript:alert(1)'))
w.write(TMP + '/read.pdf'); open(TMP + '/long.pdf', 'wb').write(page_pdf([[f'Page {i} text', 'needle' if i == 280 else 'hay'] for i in range(1, 301)]))

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        for name, opts in {'phone': dict(viewport={'width': 360, 'height': 760}, has_touch=True, is_mobile=True), 'desktop': dict(viewport={'width': 1280, 'height': 800})}.items():
            c = b.new_context(permissions=['clipboard-read', 'clipboard-write'], accept_downloads=True, **opts); g = c.new_page(); g.set_default_timeout(8000); errs = []; g.on('pageerror', lambda e: errs.append(str(e)))
            g.add_init_script("window.printed = 0; window.print = () => { window.printed++; window.shot = [...document.querySelectorAll('#printBox img')].map(i => [i.naturalWidth, i.naturalHeight, i.complete]); }")
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(400)
            def act(a): g.click('#btnMenu'); g.click(f'#menu [data-act="{a}"]')
            def top_page(): return g.evaluate("async () => { await new Promise(r => setTimeout(r, 200)); const v = document.querySelector('#viewer').getBoundingClientRect(); const el = document.querySelector('#viewer'); if (el.scrollTop + el.clientHeight > el.scrollHeight - 5) return document.querySelectorAll('.page').length; return [...document.querySelectorAll('.page')].findIndex(e => e.getBoundingClientRect().bottom > v.top + 40) + 1; }")
            def tap(x, y): b_ = g.locator('.page').first.bounding_box(); k = b_['width'] / 612; g.mouse.click(b_['x'] + x * k, b_['y'] + y * k); g.wait_for_timeout(250)
            try:
                g.set_input_files('#filePdf', TMP + '/read.pdf'); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500)
                act('find'); g.fill('#findText', 'garden'); g.wait_for_timeout(700)
                check(f'{name}: Find counts every place', g.inner_text('#findCount') == '1 of 4', g.inner_text('#findCount')); check(f'{name}: and marks them on the page', g.locator('.found').count() >= 4 and g.locator('.found.now').count() == 1, g.locator('.found').count())
                a = g.locator('.found.now').bounding_box(); pg = g.locator('.page').first.bounding_box(); k = pg['width'] / 612; check(f'{name}: the mark sits on the word', abs((a['x'] - pg['x']) / k - 99) < 8 and abs((a['y'] - pg['y']) / k - 80) < 14, ((a['x'] - pg['x']) / k, (a['y'] - pg['y']) / k))
                for _ in range(3): g.keyboard.press('Enter')
                g.wait_for_timeout(200); check(f'{name}: Enter goes to the next one and scrolls there', g.inner_text('#findCount') == '4 of 4' and g.locator('.found.now').is_visible()); g.click('#findNext'); check(f'{name}: and around to the first', g.inner_text('#findCount') == '1 of 4')
                g.fill('#findText', 'zebra'); g.wait_for_timeout(600); check(f'{name}: says when there is none', g.inner_text('#findCount') == 'None')
                check(f'{name}: the find bar fits', g.evaluate("() => { const f = document.querySelector('#findBar'); return f.scrollWidth <= f.clientWidth; }")); g.click('#findClose'); check(f'{name}: Done clears it', not g.locator('.found').count() and not g.locator('#findBar').is_visible())
                if name == 'desktop': g.keyboard.press('Control+f'); check('Ctrl+F opens it', g.locator('#findBar').is_visible()); g.keyboard.press('Escape'); check('Esc closes it', not g.locator('#findBar').is_visible())

                act('bookmarks'); g.wait_for_selector('#sheet .mark'); t = g.eval_on_selector_all('#sheet .mark', 'e => e.map(x => x.textContent)'); check(f'{name}: bookmarks list', t == ['Part one', 'Inside part', 'The end'], t); g.click('#sheet >> text=The end'); check(f'{name}: tapping one goes there', top_page() == 3, top_page())
                g.evaluate("document.querySelector('#viewer').scrollTop = 0"); g.wait_for_timeout(300); tap(100, 222); check(f'{name}: a link inside the file goes to its page', top_page() == 3, top_page())
                g.evaluate("document.querySelector('#viewer').scrollTop = 0"); g.wait_for_timeout(300); tap(100, 182); check(f'{name}: a web link shows its address first', 'https://example.test/page?a=1' in g.inner_text('#sheet') and g.get_attribute('#goLink', 'rel') == 'noopener noreferrer'); g.click('#sheet #cancel')
                tap(100, 262); check(f'{name}: script links are blocked', not g.locator('#goLink').is_visible())
                g.click('.tool[data-tool="highlight"]'); tap(100, 182); check(f'{name}: links stay quiet while marking', not g.locator('#goLink').is_visible())

                g.evaluate("async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'redact', page: 1, x: 70, y: 78, w: 120, h: 18 }]); }"); g.click('.tool[data-tool="copy"]'); g.wait_for_selector('.words span'); s = g.inner_text('.words >> nth=0')
                check(f'{name}: Copy lays real words over the page, not blacked-out ones', 'garden wall' in s and 'gate' not in s, s)
                r = g.evaluate("() => { const s = [...document.querySelectorAll('.words span')].find(s => s.textContent.includes('wall')).getBoundingClientRect(), p = document.querySelector('.page').getBoundingClientRect(), k = p.width / 612; return [(s.left - p.left) / k, (s.top - p.top) / k, s.width / k]; }"); check(f'{name}: the words sit on their letters', abs(r[0] - 72) < 2 and abs(r[1] - 111) < 6 and 140 < r[2] < 160, r)
                g.evaluate("() => { const s = [...document.querySelectorAll('.words span')].find(s => s.textContent.includes('wall')).firstChild, r = document.createRange(); r.setStart(s, 2); r.setEnd(s, 8); const q = getSelection(); q.removeAllRanges(); q.addRange(r); }"); g.wait_for_selector('#copyPill:not([hidden])'); g.click('#copyPill'); g.wait_for_timeout(200)
                check(f'{name}: the picked words are copied', g.evaluate('navigator.clipboard.readText()') == 'Garden', g.evaluate('navigator.clipboard.readText()'))
                g.evaluate("document.querySelector('#viewer').scrollTop = 0"); g.wait_for_timeout(300); g.click('.tool[data-tool="copy"]'); g.wait_for_timeout(500); t = g.evaluate('navigator.clipboard.readText()'); check(f'{name}: Copy twice takes the whole page', 'garden wall' in t and 'gate' not in t, t)
                g.click('.tool[data-tool="hand"]'); check(f'{name}: the layer goes away', not g.locator('.words').count())

                act('print'); g.fill('#prPages', '9'); g.click('#sheet #go'); check(f'{name}: wrong page numbers are caught', g.evaluate('window.printed') == 0 and '1 to 3' in g.inner_text('#toast')); g.fill('#prPages', '1, 3'); g.click('#sheet #go'); g.wait_for_function('window.printed === 1'); sh = g.evaluate('window.shot')
                check(f'{name}: Print sends one sharp sheet per page', len(sh) == 2 and all(x[0] > 1500 and x[2] for x in sh), sh)
                if name == 'desktop':
                    g.emulate_media(media='print'); g.wait_for_timeout(200); out = TMP + '/print.pdf'; g.pdf(path=out, prefer_css_page_size=True, print_background=True); r = PdfReader(out); check('printing gives only the pages, none of the buttons', len(r.pages) == 2 and 'Menu' not in ''.join(x.extract_text() for x in r.pages) and abs(float(r.pages[0].mediabox.width) - 612) < 2, (len(r.pages), r.pages[0].mediabox)); g.emulate_media(media='screen')
                    g.set_input_files('#filePdf', TMP + '/long.pdf'); g.wait_for_timeout(2500); t0 = time.time(); g.keyboard.press('Control+f'); g.fill('#findText', 'needle'); g.wait_for_function("document.querySelector('#findCount').textContent === '1 of 1'"); check('Find is quick in a 300-page file', time.time() - t0 < 6 and top_page() in (279, 280), (time.time() - t0, top_page()))
                check(f'{name}: no page errors', not errs, errs)
            except Exception as e:
                import traceback; check(f'{name}: steps run', False, traceback.format_exc()[-600:])
            c.close()
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
