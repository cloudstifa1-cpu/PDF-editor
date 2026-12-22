"""Word / Excel / PowerPoint → PDF test. Run from the repo root:  python3 tests/test_office.py
Opens each sample file through the app's Open button and checks the PDF it makes."""
import asyncio, os, subprocess, sys, time
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 8798
FIX = lambda n: os.path.join(ROOT, 'tests', 'fixtures', n)

READ = """async () => {
  const { S } = await import('/js/app.js');
  let text = '';
  for (let i = 1; i <= S.pdf.numPages; i++) {
    const tc = await (await S.pdf.getPage(i)).getTextContent();
    text += tc.items.map(t => t.str).join(' ') + '\\n';
  }
  const p1 = await S.pdf.getPage(1), ops = await p1.getOperatorList();
  return { name: S.name, pages: S.pdf.numPages, text, dirty: S.dirty,
           images: ops.fnArray.filter(f => f === 85 || f === 86).length };
}"""

async def main():
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1)
    fails = []
    def check(name, ok, info=''):
        print(('PASS ' if ok else 'FAIL ') + name, info)
        if not ok: fails.append(name)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch()
            ctx = await b.new_context(viewport={'width': 380, 'height': 800}, has_touch=True, is_mobile=True)
            pg = await ctx.new_page()
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
            await pg.goto(f'http://localhost:{PORT}/')

            accept = await pg.get_attribute('#filePdf', 'accept')
            check('file list shows Word, Excel and PowerPoint files', all(x in accept for x in ('.docx', '.xlsx', '.pptx', '.csv', 'wordprocessingml')))

            async def open_file(n):
                await pg.evaluate("() => import('/js/app.js').then(m => { m.S.dirty = false; document.querySelector('#toast').textContent = ''; })")
                await pg.set_input_files('#filePdf', FIX(n))
                await pg.wait_for_function(f"() => document.querySelector('#toast').textContent.includes('Made a PDF from {n}')", timeout=20000)
                await pg.wait_for_selector('.page canvas')
                return await pg.evaluate(READ)

            r = await open_file('sample.docx')
            check('Word: opens as PDF with .pdf name', r['name'] == 'sample.pdf', r['name'])
            check('Word: heading, paragraph, bold, bullet kept', all(s in r['text'] for s in ('Raven Test Report', 'First paragraph', 'Bold line here', '•', 'Bullet one')))
            check('Word: table cells kept', all(s in r['text'] for s in ('Name', 'Amount', 'Widget', '42')))
            check('Word: page break makes page 2', r['pages'] == 2 and 'Second page text' in r['text'].split('\n')[1], f"{r['pages']} pages")
            check('Word: picture kept', r['images'] >= 1, f"{r['images']} images")
            check('Word: marked unsaved so Save is offered', r['dirty'] is True)

            # mixed styles inside one line, headers and footers
            r = await open_file('rich.docx')
            pp = await pg.evaluate("""async () => {
              const { S } = await import('/js/app.js'), out = [];
              for (let i = 1; i <= S.pdf.numPages; i++) {
                const p = await S.pdf.getPage(i); await p.getOperatorList(); const tc = await p.getTextContent();
                out.push(tc.items.filter(t => t.str.trim()).map(t => ({ s: t.str, x: t.transform[4], y: t.transform[5], w: t.width, h: t.height, f: p.commonObjs.get(t.fontName).name })));
              } return out; }""")
            p1 = pp[0]
            font = lambda word: next((t['f'] for t in p1 if word in t['s']), 'MISSING')
            for word, want in (('Plain start', 'Helvetica'), ('boldword', 'Helvetica-Bold'), ('italicword', 'Helvetica-Oblique'), ('bothword', 'Helvetica-BoldOblique'),
                               ('believ', 'Helvetica-Bold'), ('able, H', 'Helvetica'), ('boldinbullet', 'Helvetica-Bold'), ('cell plain', 'Helvetica'), ('boldcell', 'Helvetica-Bold')):
                check(f'Word: "{word}" keeps its own style', font(word) == want, font(word))
            it = {k: next(t for t in p1 if k in t['s']) for k in ('bigword', 'blueword', 'un', 'believ', 'able, H', 'spancell', 'lastcell')}
            check('Word: bigger letters stay bigger', it['bigword']['h'] > it['blueword']['h'] * 1.5)
            check('Word: a word that is part bold is not split apart', abs(it['believ']['x'] + it['believ']['w'] - it['able, H']['x']) < 1 and it['believ']['y'] == it['able, H']['y'])
            check('Word: nothing runs off the page', all(t['x'] >= 50 and t['x'] + t['w'] <= 562 and 20 < t['y'] < 780 for q in pp for t in q))
            words = [' '.join(t['s'] for t in q) for q in pp]
            check('Word: page break after text on the same line works', 'beforebreak' in words[0] and 'afterbreak' in words[1])
            check('Word: first page has its own header', 'FirstPageHeader' in words[0] and 'LeftHead' not in words[0])
            hd = {k: next(t for t in pp[1] if k in t['s']) for k in ('LeftHead', 'MidHead', 'RightHead')}
            check('Word: header sits left, middle and right on one line', hd['LeftHead']['x'] < 60 and abs(hd['MidHead']['x'] + hd['MidHead']['w'] / 2 - 306) < 3 and abs(hd['RightHead']['x'] + hd['RightHead']['w'] - 558) < 3 and len({t['y'] for t in hd.values()}) == 1)
            check('Word: header is on the following page too', 'LeftHead' in words[2])
            check('Word: new section has its own header', 'SectionTwoHeader' in words[-1] and 'LeftHead' not in words[-1])
            squash = [''.join(x.split()) for x in words]
            check('Word: footer page numbers are right on every page', all(f'Page{i + 1}of{len(pp)}' in x for i, x in enumerate(squash)), f'{len(pp)} pages')
            top = max(t['y'] for t in pp[1] if 'afterbreak' in t['s'])
            check('Word: page text starts below the header', top < min(t['y'] for t in hd.values()) - 20)
            check('Word: no lines lost', all(f'Filler line {i} ends' in ' '.join(words) for i in range(45)))
            if os.environ.get('SHOTS'):
                import base64; b64 = await pg.evaluate("async () => { const { S } = await import('/js/app.js'); const b = new Uint8Array(await S.pdf.getData()); let s = ''; for (const c of b) s += String.fromCharCode(c); return btoa(s); }")
                open(os.environ['SHOTS'] + '/rich.pdf', 'wb').write(base64.b64decode(b64))

            # real list numbers
            r = await open_file('lists.docx')
            rows = await pg.evaluate("""async () => {
              const { S } = await import('/js/app.js'), out = [];
              for (let i = 1; i <= S.pdf.numPages; i++) { const m = new Map();
                for (const t of (await (await S.pdf.getPage(i)).getTextContent()).items) if (t.str.trim()) { const y = Math.round(t.transform[5]); m.set(y, [...(m.get(y) || []), { s: t.str, x: t.transform[4] }]); }
                out.push(...m.values()); } return out; }""")
            def label(text):
                for row in rows:
                    for i, t in enumerate(row):
                        if t['s'].strip().startswith(text): return ''.join(x['s'] for x in row[:i]).strip()
                return 'MISSING'
            for text, want in (('first item', '1.'), ('second item', '2.'), ('sub one', 'a)'), ('sub two', 'b)'), ('deep one', '(i)'), ('deep two', '(ii)'), ('sub three', 'c)'),
                               ('third item', '3.'), ('sub again', 'a)'), ('fourth item', '4.'), ('starts at five', '5.'), ('then six', '6.'), ('back to one', '1.'),
                               ('Terms', 'ARTICLE I'), ('legal a', '1.1'), ('legal b', '1.2'), ('legal deep', '1.2.1'), ('Payment', 'ARTICLE II'), ('legal c', '2.1'),
                               ('dot item', '•'), ('circle item', 'o'), ('style number one', '1.'), ('style number two', '2.'), ('list paragraph no mark', ''), ('turned off', ''), ('cell item one', '2.'), ('cell item two', '3.')):
                check(f'Word list: "{text}" is numbered {want or "(nothing)"}', label(text) == want, label(text))
            X = lambda text: next(t['x'] for row in rows for t in row if t['s'].strip().startswith(text))
            second = next(row for i, row in enumerate(rows) if i and rows[i - 1][-1]['s'].startswith('first item'))
            check('Word list: second line lines up under the text', abs(second[0]['x'] - X('first item')) < 1)
            check('Word list: deeper levels sit further in', X('first item') < X('sub one') < X('deep one'))
            check('Word: indented paragraph stays indented', abs(X('indented quote') - 54 - 72) < 1, X('indented quote'))

            r = await open_file('sample.xlsx')
            check('Excel: sheet names and cells kept', all(s in r['text'] for s in ('Budget', 'Item', 'Cost', 'Paper', '12.5', 'Ink', 'printer')))
            check('Excel: wide sheet split over pages, all 30 columns present', all(f'Column{i}' in r['text'] for i in (1, 15, 30)) and r['pages'] >= 3, f"{r['pages']} pages")
            check('Excel: header row repeated on each column page', r['text'].count('Column') >= 30)

            r = await open_file('sample.csv')
            check('CSV: cells kept', all(s in r['text'] for s in ('City', 'Tulsa', '413000', 'Norman')))

            r = await open_file('sample.pptx')
            check('PowerPoint: one page per slide', r['pages'] == 2, f"{r['pages']} pages")
            check('PowerPoint: title and text kept', all(s in r['text'] for s in ('Slide One Title', 'Point about apps', 'Second slide words')))
            w = await pg.evaluate("() => import('/js/app.js').then(async m => { const v = (await m.S.pdf.getPage(1)).getViewport({scale:1}); return v.width > v.height; })")
            check('PowerPoint: pages are landscape like slides', w)

            # a broken file shows a message instead of crashing
            bad = FIX('broken.docx')
            open(bad, 'wb').write(b'not really a word file')
            try:
                await pg.set_input_files('#filePdf', bad)
                await pg.wait_for_function("() => [...document.querySelectorAll('.toast,#toast')].some(t => /Could not open/.test(t.textContent))", timeout=10000)
                check('broken file shows a clear message', True)
            except Exception as e:
                check('broken file shows a clear message', False, str(e)[:120])
            finally:
                os.remove(bad)

            check('no page errors', not errs, '; '.join(errs)[:300])
            await b.close()
    finally:
        srv.terminate()
    print('ALL PASSED' if not fails else f'{len(fails)} FAILED')
    sys.exit(1 if fails else 0)

asyncio.run(main())
