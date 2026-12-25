"""Edit text keeps the look; saved highlights, drawings and comments can be changed later. Run from the repo root:  python3 tests/test_marks.py"""
import io, logging, os, re, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, FloatObject, NameObject, TextStringObject
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8812; TMP = tempfile.mkdtemp()
fails = []; logging.getLogger('pypdf').setLevel(logging.CRITICAL)
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:500] if not ok else '')
    if not ok: fails.append(n)
def raw_pdf(body, fonts):
    objs = [b'<</Type/Catalog/Pages 2 0 R>>', b'<</Type/Pages/Kids[3 0 R]/Count 1>>', b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<<%s>>>>>>' % b''.join(b'/F%d %d 0 R' % (i + 1, i + 5) for i in range(len(fonts))), b'<</Length %d>>stream\n%s\nendstream' % (len(body), body)] + [b'<</Type/Font/Subtype/Type1/BaseFont/%s/Encoding/WinAnsiEncoding>>' % f for f in fonts]
    pdf, at = b'%PDF-1.4\n', []
    for i, o in enumerate(objs): at.append(len(pdf)); pdf += b'%d 0 obj\n%s\nendobj\n' % (i + 1, o)
    x = len(pdf); return pdf + b'xref\n0 %d\n0000000000 65535 f \n' % (len(objs) + 1) + b''.join(b'%010d 00000 n \n' % a for a in at) + b'trailer<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF' % (len(objs) + 1, x)
open(TMP + '/color.pdf', 'wb').write(raw_pdf(b'0 0.2 0.6 rg 50 680 400 40 re f BT 1 1 1 rg /F1 18 Tf 1 0 0 1 60 693 Tm (Invoice number) Tj 0.7 0.1 0.1 rg /F2 14 Tf 1 0 0 1 60 600 Tm (Total is due) Tj ET', [b'Helvetica-Bold', b'Times-Italic']))
an = lambda **k: DictionaryObject({NameObject('/' + a): v for a, v in k.items()}); rect = lambda *r: ArrayObject([FloatObject(v) for v in r]); T, N = TextStringObject, NameObject
w = PdfWriter(); w.append(PdfReader(io.BytesIO(raw_pdf(b'BT /F1 14 Tf 72 700 Td (Some words to mark) Tj ET', [b'Helvetica']))))
note = w._add_object(an(Type=N('/Annot'), Subtype=N('/Text'), Rect=rect(300, 700, 320, 720), Contents=T('Please check this'), T=T('Boss'), C=rect(1, .8, 0), F=FloatObject(4)))
w.pages[0][N('/Annots')] = ArrayObject([note, w._add_object(an(Type=N('/Annot'), Subtype=N('/Text'), Rect=rect(300, 700, 320, 720), Contents=T('Will do'), T=T('Me'), IRT=note)), w._add_object(an(Type=N('/Annot'), Subtype=N('/Popup'), Rect=rect(330, 600, 430, 700), Parent=note)),
    w._add_object(an(Type=N('/Annot'), Subtype=N('/Highlight'), Rect=rect(72, 696, 200, 714), QuadPoints=rect(72, 714, 200, 714, 72, 696, 200, 696), C=rect(0, 1, 0)))]); w.write(TMP + '/boss.pdf')

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); errs = []
        def start(f):
            c = b.new_context(viewport={'width': 1280, 'height': 1300}, accept_downloads=True); g = c.new_page(); g.set_default_timeout(8000); g.on('pageerror', lambda e: errs.append(str(e))); g.on('dialog', lambda d: d.accept())
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300); g.set_input_files('#filePdf', f if f.startswith('/') else TMP + '/' + f); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500); return g
        def save(g, name):
            with g.expect_download() as d: g.click('#btnSave')
            path = f'{TMP}/{name}.pdf'; d.value.save_as(path); return path
        def at(g, x, y): o = g.locator('.page').first.bounding_box(); k = o['width'] / 612; return o['x'] + x * k, o['y'] + y * k
        def tap(g, x, y): g.mouse.click(*at(g, x, y)); g.wait_for_timeout(350)
        def drag(g, *pts): g.mouse.move(*at(g, *pts[0])); g.mouse.down(); [g.mouse.move(*at(g, *q)) for q in pts[1:]]; g.mouse.up(); g.wait_for_timeout(200)
        def dots(g, x, y, w, h):   # colors on the page picture: [red, green, blue] averages of the strongest dots
            return g.evaluate("""([x, y, w, h]) => { const c = document.querySelector('.page canvas'), k = c.width / 612, d = c.getContext('2d').getImageData(x * k, y * k, w * k, h * k).data, m = {}; for (let i = 0; i < d.length; i += 4) { const q = [d[i] >> 5, d[i + 1] >> 5, d[i + 2] >> 5].join(); m[q] = (m[q] || 0) + 1; } return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 3).map(e => e[0]); }""", [x, y, w, h])
        try:
            g = start('color.pdf'); g.click('.tool[data-tool="edittext"]'); tap(g, 100, 94); g.wait_for_selector('#sheet #t')
            check('Edit text knows the text is bold', g.is_checked('#sheet #tb') and not g.is_checked('#sheet #ti')); on = g.get_attribute('#sheet .swatch.on', 'data-color'); check('and white', on == '#ffffff', on)
            g.fill('#sheet #t', 'Bill number'); g.click('#sheet #ok'); g.wait_for_timeout(200); check('the cover on the screen has the bar\'s blue', g.evaluate("() => document.querySelector('svg.overlay rect.ann').getAttribute('fill')") in ('#003399', '#013399', '#003398'), g.evaluate("() => document.querySelector('svg.overlay rect.ann').getAttribute('fill')"))
            tap(g, 100, 188); g.wait_for_selector('#sheet #t'); check('and slanted book letters in red', g.is_checked('#sheet #ti') and g.input_value('#sheet #tf') == 'serif' and g.evaluate("() => /^#b[0-9a-f]1[0-9a-f]1/.test(document.querySelector('#sheet .swatch.on').dataset.color)"), g.get_attribute('#sheet .swatch.on', 'data-color')); g.fill('#sheet #t', 'Total was paid'); g.click('#sheet #ok')
            out = save(g, 'color2'); r = PdfReader(out); t = r.pages[0].extract_text(); check('saved: new words in, old words out', 'Bill number' in t and 'Total was paid' in t and 'Invoice' not in t and 'is due' not in t, t)
            body = r.pages[0].get_contents().get_data().decode('latin1'); fonts = {k: v.get_object()['/BaseFont'] for k, v in r.pages[0]['/Resources']['/Font'].items()}; used = [fonts.get(m) for m in re.findall(r'(/\S+) [\d.]+ Tf', body)]
            check('saved with the page\'s own fonts', '/Helvetica-Bold' in used[-2:] and '/Times-Italic' in used[-2:], used)
            g = start(out); d = dots(g, 60, 75, 120, 30); check('reopened: white on blue, no white box', d[0].split(',')[2] in '456' and d[0].split(',')[0] == '0' and '7,7,7' in d, d)

            c = b.new_page(); c.set_content('<body style="font:20px Georgia,\'DejaVu Serif\',serif"><p>Our meeting is on Monday morning at nine</p>'); c.pdf(path=TMP + '/web.pdf'); c.close()
            g = start('web.pdf'); y = g.evaluate("async () => { const { S } = await import('/js/app.js'), p = S.pages[0], i = (await p.page.getTextContent()).items.find(i => i.str.trim()); return [i.transform[4] + 10, p.h - i.transform[5] - 4]; }"); g.click('.tool[data-tool="edittext"]'); tap(g, *y); g.fill('#sheet #t', 'Our meeting is on morning at nine'); g.click('#sheet #ok'); out = save(g, 'web2'); r = PdfReader(out)
            fonts = [v.get_object() for v in r.pages[0]['/Resources']['/Font'].values()]; check('a file\'s built-in font is used again when it has the letters', 'Our meeting is on morning at nine' in ' '.join(r.pages[0].extract_text().split()) and 'Monday' not in r.pages[0].extract_text() and not any('Helvetica' in str(f['/BaseFont']) or 'Times' in str(f['/BaseFont']) for f in fonts if str(f['/BaseFont'])[1:] in ('Times-Roman',)), (r.pages[0].extract_text(), [f['/BaseFont'] for f in fonts]))
            g = start('web.pdf'); g.click('.tool[data-tool="edittext"]'); tap(g, *y); g.fill('#sheet #t', 'Quick Zebra WALTZ'); g.click('#sheet #ok'); check('and a look-alike when a letter is missing', 'Quick Zebra WALTZ' in PdfReader(save(g, 'web3')).pages[0].extract_text())

            # highlight and draw, save, reopen, change
            g = start('color.pdf'); g.click('.tool[data-tool="highlight"]'); drag(g, (300, 300), (400, 330)); g.click('.tool[data-tool="pen"]'); drag(g, (300, 400), (350, 450), (400, 400)); out = save(g, 'hl'); r = PdfReader(out); kinds = [a.get_object()['/Subtype'] for a in r.pages[0]['/Annots']]; check('highlights and drawings are saved as real comments', sorted(kinds) == ['/Highlight', '/Ink'] and all('/AP' in a.get_object() for a in r.pages[0]['/Annots']), kinds)
            g = start(out); d0 = dots(g, 310, 305, 80, 20); check('reopened: they show', d0[0].split(',')[2] < '6', d0); g.click('.tool[data-tool="select"]'); drag(g, (350, 315), (350, 515)); g.wait_for_timeout(500)
            check('a saved highlight can be moved', g.locator('svg .ann').count() == 1 and dots(g, 310, 305, 80, 20)[0] == '7,7,7', dots(g, 310, 305, 80, 20)); g.click('#btnUndo'); g.click('#btnUndo'); g.wait_for_timeout(500); check('Undo puts it back', dots(g, 310, 305, 80, 20) == d0 and not g.locator('svg .ann').count(), dots(g, 310, 305, 80, 20))
            tap(g, 350, 450); g.wait_for_selector('#sheet #del'); g.click('#sheet #del'); g.wait_for_timeout(400); out = save(g, 'hl2'); kinds = [a.get_object()['/Subtype'] for a in PdfReader(out).pages[0]['/Annots']]; check('a saved drawing can be deleted', kinds == ['/Highlight'], kinds)

            # comments made by someone else
            g = start('boss.pdf'); tap(g, 310, 82); s = g.inner_text('#sheet'); check('someone\'s comment can be read, with its replies', 'Boss' in s and g.input_value('#sheet #t') == 'Please check this' and 'Will do' in s, s); g.fill('#sheet #t', 'Checked it'); g.click('#sheet #ok')
            g.click('#btnMenu'); g.click('#menu [data-act="comments"]'); g.wait_for_selector('#sheet [data-c]'); s = g.inner_text('#sheet'); check('the Comments list shows it', 'Checked it' in s and 'Boss' in s and '1 reply' in s, s); g.click('#sheet #cancel')
            r = PdfReader(save(g, 'boss2')); check('changed words are saved, the writer stays', [(a.get_object().get('/Contents'), a.get_object().get('/T')) for a in r.pages[0]['/Annots']][0] == ('Checked it', 'Boss'))
            g = start('boss.pdf'); tap(g, 310, 82); g.click('#sheet #del'); g.wait_for_timeout(300); g.click('.tool[data-tool="select"]'); tap(g, 100, 88); g.click('#sheet #ok'); r = PdfReader(save(g, 'boss3')); left = [a.get_object()['/Subtype'] for a in r.pages[0]['/Annots']]; check('deleting it takes its reply and pop-up along', left == ['/Highlight'], left)
            g.click('#btnMenu'); g.click('#menu [data-act="layout"]'); g.evaluate("document.querySelector('#sheet input[name=m][value=nup]')?.click()"); g.click('#sheet #go'); g.wait_for_timeout(1500); check('Page layout still shows the highlight', any(q.split(',')[1] > q.split(',')[0] for q in dots(g, 0, 0, 612, 400)[:3]), dots(g, 0, 0, 612, 400))
            check('no page errors', not errs, errs)
        except Exception as e:
            import traceback; check('steps run', False, (lambda t: t[t.rfind('test_marks.py'):][:260] + ' ... ' + t[-300:])(traceback.format_exc()))
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
