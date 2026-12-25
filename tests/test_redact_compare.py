"""Black out (words really removed), compare two PDFs, scans to Word. Run from the repo root:  python3 tests/test_redact_compare.py"""
import base64, io, os, re, subprocess, sys, time, zipfile, zlib
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8799
FIX = lambda n: os.path.join(ROOT, 'tests', 'fixtures', n)
fails = []
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, info)
    if not ok: fails.append(n)
def everything(pdf):
    """All bytes of a PDF, with every packed part unpacked."""
    out = [pdf]
    for m in re.finditer(rb'stream\r?\n(.*?)endstream', pdf, re.S):
        try: out.append(zlib.decompressobj().decompress(m.group(1)))
        except zlib.error: pass
    return b'\n'.join(out)
def has(pdf, word):
    d = everything(pdf); w = word.encode()
    forms = [w, w.hex().encode(), w.hex().upper().encode(), word.encode('utf-16-be'), word.encode('utf-16-be').hex().upper().encode()]
    return any(f in d for f in forms)
srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
B64 = "const b64 = b => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); };"
try:
    with sync_playwright() as p:
        b = p.chromium.launch(); g = b.new_page(viewport={'width': 390, 'height': 800}, accept_downloads=True); errs = []
        g.on('pageerror', lambda e: errs.append(str(e))); g.on('dialog', lambda d: d.accept())
        g.goto(f'http://localhost:{PORT}/')
        def open_(n): g.evaluate("() => import('/js/app.js').then(m => { m.S.dirty = false; })"); g.set_input_files('#filePdf', FIX(n)); g.wait_for_function(f"() => document.querySelector('#docName').textContent === '{n}' && document.querySelector('#busy').hidden"); g.wait_for_selector('.page canvas')
        raw = open(FIX('secret.pdf'), 'rb').read(); check('test file really holds the secret', has(raw, 'ZEBRASECRET'))
        open_('secret.pdf')
        g.click('.tool[data-tool="redact"]')
        r = g.evaluate("() => { const r = document.querySelector('.page svg').getBoundingClientRect(); return [r.x, r.y, r.width / 612]; }")
        def box(x0, y0, x1, y1):
            g.mouse.move(r[0] + x0 * r[2], r[1] + y0 * r[2]); g.mouse.down(); g.mouse.move(r[0] + x1 * r[2], r[1] + y1 * r[2], steps=4); g.mouse.up()
        box(105, 116, 215, 136); box(70, 206, 275, 234)
        n = g.evaluate("() => import('/js/app.js').then(m => m.S.annots.filter(a => a.type === 'redact').length)"); check('dragging makes black boxes', n == 2, n)
        with g.expect_download() as dl:
            g.click('#btnMenu'); g.click('#menu [data-act="save"]')
        out = open(dl.value.path(), 'rb').read()
        check('secret word is nowhere in the saved file', not has(out, 'ZEBRASECRET'))
        info = g.evaluate("""async d => { const { pdfjsLib } = await import('/js/app.js'); const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(d), c => c.charCodeAt(0)) }).promise; const t = [], px = [];
          for (let i = 1; i <= pdf.numPages; i++) { const p = await pdf.getPage(i); t.push((await p.getTextContent()).items.map(x => x.str).join(' ')); const vp = p.getViewport({ scale: 1 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; const x = c.getContext('2d'); await p.render({ canvasContext: x, viewport: vp }).promise;
            if (i === 1) { for (const [a, b] of [[160, 126], [150, 220], [300, 400]]) px.push(x.getImageData(a, b, 1, 1).data[0]); let ink = 0; const im = x.getImageData(70, 78, 150, 20).data; for (let k = 0; k < im.length; k += 4) if (im[k] < 128) ink++; px.push(ink); } }
          return { t, px, f: (await pdf.getPage(2).then(p => p.getAnnotations())).map(a => a.fieldValue || a.subtype), n: pdf.numPages }; }""", base64.b64encode(out).decode())
        check('boxes are solid black, the rest is not', info['px'][0] < 10 and info['px'][1] < 10 and info['px'][2] > 245, info['px'])
        check('other words on the page still show', info['px'][3] > 60, info['px'][3])
        check('other words can still be searched', 'Public line stays here' in info['t'][0] and 'Another public line' in info['t'][0], info['t'][0])
        check('other pages are untouched, links and form too', info['n'] == 2 and 'Second page words' in info['t'][1] and 'KEEPVALUE' in info['f'] and 'Link' in info['f'], info['f'])
        t = g.evaluate("async () => { const { S } = await import('/js/app.js'), { openItems } = await import('/js/redact.js'); const P = S.pages[0]; return openItems(P, (await P.page.getTextContent()).items).map(i => i.str).join(' '); }")
        check('AI, reading mode and exports never see blacked-out words', 'ZEBRA' not in t and 'Public line' in t, t)

        # black out a word everywhere, then look at the actual pixels
        open_('new.pdf'); g.click('#btnMenu'); g.click('#menu [data-act="blackword"]'); g.fill('#bw', 'tenant MAY'); g.click('#go'); g.wait_for_function("() => /Blacked out 1 place/.test(document.querySelector('#toast').textContent)")
        g.evaluate("() => document.querySelector('#toast').textContent = ''"); g.click('#btnMenu'); g.click('#menu [data-act="blackword"]'); g.fill('#bw', 'the'); g.click('#go'); g.wait_for_function("() => /Blacked out/.test(document.querySelector('#toast').textContent)")
        res = g.evaluate("""async () => { const { S } = await import('/js/app.js'); const P = S.pages[0]; const it = P.text.items.find(i => i.str.includes('tenant'));
          const c = document.createElement('canvas'), vp = P.page.getViewport({ scale: 3 }); c.width = vp.width; c.height = vp.height; const x = c.getContext('2d'); await P.page.render({ canvasContext: x, viewport: vp }).promise;
          x.fillStyle = '#f00'; for (const b of S.annots.filter(a => a.type === 'redact' && a.page === 1)) x.fillRect(b.x * 3, b.y * 3, b.w * 3, b.h * 3);
          const font = 13; x.font = '100px "Times New Roman", "Liberation Serif", Times'; return { n: S.annots.filter(a => a.type === 'redact').length, boxes: S.annots.filter(a => a.type === 'redact' && a.page === 1).map(b => [Math.round(b.x), Math.round(b.w)]) }; }""")
        # Times 13: "The " is 23.5 wide and "tenant may" 57.5, starting at x = 72, so the word runs from 95.5 to 153
        bx = [b for b in res['boxes'] if 45 < b[1] < 75]; check('black box sits right on the phrase', len(bx) == 1 and 92 <= bx[0][0] <= 95 and 153 <= sum(bx[0]) <= 157, res['boxes'])
        g.evaluate("() => import('/js/app.js').then(m => m.S.annots.splice(0))")

        # edit a whole paragraph
        open_('para.pdf'); n = g.evaluate("async () => { const { findWord } = await import('/js/redact.js'); return [(await findWord('the')).count, (await findWord('the', true)).count]; }")
        check('whole words only, unless asked', n == [11, 12], n)
        g.click('.tool[data-tool="edittext"]'); r = g.evaluate("() => { const r = document.querySelector('.page svg').getBoundingClientRect(); return [r.x, r.y, r.width / 612]; }")
        g.mouse.click(r[0] + 150 * r[2], r[1] + 128 * r[2]); g.click('#whole'); txt = g.input_value('#t')
        check('whole paragraph is picked up, and only that paragraph', txt.startswith('The quick brown fox') and txt.endswith('final short line.') and 'Heading' not in txt and 'Next paragraph' not in txt and '\n' not in txt, txt)
        g.fill('#t', txt.replace('quick brown', 'very slow and rather sleepy old brown')); g.click('#ok')
        a = g.evaluate("() => import('/js/app.js').then(m => { const t = m.S.annots.find(a => a.type === 'text'); return { lines: t.text.split('\\n'), n: m.S.annots.filter(a => a.type === 'whiteout').length, x: t.x }; })")
        check('new words flow onto the next lines', len(a['lines']) >= 4 and 'sleepy' in ' '.join(a['lines']) and a['n'] == 4 and all(len(l) < 84 for l in a['lines']), a)

        # compare
        d = g.evaluate("""async () => { const { diffWords } = await import('/js/compare.js'); const w = s => s.split(' ').filter(Boolean);
          const show = (a, b) => { a = w(a); b = w(b); return diffWords(a, b).map(c => a.slice(c.a0, c.a1).join(' ') + '>' + b.slice(c.b0, c.b1).join(' ')); };
          const big = Array.from({ length: 6000 }, (_, i) => 'w' + (i % 700) + (i % 3 ? '' : 'u' + i)), b2 = big.slice(); b2.splice(3000, 1, 'CHANGED'); b2.splice(10, 0, 'NEW'); b2.reverse(); b2.reverse();
          return [show('a b c d', 'a x c d e'), show('', 'q'), show('same', 'same'), diffWords(big, b2).length]; }""")
        check('compare finds just the changed words', d[0] == ['b>x', '>e'] and d[1] == ['>q'] and d[2] == [] and d[3] == 2, d)
        open_('new.pdf'); g.click('#btnMenu'); g.click('#menu [data-act="compare"]'); g.set_input_files('#cmpFile', FIX('old.pdf')); g.wait_for_selector('#cmpList')
        body = ' '.join(g.inner_text('#sheetBody').split()).lower()
        check('compare lists what was taken out and added', '2 changes' in body and 'taken out: five' in body and 'added: six' in body and 'added: no smoking inside.' in body, body[:300])
        if os.environ.get('SHOTS'): g.screenshot(path=os.environ['SHOTS'] + '/compare.png')
        g.click('#rep'); g.wait_for_selector('#dl', timeout=30000)
        with g.expect_download() as dl: g.click('#dl')
        rep = open(dl.value.path(), 'rb').read(); check('side-by-side report is made', rep[:4] == b'%PDF' and len(rep) > 5000)
        if os.environ.get('SHOTS'): open(os.environ['SHOTS'] + '/report.pdf', 'wb').write(rep); open(os.environ['SHOTS'] + '/redacted.pdf', 'wb').write(out)

        # what looks different: colors, sizes, pictures, places
        open_('looks_new.pdf'); g.click('#btnMenu'); g.click('#menu [data-act="compare"]'); g.set_input_files('#cmpFile', FIX('looks_old.pdf')); g.wait_for_selector('#cmpList'); L = [' '.join(t.split()) for t in g.locator('#cmpList .btn').all_inner_texts()]; low = [t.lower() for t in L]
        check('compare: a new color is found', any('color changed' in t and 'rent is due friday' in t for t in low), L); check('compare: bigger letters are found', any('letter size' in t and 'deposit amount' in t for t in low), L); check('compare: bold is found', any('bold' in t and 'no pets allowed' in t for t in low), L)
        check('compare: a changed picture and a new line are found, the same ones are not', sum('page 1 a picture' in t for t in low) == 2, L); check('compare: moved words are found', [t for t in low if 'page 2' in t] == ['page 2 words moved: this sentence moved over'], L); check('compare: same things are not listed', len(L) == 6 and not any('never changes' in t or 'page 3' in t for t in low), L)
        g.click('#rep'); g.wait_for_selector('#dl', timeout=30000)
        with g.expect_download() as dl: g.click('#dl')
        if os.environ.get('SHOTS'): open(os.environ['SHOTS'] + '/looks.pdf', 'wb').write(open(dl.value.path(), 'rb').read())
        open_('looks_new.pdf'); g.click('#btnMenu'); g.click('#menu [data-act="compare"]'); g.set_input_files('#cmpFile', FIX('looks_new.pdf')); g.wait_for_selector('#cmpList', state='attached'); check('compare: the same file shows no differences', 'look the same' in g.inner_text('#sheetBody') and not g.locator('#cmpList .btn').count(), g.inner_text('#sheetBody')[:300])

        g.click('#sheet #x')
        # scan to Word in one step
        open_('scan.pdf'); g.click('#btnMenu'); g.click('#menu [data-act="convert"]'); g.click('[data-f="word"]'); g.click('#go'); g.wait_for_selector('#dl', timeout=90000)
        with g.expect_download() as dl: g.click('#dl')
        x = re.sub(r'<[^>]+>', '', zipfile.ZipFile(dl.value.path()).read('word/document.xml').decode())
        check('scanned page becomes real words in Word', 'garden fence' in x and 'fence between our yards' in x, x[:160])
        check('no page errors', not errs, errs); b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
