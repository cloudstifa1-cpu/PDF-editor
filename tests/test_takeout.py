"""Words under White-out and Edit text are really gone from the saved file. Run from the repo root:  python3 tests/test_takeout.py"""
import logging, os, re, subprocess, sys, tempfile, time
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright
from pypdf import PdfReader
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); PORT = 8806; TMP = tempfile.mkdtemp()
fails = []; logging.getLogger('pypdf').setLevel(logging.CRITICAL)
def check(n, ok, info=''):
    print(('PASS ' if ok else 'FAIL ') + n, str(info)[:400] if not ok else '')
    if not ok: fails.append(n)
def text(path): return '\n'.join(p.extract_text() for p in PdfReader(path).pages)
def isolated(path):
    """Everything stored in the file, unpacked: streams, text shown in pieces joined up, and all strings."""
    r = PdfReader(path); out = []
    for i in range(1, r.trailer['/Size']):
        try: o = r.get_object(i)
        except Exception: continue
        out.append(repr(o))
        if hasattr(o, 'get_data'):
            try: d = o.get_data().decode('latin1')
            except Exception: continue
            out.append(d); out.append(re.sub(r'<([0-9a-fA-F]+)>', lambda m: bytes.fromhex(m[1] + '0' * (len(m[1]) % 2)).decode('latin1'), ''.join(re.findall(r'<[0-9a-fA-F]+>|\n', d)))); out.append(''.join(re.findall(r'\(([^()]*)\)', d)))
    return '\n'.join(out)
JS = """async (find) => { const { S, addAnnots } = await import('/js/app.js'), { placeOf } = await import('/js/redact.js'), { wordSpots } = await import('/js/pagewords.js'); const out = [];
  for (const [page, word, pic] of find) { const P = S.pages[page - 1]; let done = false;
    for (const it of (await P.page.getTextContent()).items) { const at = placeOf(P.vp, it), k = it.str.indexOf(word); if (k < 0 || done) continue; done = true;
      if (Math.abs(Math.sin(at.angle)) > .1) { const f = k / it.str.length, l = word.length / it.str.length; addAnnots([{ type: 'whiteout', page, x: at.x, y: at.y + at.h * f, w: at.w, h: at.h * l }]); }
      else { const w = wordSpots(at, it.str).filter(w => w.i >= k && w.i < k + word.length), x0 = Math.min(...w.map(w => w.x)), x1 = Math.max(...w.map(w => w.x + w.w)); addAnnots([{ type: 'whiteout', page, x: x0 - 1.5, y: at.by - at.size * .95, w: x1 - x0 + 3, h: at.size * 1.25 }]); } }
    out.push(done); } return out; }"""
SAME = """async ([a, b, page]) => { const { pdfjsLib, S } = await import('/js/app.js'); const shots = [];
  for (const d of [a, b]) { const pdf = await pdfjsLib.getDocument({ data: Uint8Array.from(atob(d), c => c.charCodeAt(0)) }).promise, p = await pdf.getPage(page), vp = p.getViewport({ scale: 2 }), c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    const g = c.getContext('2d', { willReadFrequently: true }); await p.render({ canvasContext: g, viewport: vp }).promise; g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#fff'; for (const w of S.annots.filter(w => w.type === 'whiteout' && w.page === page)) g.fillRect(w.x * 2 - 2, w.y * 2 - 2, w.w * 2 + 4, w.h * 2 + 4); shots.push(g.getImageData(0, 0, c.width, c.height).data); }
  let n = 0; for (let i = 0; i < shots[0].length; i += 4) if (Math.abs(shots[0][i] - shots[1][i]) > 60) n++; return n; }"""

srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
try:
    import base64
    with sync_playwright() as p:
        b = p.chromium.launch()
        def start(f):
            c = b.new_context(viewport={'width': 1280, 'height': 1400}, accept_downloads=True); g = c.new_page(); g.set_default_timeout(15000); g.logs = []; g.on('console', lambda m: g.logs.append(m.text) if m.type in ('error', 'warning') else None); g.on('pageerror', lambda e: g.logs.append(str(e)))
            g.goto(f'http://localhost:{PORT}/'); g.wait_for_timeout(300); g.src = f if f.startswith('/') else os.path.join(ROOT, 'tests/fixtures', f)
            g.set_input_files('#filePdf', g.src); g.wait_for_selector('.page canvas'); g.wait_for_timeout(500); return g
        def save(g, name):
            with g.expect_download() as d: g.click('#btnSave')
            path = os.path.join(TMP, name); d.value.save_as(path); return path
        def same(g, path, page): return g.evaluate(SAME, [base64.b64encode(open(x, 'rb').read()).decode() for x in (g.src, path)] + [page])
        def pictured(path, n): return '/XObject' in PdfReader(path).pages[n - 1]['/Resources'] and any(x.get_object().get('/Subtype') == '/Image' for x in PdfReader(path).pages[n - 1]['/Resources']['/XObject'].values())
        try:
            g = start('covered.pdf'); found = g.evaluate(JS, [[1, 'KERNWORD'], [1, 'QUOTED'], [1, 'SPACED'], [1, 'CODEBOLD'], [1, 'HIDEME'], [2, 'KERNWORD'], [2, 'QUOTED']]); check('test words found', all(found), found)
            out = save(g, 'covered.pdf'); r = PdfReader(out); one, two, three = (q.extract_text() for q in r.pages)
            for w in ('KERNWORD', 'QUOTED', 'SPACED', 'CODEBOLD', 'HIDEME'): check(f'{w} is gone from page 1', w not in one.replace(' ', ''), one)
            check('the words around them are still real text', all(w in one for w in ('Before', 'after the word', 'Second line stays', 'Third', 'Fourth', 'Shared', 'footer')), one)
            check('a turned page works too', 'KERN' not in two and 'QUOTED' not in two and 'Second line stays' in two and 'SPACED' in two, two)
            check('other pages keep their words, shared pieces too', 'KERNWORD' in three.replace(' ', '') and 'HIDEME' in three and 'HIDEME' in two, three)
            check('nothing else on the page moved', same(g, out, 1) < 12 and same(g, out, 2) < 12, (same(g, out, 1), same(g, out, 2)))
            check('pages were not turned into pictures', not pictured(out, 1) and not pictured(out, 2))
            g = start('covered.pdf'); g.evaluate(JS, [[n, w] for n in (1, 2, 3) for w in ('KERNWORD', 'HIDEME')]); raw = isolated(save(g, 'all.pdf'))
            check('no hidden copy anywhere in the file', 'KERNWORD' not in raw and 'HIDEME' not in raw and 'NWORD' not in raw, [raw[max(0, raw.find(w) - 80):raw.find(w) + 40] for w in ('KERNWORD', 'HIDEME', 'NWORD') if w in raw])

            # Edit text the way a person does it
            g = start('new.pdf'); t = g.evaluate("async () => { const { S } = await import('/js/app.js'); const i = (await S.pages[0].page.getTextContent()).items.filter(i => i.str.trim())[1]; return [i.str, i.transform[4] + 20, S.pages[0].h - i.transform[5] - 3, S.pages[0].w]; }")
            g.click('.tool[data-tool="edittext"]'); o = g.locator('.page').first.bounding_box(); k = o['width'] / t[3]; g.mouse.click(o['x'] + t[1] * k, o['y'] + t[2] * k); g.wait_for_selector('#sheet #t'); g.fill('#sheet #t', 'and it is due on FRIDAY.'); g.click('#sheet #ok'); g.wait_for_timeout(300)
            out = save(g, 'edit.pdf'); s = text(out); check('Edit text: the new words are in, the old ones are out', 'FRIDAY' in s and t[0] not in s and 'first day' not in s and 'six hundred' in s and 'No smoking' in s, s)
            check('Edit text: still a real text page', not pictured(out, 1))
            g.click('#btnUndo'); check('Undo still brings the old words back', t[0] in text(save(g, 'undo.pdf')))

            # a file made by a real browser (fonts packed the modern way)
            c = b.new_page(); c.set_content('<body style="font:16px sans-serif"><h1>Lease VISIBLETITLE</h1><p>The tenant SECRETNAME pays rent monthly.</p><p style="font-family:serif">Привет СЕКРЕТНО всем друзьям</p><p>Last line stays.</p>'); c.pdf(path=TMP + '/web.pdf'); c.close()
            g = start(TMP + '/web.pdf'); found = g.evaluate(JS, [[1, 'SECRETNAME'], [1, 'СЕКРЕТНО']]); out = save(g, 'web2.pdf'); s = text(out)
            check('browser-made file: words gone, the rest stays', all(found) and 'SECRETNAME' not in s and 'СЕКРЕТНО' not in s and 'VISIBLETITLE' in s and 'pays rent monthly' in s and 'Привет' in s and 'друзьям' in s, s)
            check('browser-made file: nothing moved, not a picture', same(g, out, 1) < 12 and not pictured(out, 1), same(g, out, 1))

            # words this app wrote itself, other alphabets included
            g = start('new.pdf'); g.evaluate("async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'text', page: 1, x: 60, y: 600, size: 14, color: '#000000', text: 'Мой ПАРОЛЬ тут' }]); }"); own = save(g, 'own.pdf')
            g = start(own); found = g.evaluate(JS, [[1, 'ПАРОЛЬ']]); s = text(save(g, 'own2.pdf')); check("the app's own Russian text can be taken out", all(found) and 'ПАРОЛЬ' not in s and 'тут' in s, s)

            # letters it can't measure: the page becomes a picture rather than leaving the words behind
            body = b'BT /F1 14 Tf 72 700 Td (Plain words stay) Tj /F2 14 Tf 0 -40 Td (abgabgabg) Tj ET'
            objs = [b'<</Type/Catalog/Pages 2 0 R>>', b'<</Type/Pages/Kids[3 0 R]/Count 1>>', b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R/F2 6 0 R>>>>>>', b'<</Length %d>>stream\n%s\nendstream' % (len(body), body), b'<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', b'<</Type/Font/Subtype/Type1/BaseFont/Symbol>>']
            pdf, at = b'%PDF-1.4\n', []
            for i, o in enumerate(objs): at.append(len(pdf)); pdf += b'%d 0 obj\n%s\nendobj\n' % (i + 1, o)
            x = len(pdf); pdf += b'xref\n0 7\n0000000000 65535 f \n' + b''.join(b'%010d 00000 n \n' % a for a in at) + b'trailer<</Size 7/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF' % x; open(TMP + '/sym.pdf', 'wb').write(pdf)
            g = start(TMP + '/sym.pdf'); g.evaluate("async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'whiteout', page: 1, x: 65, y: 115, w: 150, h: 25 }]); }"); out = save(g, 'sym2.pdf'); raw = isolated(out)
            check('letters it cannot measure: gone too, and the rest can still be searched', 'abgabg' not in raw and pictured(out, 1) and 'Plain' in text(out), text(out))

            # part of a line covered: exports, Reading mode and the AI don't see those words either
            g = start('covered.pdf'); g.evaluate(JS, [[1, 'HIDEME'], [1, 'KERNWORD']]); s = g.evaluate("async () => { const { S } = await import('/js/app.js'), { wordsNow } = await import('/js/pagewords.js'); return (await wordsNow(S.pages[0])).map(i => i.str).join(' '); }")
            check('partly covered lines lose only the covered words', 'HIDEME' not in s and 'KERNWORD' not in s and 'Shared' in s and 'footer' in s and 'Before' in s and 'after the word' in s, s)

            # drawings and photos under White-out: only the covered part goes, the page stays a real page
            g = start('drawn.pdf'); spots = [(90, 100, 90, 100), (200, 280, 100, 24), (280, 380, 120, 130), (80, 380, 60, 60), (100, 620, 60, 100), (340, 630, 60, 120)]
            g.evaluate("async list => { const { addAnnots } = await import('/js/app.js'); addAnnots(list.map(([x, y, w, h]) => ({ type: 'whiteout', page: 1, x, y, w, h }))); }", spots); out = save(g, 'drawn.pdf'); raw = isolated(out); r = PdfReader(out); body = r.pages[0].get_contents().get_data().decode('latin1')
            check('drawings: the words and the page stay real', 'KEEPTHISTEXT' in text(out) and '/Font' in r.pages[0]['/Resources'] and len(r.pages[0].images) == 2, len(r.pages[0].images))
            check('drawings: nothing outside the white spots changed', same(g, out, 1) < 40, same(g, out, 1))
            check('drawings: a covered logo is gone from the file', '131.5 601.5' not in raw and '110 690' not in raw); check('drawings: a line loses only its covered part', '550 500 l' in body and not re.search(r'50 500 m\s+550 500 l', body), body[:1500])
            bare = re.sub(r'(?s)EVWHITE.*', '', body); check('drawings: half of a shape goes', not re.search(r'300 300 200 100 re', body), body[:1500])
            ph = sorted((i.image.convert('RGB') for i in r.pages[0].images), key=lambda i: -i.width); px = ph[0].getpixel((160, 150)), ph[0].getpixel((30, 30)), ph[0].getpixel((210, 110)); check('photos: the covered part is wiped, the rest stays', min(px[0]) > 240 and px[1][2] < 120 and px[2][2] > 150, (ph[0].size, px))
            check('photos: a see-through picture works too', min(ph[1].getpixel((40, 100))) > 240 and ph[1].getpixel((150, 100))[0] > 150 and ph[1].getpixel((150, 100))[1] < 90, (ph[1].getpixel((40, 100)), ph[1].getpixel((150, 100))))
            check('photos: the same photo on another page is not touched', PdfReader(out).pages[1].images[0].image.convert('RGB').getpixel((160, 150))[2] > 150)

            # scans: the picture itself is changed; form boxes stay
            im = Image.new('RGB', (1224, 1584), 'white'); d = ImageDraw.Draw(im); d.rectangle((200, 200, 600, 400), fill=(0, 0, 255)); d.rectangle((200, 800, 600, 1000), fill=(255, 0, 0)); im.save(TMP + '/scan.pdf', resolution=144)
            g = start(TMP + '/scan.pdf'); g.evaluate("async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'whiteout', page: 1, x: 90, y: 90, w: 220, h: 120 }]); }"); out = save(g, 'scan2.pdf')
            pics = [i.image.convert('RGB') for i in PdfReader(out).pages[0].images]; blue = sum(1 for q in pics for r_, g_, b_ in zip(*[iter(q.tobytes())] * 3) if b_ > 150 and r_ < 100); red = sum(1 for q in pics for r_, g_, b_ in zip(*[iter(q.tobytes())] * 3) if r_ > 150 and b_ < 100)
            check('scan: the whited-out spot is gone from the picture, the rest stays', pics and blue == 0 and red > 10000, (blue, red))
            allp = [o for o in (PdfReader(out).get_object(i) for i in range(1, PdfReader(out).trailer['/Size'])) if hasattr(o, 'get') and o.get('/Subtype') == '/Image']; check('scan: the old picture is not left in the file', len(allp) == 1, len(allp))
            for rot in (0, 90, 180, 270):
                q = PdfReader(TMP + '/scan.pdf'); from pypdf import PdfWriter; w = PdfWriter(); w.append(q); w.pages[0].rotate(rot); w.write(TMP + f'/r{rot}.pdf'); g = start(TMP + f'/r{rot}.pdf')
                g.evaluate("async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'whiteout', page: 1, x: 5, y: 5, w: 20, h: 20 }]); }"); out = save(g, f'r{rot}b.pdf'); n = same(g, out, 1); check(f'scan turned {rot}: page keeps its look', n < 3000, n)

            g = start('covered.pdf'); g.evaluate("async () => { const { addAnnots } = await import('/js/app.js'); addAnnots([{ type: 'highlight', page: 1, x: 60, y: 80, w: 200, h: 20, color: '#ffff00' }]); }"); check('files without covers keep every word', 'KERNWORD' in text(save(g, 'plain.pdf')).replace(' ', ''))
            check('no errors along the way', not [l for l in g.logs if 'take out' in l], g.logs)
        except Exception as e:
            import traceback; check('steps run', False, traceback.format_exc()[-400:])
        b.close()
finally: srv.terminate()
print('ALL PASSED' if not fails else f'{len(fails)} FAILED'); sys.exit(1 if fails else 0)
