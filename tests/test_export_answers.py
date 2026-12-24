"""Form answers, typed text and changed words reach Word, Excel and PowerPoint. Run from the repo root:  python3 tests/test_export_answers.py"""
import html, os, re, subprocess, sys, time, zipfile
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8805
fails = []
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, info if not ok else '')
    if not ok: fails.append(n)
def export(g, kind):
    g.click('#btnMenu'); g.click('#menu [data-act="convert"]'); g.click(f'[data-f="{kind}"]'); g.click('#go'); g.wait_for_selector('#dl', timeout=90000)
    with g.expect_download() as d: g.click('#dl')
    z = zipfile.ZipFile(d.value.path()); g.evaluate("() => document.querySelector('#sheet #dl') && document.querySelector('#sheet .actions .btn:not(#dl)')?.click()"); g.wait_for_timeout(300); return z
def word(z):
    x = z.read('word/document.xml').decode(); return [t for t in (html.unescape(re.sub(r'<[^>]+>', '', p)).strip() for p in re.findall(r'<w:p[ >].*?</w:p>', x, re.S)) if t]
def cells(z):
    sh = [html.unescape(re.sub(r'<[^>]+>', '', s)) for s in re.findall(r'<si>.*?</si>', z.read('xl/sharedStrings.xml').decode(), re.S)] if 'xl/sharedStrings.xml' in z.namelist() else []
    rows = []
    for r in re.findall(r'<row .*?</row>', z.read('xl/worksheets/sheet1.xml').decode(), re.S):
        rows.append([sh[int(v)] if 't="s"' in a else html.unescape(re.sub(r'<[^>]+>', '', v)) for a, v in re.findall(r'<c ([^>]*)>.*?<(?:v|t)[^>]*>(.*?)</(?:v|t)>', r, re.S)])
    return rows
def spot(g, x, y):
    b = g.locator('.page').first.bounding_box(); k = b['width'] / 612; return b['x'] + x * k, b['y'] + y * k
def fill(g, x, y, t): g.mouse.click(*spot(g, x, y)); g.fill('.field-input', t); g.locator('.field-input').blur(); g.wait_for_timeout(100)

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        def start(f):
            c = b.new_context(viewport={'width': 1280, 'height': 1500}, accept_downloads=True); g = c.new_page(); g.set_default_timeout(8000); g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300)
            g.set_input_files('#filePdf', os.path.join(ROOT, 'tests/fixtures', f)); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500); return g
        try:
            g = start('form.pdf'); fill(g, 250, 62, 'Raven Ashley'); fill(g, 250, 130, 'First note\nSecond note'); g.mouse.click(*spot(g, 157, 203)); g.mouse.click(*spot(g, 257, 243))
            g.mouse.click(*spot(g, 200, 282)); g.click('#sheet >> text=Texas'); g.wait_for_timeout(200)
            w = word(export(g, 'word')); s = str(w)
            check('Word: the answer sits right after its label', 'Full name Raven Ashley' in w, s)
            check('Word: every line of a long answer comes along', 'First note' in s and 'Second note' in s and 'First noteSecond' not in s, s)
            check('Word: check marks', 'I agree ☑' in w, s)
            check('Word: picked and not picked choices', '○ Small' in s and '◉ Large' in s, s)
            check('Word: lists', 'State Texas' in w, s)
            check('Word: answers already in the file', 'Office use Staff' in w, s)
            check('Word: page 2 gets the shared answer', s.count('Raven Ashley') == 2, s)
            c = cells(export(g, 'excel')); check('Excel: label and answer are side by side', ['Full name', 'Raven Ashley'] in c and ['State', 'Texas'] in c, str(c))
            z = export(g, 'ppt'); check('PowerPoint: answers are in the notes', any('Raven Ashley' in z.read(n).decode() for n in z.namelist() if 'notesSlide' in n and n.endswith('.xml')))

            g = start('aiform.pdf'); fill(g, 300, 242, 'MYBANK')
            s = str(word(export(g, 'word'))); check('Word: an empty check box goes in front of words on its right', '☐ I want a reminder' in s, s)
            g.click('.tool[data-tool="redact"]'); g.mouse.move(*spot(g, 190, 228)); g.mouse.down(); g.mouse.move(*spot(g, 410, 256)); g.mouse.up()
            s = str(word(export(g, 'word'))); check('Word: hidden answers and passwords stay out', '555-0100' in s and 'MYBANK' not in s and 'OLDBANK' not in s and 'HUSHHUSH' not in s, s)

            g = start('new.pdf'); before = word(export(g, 'word')); s0 = str(before)
            first = g.evaluate("async () => { const { S } = await import('/js/app.js'); return (await S.pages[0].page.getTextContent()).items.filter(i => i.str.trim()).slice(0, 2).map(i => [i.str, i.transform[4], S.pages[0].h - i.transform[5], i.width, i.height]); }")
            old, x, y, wd, h = first[1]
            g.evaluate("""async ([x, y, w, h]) => { const { addAnnots } = await import('/js/app.js');
              addAnnots([{ type: 'whiteout', page: 1, x: x - 1, y: y - h * .95, w: w + 2, h: h * 1.25 }, { type: 'text', page: 1, x, y: y - h, size: h, color: '#000000', text: 'CHANGED WORDS' }]);
              addAnnots([{ type: 'text', page: 1, x: 60, y: 740, size: 12, color: '#000000', text: 'ADDED LINE' }]); }""", [x, y, wd, h])
            now = word(export(g, 'word')); s = str(now)
            check('Word: words added with the Text tool come along', 'ADDED LINE' in s, s)
            check('Word: changed words replace the old ones, in the same place', 'CHANGED WORDS' in s and s.count(old) == s0.count(old) - 1 and s.index('CHANGED WORDS') < len(s) / 2, f'{old!r} {s0} -> {s}')

            g = start('scan.pdf'); g.evaluate("async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'text', page: 1, x: 60, y: 60, size: 12, color: '#000000', text: 'x' }]); }")
            s = str(word(export(g, 'word'))); check('Word: a scanned page with something typed on it is still read', 'garden fence' in s, s)
            g.evaluate("async () => { const { S } = await import('/js/app.js'); S.ocr[1] = [{ text: 'Scanword', x: 20, y: 500, w: 60, h: 12 }]; S.annots.find(a => a.type === 'text').text = 'TYPED ON SCAN'; }")
            z = export(g, 'ppt'); n = ' '.join(z.read(f).decode() for f in z.namelist() if 'notesSlide' in f); check('PowerPoint: scanned pages keep typed words', 'Scanword' in n and 'TYPED ON SCAN' in n)
        except Exception as e: check('steps run', False, str(e)[:500])
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
