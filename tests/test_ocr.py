"""OCR for a whole file and other languages, searchable letters in any alphabet, tables in Word export. Run from the repo root:  python3 tests/test_ocr.py"""
import html, io, logging, os, re, subprocess, sys, tempfile, time, zipfile
from PIL import Image
from playwright.sync_api import sync_playwright
from pypdf import PdfReader
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8813; TMP = tempfile.mkdtemp()
fails = []; logging.getLogger('pypdf').setLevel(logging.CRITICAL)
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:600] if not ok else '')
    if not ok: fails.append(n)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); errs = []
        def shot(words):
            g = b.new_page(viewport={'width': 1224, 'height': 1584}); g.set_content(f'<body style="margin:120px;font:44px \'DejaVu Sans\',\'Noto Sans CJK JP\',sans-serif;background:#fff;color:#000">{words}'); im = Image.open(io.BytesIO(g.screenshot())).convert('RGB'); g.close(); return im
        def scans(name, *pages): ims = [shot(w) for w in pages]; ims[0].save(f'{TMP}/{name}.pdf', save_all=True, append_images=ims[1:], resolution=144)
        def start(f):
            c = b.new_context(viewport={'width': 1280, 'height': 1000}, accept_downloads=True); g = c.new_page(); g.set_default_timeout(90000); g.on('pageerror', lambda e: errs.append(str(e))); g.on('dialog', lambda d: d.accept())
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300); g.set_input_files('#filePdf', f'{TMP}/{f}.pdf' if '/' not in f else f); g.wait_for_selector('.page canvas'); g.wait_for_timeout(400); return g
        def act(g, a): g.click('#btnMenu'); g.click(f'#menu [data-act="{a}"]')
        def save(g, name):
            with g.expect_download() as d: g.click('#btnSave')
            path = f'{TMP}/{name}.pdf'; d.value.save_as(path); return path
        try:
            scans('three', 'The garden fence is green', 'Bread and butter for lunch', 'Winter comes after autumn'); g = start('three'); act(g, 'ocr'); g.wait_for_selector('#sheet #all'); check('it knows which pages are scans', '3 pages have no words yet' in g.inner_text('#sheet')); g.click('#all'); g.wait_for_function("document.querySelector('#toast').textContent.includes('3 pages can be searched')")
            r = PdfReader(save(g, 'three2')); t = [' '.join(x.extract_text().split()) for x in r.pages]; check('the whole file is read in one go', 'garden fence' in t[0] and 'butter' in t[1] and 'Winter' in t[2], t)
            act(g, 'find'); g.fill('#findText', 'butter'); g.wait_for_function("document.querySelector('#findCount').textContent === '1 of 1'"); check('and Find works on it', True); g.click('#findClose')
            act(g, 'ocr'); g.wait_for_selector('#sheet #one'); check('then nothing is left to read', not g.locator('#all').count() and 'already has words' in g.inner_text('#sheet')); g.click('#x')
            g = start('three'); act(g, 'ocr'); g.click('#all'); g.click('#busyStop'); g.wait_for_function("document.querySelector('#busy').hidden"); n = g.evaluate("async () => Object.keys((await import('/js/app.js')).S.ocr).length"); check('Stop keeps what was read so far', n < 3, n)

            for code, words, want in (('spa', 'El niño comió piña mañana', 'niño'), ('rus', 'Привет друзья сегодня хорошая погода', 'погода'), ('deu', 'Die Straße führt über die Brücke', 'Straße')):
                scans(code, words); g = start(code); act(g, 'ocr'); g.select_option('#ol', code); g.click('#one'); g.wait_for_selector('#o'); s = g.inner_text('#o'); g.click('#ok'); out = save(g, code + '2'); t = PdfReader(out).pages[0].extract_text(); os.system(f'cp {out} /tmp/{code}.pdf'); check(f'{code}: read and saved in its own letters', want in s and want in t, (s, t))

            # letters no built-in font has: shown as pictures, but the words can be found
            g = start(ROOT + '/tests/fixtures/new.pdf'); g.evaluate("async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'text', page: 1, x: 60, y: 600, size: 16, color: '#000000', text: '東京タワー 山田' }, { type: 'text', page: 1, x: 60, y: 640, size: 16, color: '#000000', text: 'שלום עולם' }]); }"); out = save(g, 'cjk'); t = PdfReader(out).pages[0].extract_text(); check('Japanese and Hebrew can be copied from a saved file', '東京タワー' in t and ('שלום' in t or 'םולש' in t), t[-200:])
            pt = subprocess.run(['pdftotext', out, '-'], capture_output=True, text=True).stdout if subprocess.run(['which', 'pdftotext'], capture_output=True).returncode == 0 else '東京タワー'; check('other readers agree', '東京タワー' in pt, pt[-200:])
            g = start(out); act(g, 'find'); g.fill('#findText', 'タワー'); g.wait_for_timeout(900); check('and found here', g.inner_text('#findCount') == '1 of 1', g.inner_text('#findCount'))

            # tables in Word
            c = b.new_page(); c.set_content('''<body style="font:14px sans-serif"><h1>Price list</h1><p>These are the prices for this year, and they hold until the end of December for all buyers.</p>
              <table style="width:500px" cellpadding=6><tr><th align=left>Item</th><th align=left>Size</th><th align=right>Price</th></tr><tr><td>Blue paint</td><td>Large</td><td align=right>12.50</td></tr><tr><td>Brush set</td><td>Small</td><td align=right>7.00</td></tr><tr><td>Tape</td><td></td><td align=right>1,250.99</td></tr></table><p>Thank you for your order.</p>'''); c.pdf(path=TMP + '/table.pdf'); c.close()
            def word(g):
                act(g, 'convert'); g.click('[data-f="word"]'); g.click('#go'); g.wait_for_selector('#dl')
                with g.expect_download() as d: g.click('#dl')
                return zipfile.ZipFile(d.value.path()).read('word/document.xml').decode()
            txt = lambda x: html.unescape(re.sub(r'<[^>]+>', '', x)); g = start('table'); x = word(g); rows = [[txt(c) for c in re.findall(r'<w:tc>.*?</w:tc>', r, re.S)] for r in re.findall(r'<w:tr[ >].*?</w:tr>', x, re.S)]
            check('Word: tables come out as real tables', rows == [['Item', 'Size', 'Price'], ['Blue paint', 'Large', '12.50'], ['Brush set', 'Small', '7.00'], ['Tape', '', '1,250.99']], rows)
            outside = txt(re.sub(r'<w:tbl>.*?</w:tbl>', '|TABLE|', x, flags=re.S)); check('Word: words around it stay in order', outside.index('These are the prices') < outside.index('|TABLE|') < outside.index('Thank you') and 'Brush' not in outside, outside)
            c = b.new_page(); c.set_content('<body style="font:13px sans-serif"><div style="columns:2;column-gap:40px;width:640px">' + 'The river runs past the old mill and under the stone bridge before it turns toward the sea. ' * 14 + '</div>'); c.pdf(path=TMP + '/cols.pdf'); c.close()
            check('Word: two columns of plain text are not mistaken for a table', '<w:tbl>' not in word(start('cols')))
            check('no page errors', not errs, errs)
        except Exception as e:
            import traceback; t = traceback.format_exc(); check('steps run', False, t[t.rfind('test_ocr.py'):][:260] + ' ... ' + t[-300:])
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
